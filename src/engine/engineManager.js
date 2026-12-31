import { createEngineClient } from "./stockfish.js";
import { createPositionCache } from "./positionCache.js";

/*
 * Stockfish 19 WASM builds. Both are single-threaded, so neither needs
 * COOP/COEP headers. Full is ~94 MB and is only loaded for Full Review.
 */
export const ENGINE_CONFIGS = {
  quick: {
    kind: "quick",
    label: "Stockfish 19 Lite",
    scriptUrl: "/stockfish/stockfish-19-lite-single.js",
    wasmUrl: "/stockfish/stockfish-19-lite-single.wasm",
    wasmBytes: 1845971,
    threads: 1,
    crossOriginIsolation: false,
  },
  full: {
    kind: "full",
    label: "Stockfish 19 Full",
    scriptUrl: "/stockfish/stockfish-19-single.js",
    wasmUrl: "/stockfish/stockfish-19-single.wasm",
    wasmBytes: 99169054,
    threads: 1,
    crossOriginIsolation: false,
  },
};

function makeAbortError() {
  const error = new Error("Engine loading aborted.");
  error.name = "AbortError";
  return error;
}

/*
 * Fast browser-side preflight so a missing/blocked WASM asset falls back to
 * Quick Review without waiting for the full UCI handshake timeout. The worker
 * still verifies the exact transferred byte count via download progress.
 */
async function probeWasmAsset(kind, config, signal) {
  if (signal?.aborted) throw makeAbortError();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const response = await fetch(config.wasmUrl, {
      method: "HEAD",
      signal: controller.signal,
      cache: "force-cache",
    });
    if (!response.ok && response.status !== 405 && response.status !== 501) {
      throw new Error(
        `${config.label} WASM request failed with HTTP ${response.status}.`
      );
    }
  } catch (error) {
    if (signal?.aborted) throw makeAbortError();
    if (controller.signal.aborted) {
      throw new Error(`${config.label} WASM request timed out.`);
    }
    throw error instanceof Error
      ? error
      : new Error(`${config.label} WASM request failed.`);
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener("abort", onAbort);
  }
}

function normalizeDownloadProgress(message, kind) {
  const loaded = Number(message?.loaded);
  const total = Number(message?.total);
  const rawPercent = Number(message?.percent);
  const fraction = Number.isFinite(rawPercent)
    ? rawPercent > 1
      ? rawPercent / 100
      : rawPercent
    : Number.isFinite(loaded) && Number.isFinite(total) && total > 0
      ? loaded / total
      : null;
  if (fraction === null || !Number.isFinite(fraction)) return null;
  return {
    stage: "download",
    engine: kind,
    loaded: Number.isFinite(loaded) ? loaded : null,
    total: Number.isFinite(total) ? total : null,
    percent: Math.round(Math.min(1, Math.max(0, fraction)) * 100),
    speedText: message?.speedText ?? null,
    etaText: message?.etaText ?? null,
  };
}

/*
 * Central engine lifecycle manager. Owns the reusable Quick (Lite) and Full
 * workers, UCI handshakes, download progress, timeouts, error recovery and the
 * shared position cache. Full is created lazily on first Full Review request.
 */
