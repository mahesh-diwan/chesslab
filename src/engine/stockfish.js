// src/engine/stockfish.js

const DEFAULT_UNTIL = "bestmove";

function bestMoveFromMessage(msg) {
  const token = msg.trim().split(/\s+/)[1];
  return token ?? null;
}

/*
 * Serial engine client around one Stockfish worker. Jobs run one at a time:
 * each posts its commands in order and resolves on the `bestmove` message.
 * Aborting a running job posts `stop` and waits for the engine to settle
 * before the next queued job starts.
 */
export function createEngineClient(
  workerFactory = () => new Worker("/stockfish/stockfish-19-lite-single.js"),
  options = {}
) {
  let worker = null;
  let current = null;
  const pending = [];
  let terminated = false;
  let progressPort = null;

  function forwardProgress(message) {
    if (!current) return;
    try {
      current.job.onProgress?.(message);
    } catch {
      // Progress callbacks must never break engine communication.
    }
  }

  function attachProgressPort(created) {
    if (options.progressPort !== true) return;
    if (typeof MessageChannel === "undefined") {
      return;
    }
    try {
      const channel = new MessageChannel();
      channel.port1.onmessage = (event) => {
        forwardProgress(event?.data);
      };
      created.postMessage({ progressPort: channel.port2 }, [channel.port2]);
      progressPort = channel;
    } catch {
      // Download progress is optional; the engine still loads without it.
    }
  }

  function closeProgressPort() {
    if (!progressPort) return;
    try {
      progressPort.port1.close();
    } catch {
      // Port already closed.
    }
    progressPort = null;
  }

  function ensureWorker() {
    if (!worker) {
      const created = workerFactory();
      created.onmessage = handleMessage;
      created.onerror = handleError;
      worker = created;
      attachProgressPort(created);
    }
    return worker;
  }

  function cleanup(entry) {
    if (entry.signal && entry.onAbort) {
      entry.signal.removeEventListener("abort", entry.onAbort);
    }
    entry.onAbort = null;
    if (entry.signal && entry.onQueuedAbort) {
      entry.signal.removeEventListener("abort", entry.onQueuedAbort);
    }
    entry.onQueuedAbort = null;
    if (entry.timeoutId) {
      clearTimeout(entry.timeoutId);
      entry.timeoutId = null;
    }
  }

  function finish(entry, result) {
    cleanup(entry);
    if (current === entry) current = null;
    entry.resolve(result);
    if (!entry.posting) startNext();
  }

  function handleMessage(event) {
    const msg = event?.data;
    const entry = current;
    if (!entry) return;
    if (typeof msg !== "string") {
      // Stockfish.js posts wasm download progress objects while loading.
      if (
        msg &&
        typeof msg === "object" &&
        Number.isFinite(Number(msg.loaded)) &&
        Number.isFinite(Number(msg.total))
      ) {
        forwardProgress(msg);
      }
      return;
    }
    try {
      entry.job.onMessage?.(msg);
    } catch (error) {
      cleanup(entry);
      current = null;
      entry.reject(error);
      if (!entry.posting) startNext();
      return;
    }
    if (current !== entry) return;
    const until = entry.job.until ?? DEFAULT_UNTIL;
    if (typeof until === "string" && msg.startsWith(until)) {
      finish(entry, {
        aborted: entry.aborted,
        bestMove: bestMoveFromMessage(msg),
      });
    }
  }

  function handleError(event) {
    event?.preventDefault?.();
    const entry = current;
    const crashed = worker;
    worker = null;
    closeProgressPort();
    try {
      crashed?.terminate();
    } catch {
      // Worker is already gone.
    }
    if (!entry) {
      if (pending.length > 0) startNext();
      return;
    }
    cleanup(entry);
    current = null;
    entry.reject(
      new Error("Stockfish worker failed. Reload the page or try again.")
    );
    if (!entry.posting) startNext();
  }

  function startNext() {
    if (current || terminated) return;
    while (pending.length > 0) {
      const entry = pending.shift();
      if (entry.signal?.aborted) {
        cleanup(entry);
        entry.resolve({ aborted: true, bestMove: null });
        continue;
      }
      if (entry.signal && entry.onQueuedAbort) {
        entry.signal.removeEventListener("abort", entry.onQueuedAbort);
        entry.onQueuedAbort = null;
      }
      current = entry;
      entry.aborted = false;
      entry.posting = true;
      entry.onAbort = () => {
        if (current !== entry || entry.aborted) return;
        entry.aborted = true;
        try {
          ensureWorker().postMessage("stop");
        } catch (error) {
          cleanup(entry);
          current = null;
          entry.reject(error);
          if (!entry.posting) startNext();
        }
      };
      if (entry.signal) {
        entry.signal.addEventListener("abort", entry.onAbort, { once: true });
      }
      const timeoutMs = Number(entry.timeoutMs);
      if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
        entry.timeoutId = setTimeout(() => {
          entry.timeoutId = null;
          if (current !== entry || entry.aborted) return;
          entry.timedOut = true;
          // A timed-out worker may be stuck before search output. Terminate it
          // so stale messages cannot leak into the next queued job.
          const stuck = worker;
          worker = null;
          closeProgressPort();
          try {
            stuck?.terminate();
          } catch {
            // Worker is already gone.
          }
          cleanup(entry);
          if (current === entry) current = null;
          const error = new Error("Stockfish search timed out.");
          error.name = "TimeoutError";
          entry.reject(error);
          if (!entry.posting) startNext();
        }, timeoutMs);
      }
      try {
        const activeWorker = ensureWorker();
        const commands = Array.isArray(entry.job.commands)
          ? entry.job.commands
          : [];
        for (const command of commands) {
          if (current !== entry) break;
          activeWorker.postMessage(command);
        }
      } catch (error) {
        entry.posting = false;
        cleanup(entry);
        if (current === entry) current = null;
        entry.reject(error);
        continue;
      }
      entry.posting = false;
      if (current === entry) return;
      // Job finished synchronously while posting; loop for the next one.
    }
  }

  function run(job, opts = {}) {
    if (terminated) {
      return Promise.resolve({ aborted: true, bestMove: null });
    }
    const signal = opts?.signal;
    if (signal?.aborted) {
      return Promise.resolve({ aborted: true, bestMove: null });
    }
    return new Promise((resolve, reject) => {
      const entry = {
        job: job ?? {},
        signal,
        timeoutMs: opts?.timeoutMs ?? null,
        resolve,
        reject,
        aborted: false,
        timedOut: false,
        posting: false,
        onAbort: null,
        onQueuedAbort: null,
        timeoutId: null,
      };
      if (signal) {
        entry.onQueuedAbort = () => {
          const index = pending.indexOf(entry);
          if (index < 0) return;
          pending.splice(index, 1);
          cleanup(entry);
          resolve({ aborted: true, bestMove: null });
        };
        signal.addEventListener("abort", entry.onQueuedAbort, { once: true });
      }
      pending.push(entry);
      startNext();
    });
  }

  function terminate() {
    if (terminated) return;
    terminated = true;
    const activeWorker = worker;
    worker = null;
    closeProgressPort();
    try {
      activeWorker?.terminate();
    } catch {
      // Worker is already gone.
    }
    const entries = [];
    if (current) entries.push(current);
    entries.push(...pending.splice(0));
    current = null;
    for (const entry of entries) {
      cleanup(entry);
      entry.resolve({ aborted: true, bestMove: null });
    }
  }

  return { run, terminate };
}