export function createEngineManager(options = {}) {
  const workerFactory =
    options.workerFactory ??
    ((url) => new Worker(url));
  const cache =
    options.cache ??
    createPositionCache({ maxEntries: options.maxCacheEntries ?? 600 });
  const quickHandshakeTimeoutMs = options.quickHandshakeTimeoutMs ?? 30000;
  const fullHandshakeTimeoutMs = options.fullHandshakeTimeoutMs ?? 180000;
  const probeAssets =
    options.probeAssets ??
    (typeof window !== "undefined" && typeof fetch === "function");
  const engines = new Map();
  const boundClients = new Map();
  let terminated = false;

  function emitProgress(entry, event) {
    for (const listener of entry.progressListeners) {
      try {
        listener(event);
      } catch {
        // UI progress callbacks must not break the engine.
      }
    }
  }

  function createEntry(kind) {
    const config = ENGINE_CONFIGS[kind];
    if (!config) throw new Error(`Unknown engine kind: ${kind}`);
    const client = createEngineClient(
      () => workerFactory(config.scriptUrl, kind),
      { progressPort: true }
    );
    return {
      kind,
      config,
      client,
      ready: false,
      info: null,
      error: null,
      progressListeners: new Set(),
      observedWasmBytes: null,
      progressReceived: false,
    };
  }

  async function handshake(entry, timeoutMs) {
    const { kind, config, client } = entry;
    const onProgress = (msg) => {
      const event = normalizeDownloadProgress(msg, kind);
      if (!event) return;
      entry.progressReceived = true;
      if (event.total != null) entry.observedWasmBytes = event.total;
      emitProgress(entry, event);
    };

    let uciName = null;
    const uciResult = await client.run(
      {
        until: "uciok",
        commands: ["uci"],
        onMessage: (msg) => {
          const match = /^id\s+name\s+(.+)$/i.exec(String(msg).trim());
          if (match) uciName = match[1].trim();
        },
        onProgress,
      },
      { timeoutMs }
    );
    if (uciResult?.aborted) throw new Error("Engine handshake timed out.");
    if (
      entry.observedWasmBytes != null &&
      entry.observedWasmBytes !== config.wasmBytes
    ) {
      throw new Error(
        `${config.label} asset mismatch: expected ${config.wasmBytes} WASM bytes, got ${entry.observedWasmBytes}.`
      );
    }

    const readyResult = await client.run(
      {
        until: "readyok",
        commands: ["isready"],
        onProgress,
      },
      { timeoutMs }
    );
    if (readyResult?.aborted) throw new Error("Engine handshake timed out.");

    const newGameResult = await client.run(
      {
        until: "readyok",
        commands: ["ucinewgame", "isready"],
      },
      { timeoutMs }
    );
    if (newGameResult?.aborted) throw new Error("Engine handshake timed out.");

    return {
      kind,
      label: config.label,
      scriptUrl: config.scriptUrl,
      wasmUrl: config.wasmUrl,
      wasmBytes: config.wasmBytes,
      observedWasmBytes: entry.observedWasmBytes,
      uciName: uciName ?? "Stockfish",
      singleThreaded: true,
      crossOriginIsolation: false,
    };
  }

  async function ensure(kind, opts = {}) {
    if (terminated) throw new Error("Engine manager has been terminated.");
    const config = ENGINE_CONFIGS[kind];
    if (!config) throw new Error(`Unknown engine kind: ${kind}`);
    if (opts.signal?.aborted) throw makeAbortError();

    let entry = engines.get(kind);
    if (entry?.ready) return entry.info;
    if (!entry) {
      entry = createEntry(kind);
      engines.set(kind, entry);
    }

    const listener = opts.onProgress;
    if (listener) entry.progressListeners.add(listener);

    if (!entry.readyPromise) {
      entry.readyPromise = (async () => {
        const timeoutMs = kind === "full" ? fullHandshakeTimeoutMs : quickHandshakeTimeoutMs;
        try {
          if (probeAssets) await probeWasmAsset(kind, config, opts.signal);
          const info = await handshake(entry, timeoutMs);
          if (terminated) throw new Error("Engine manager has been terminated.");
          entry.ready = true;
          entry.info = info;
          return info;
        } catch (error) {
          entry.error = error;
          try {
            entry.client.terminate();
          } catch {
            // Worker already gone.
          }
          if (engines.get(kind) === entry) engines.delete(kind);
          throw new Error(
            `${config.label} failed to load: ${error instanceof Error ? error.message : "unknown error"}`
          );
        }
      })();
    }

    try {
      const info = await entry.readyPromise;
      if (opts.signal?.aborted) throw makeAbortError();
      return info;
    } catch (error) {
      if (entry.error) {
        // Avoid stale failed clients being reused after a failed handshake.
        if (engines.get(kind) === entry) engines.delete(kind);
      }
      throw error;
    } finally {
      if (listener) entry.progressListeners.delete(listener);
    }
  }

  function clientFor(kind) {
    if (boundClients.has(kind)) return boundClients.get(kind);
    const bound = {
      engineType: kind,
      cache,
      ensure: (opts) => ensure(kind, opts),
      run: (job, runOptions = {}) => runOn(kind, job, runOptions),
    };
    boundClients.set(kind, bound);
    return bound;
  }

  async function runOn(kind, job, runOptions = {}) {
    const { signal, timeoutMs, ...rest } = runOptions ?? {};
    if (signal?.aborted) return { aborted: true, bestMove: null };
    await ensure(kind, { signal });
    if (signal?.aborted) return { aborted: true, bestMove: null };
    const entry = engines.get(kind);
    if (!entry?.ready || !entry.client) {
      throw new Error(`${ENGINE_CONFIGS[kind]?.label ?? kind} is not ready.`);
    }
    return entry.client.run(job, { ...rest, signal, timeoutMs });
  }

  async function ensureWithFallback(kind, opts = {}) {
    try {
      const info = await ensure(kind, opts);
      return { kind, requestedKind: kind, fallback: false, info };
    } catch (error) {
      if (opts.signal?.aborted) throw error;
      if (kind === "quick" || opts.allowFallback === false) throw error;
      const warning = `${ENGINE_CONFIGS.full.label} unavailable (${error instanceof Error ? error.message : "load failed"}). Falling back to ${ENGINE_CONFIGS.quick.label}.`;
      opts.onProgress?.({
        stage: "fallback",
        from: kind,
        to: "quick",
        message: warning,
      });
      const info = await ensure("quick", opts);
      return {
        kind: "quick",
        requestedKind: kind,
        fallback: true,
        warning,
        error,
        info,
      };
    }
  }

  function run(job, opts) {
    return runOn("quick", job, opts);
  }

  function terminate() {
    if (terminated) return;
    terminated = true;
    for (const entry of engines.values()) {
      try {
        entry.client.terminate();
      } catch {
        // Already terminated.
      }
    }
    engines.clear();
    boundClients.clear();
  }

  return {
    engineType: "quick",
    cache,
    ensure,
    ensureQuick: (opts) => ensure("quick", opts),
    ensureFull: (opts) => ensure("full", opts),
    ensureWithFallback,
    clientFor,
    runOn,
    run,
    cacheStats: () => cache.stats(),
    clearCache: () => cache.clear(),
    terminate,
    _engines: engines,
  };
}
