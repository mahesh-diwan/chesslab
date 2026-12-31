import { describe, it, expect, vi } from "vitest";
import { createEngineManager, ENGINE_CONFIGS } from "./engineManager.js";

const WASM_BYTES = {
  quick: ENGINE_CONFIGS.quick.wasmBytes,
  full: ENGINE_CONFIGS.full.wasmBytes,
};

class FakeWorker {
  constructor(url) {
    this.url = url;
    this.posted = [];
    this.onmessage = null;
    this.onerror = null;
    this.progressPort = null;
    this.terminated = false;
    this.pendingGo = null;
    this.options = {};
  }

  emit(data) {
    this.onmessage?.({ data });
  }

  postMessage(message) {
    if (message && typeof message === "object" && message.progressPort) {
      this.progressPort = message.progressPort;
      return;
    }
    this.posted.push(message);
    if (typeof message !== "string") return;

    const kind = this.url.includes("19-single") ? "full" : "quick";
    if (message === "uci") {
      if (this.options.failOnUci) {
        this.onerror?.({ preventDefault() {} });
        return;
      }
      if (this.options.ignoreUci) return;
      const finish = () => {
        this.emit(
          `id name ${
            kind === "full" ? "Stockfish 19 Full WASM" : "Stockfish 19 Lite WASM"
          }`
        );
        this.emit("uciok");
      };
      const progress =
        kind === "full" ? this.options.progress : null;
      if (progress && this.progressPort) {
        for (const event of progress) {
          this.progressPort.postMessage(event);
        }
        setTimeout(finish, 5);
      } else {
        finish();
      }
    } else if (message === "isready") {
      if (!this.options.ignoreReady) this.emit("readyok");
    } else if (message === "ucinewgame") {
      // No reply until isready.
    } else if (message === "stop") {
      if (this.pendingGo) {
        const pending = this.pendingGo;
        this.pendingGo = null;
        pending.resolve();
      }
    } else if (message.startsWith("go ")) {
      if (this.options.holdGo) {
        this.pendingGo = {
          command: message,
          resolve: () => {
            this.emit("bestmove e2e4");
          },
        };
      } else {
        this.emit("info depth 10 multipv 1 score cp 35 nodes 1000 pv e2e4 e7e5");
        this.emit("bestmove e2e4");
      }
    }
  }

  completeSearch(bestMove) {
    this.emit(`info depth 10 multipv 1 score cp 35 nodes 1000 pv ${bestMove}`);
    this.emit(`bestmove ${bestMove}`);
  }

  terminate() {
    this.terminated = true;
  }
}

function makeManager(options = {}) {
  const workers = [];
  const created = [];
  const manager = createEngineManager({
    workerFactory: (url, kind) => {
      const worker = new FakeWorker(url, kind);
      Object.assign(worker.options, options);
      workers.push(worker);
      created.push({ url, kind });
      return worker;
    },
    quickHandshakeTimeoutMs: options.quickHandshakeTimeoutMs ?? 1000,
    fullHandshakeTimeoutMs: options.fullHandshakeTimeoutMs ?? 1000,
  });
  return { manager, workers, created };
}

describe("EngineManager lifecycle", () => {
  it("creates no workers until an engine is requested and performs the UCI handshake", async () => {
    const { manager, workers, created } = makeManager();
    expect(workers).toHaveLength(0);

    const info = await manager.ensure("quick");

    expect(created).toEqual([
      {
        url: "/stockfish/stockfish-19-lite-single.js",
        kind: "quick",
      },
    ]);
    expect(workers).toHaveLength(1);
    expect(workers[0].posted.slice(0, 3)).toEqual(["uci", "isready", "ucinewgame"]);
    expect(info).toMatchObject({
      kind: "quick",
      label: "Stockfish 19 Lite",
      scriptUrl: "/stockfish/stockfish-19-lite-single.js",
      wasmUrl: "/stockfish/stockfish-19-lite-single.wasm",
      wasmBytes: 1845971,
      uciName: "Stockfish 19 Lite WASM",
      singleThreaded: true,
      crossOriginIsolation: false,
    });

    const second = await manager.ensure("quick");
    expect(second).toBe(info);
    expect(workers).toHaveLength(1);
  });

  it("lazily loads the Full single-threaded build only when requested and verifies WASM total", async () => {
    const events = [];
    const { manager, workers, created } = makeManager({
      progress: [
        { percent: 0.25, loaded: 100, total: WASM_BYTES.full },
        {
          percent: 1,
          loaded: WASM_BYTES.full,
          total: WASM_BYTES.full,
          speedBytesPerSec: 1000000,
          speedText: "1.0 MB/s",
          eta: 0,
          etaText: "",
        },
      ],
    });

    await manager.ensure("quick");
    expect(workers).toHaveLength(1);

    const info = await manager.ensure("full", {
      onProgress: (event) => events.push(event),
    });

    expect(workers).toHaveLength(2);
    expect(created[1]).toEqual({
      url: "/stockfish/stockfish-19-single.js",
      kind: "full",
    });
    expect(info).toMatchObject({
      kind: "full",
      label: "Stockfish 19 Full",
      scriptUrl: "/stockfish/stockfish-19-single.js",
      wasmUrl: "/stockfish/stockfish-19-single.wasm",
      wasmBytes: 99169054,
      observedWasmBytes: 99169054,
      uciName: "Stockfish 19 Full WASM",
    });
    expect(events.length).toBeGreaterThan(0);
    expect(events.at(-1)).toMatchObject({
      stage: "download",
      engine: "full",
      loaded: 99169054,
      total: 99169054,
      percent: 100,
      speedText: "1.0 MB/s",
    });
    expect(manager.cacheStats()).toMatchObject({ size: 0 });
  });

  it("rejects a Full asset mismatch and falls back to Lite with a warning", async () => {
    const { manager, workers } = makeManager({
      progress: [{ percent: 1, loaded: 1234, total: 1234 }],
    });
    const progress = [];

    const result = await manager.ensureWithFallback("full", {
      onProgress: (event) => progress.push(event),
    });

    expect(result).toMatchObject({
      kind: "quick",
      requestedKind: "full",
      fallback: true,
    });
    expect(result.warning).toMatch(/Stockfish 19 Full asset mismatch/);
    expect(progress.some((event) => event.stage === "fallback")).toBe(true);
    expect(workers[0].terminated).toBe(true);
    expect(workers[1].url).toBe("/stockfish/stockfish-19-lite-single.js");
    expect(workers[1].terminated).toBe(false);
  });

  it("does not silently fall back when fallback is disabled", async () => {
    const { manager } = makeManager({
      progress: [{ percent: 1, loaded: 1, total: 1 }],
    });
    await expect(
      manager.ensureWithFallback("full", { allowFallback: false })
    ).rejects.toThrow(/asset mismatch/);
  });

  it("recovers from a worker initialization error on the next request", async () => {
    const first = new FakeWorker("/stockfish/stockfish-19-lite-single.js");
    first.options.failOnUci = true;
    const second = new FakeWorker("/stockfish/stockfish-19-lite-single.js");
    const workers = [first, second];
    const manager = createEngineManager({
      workerFactory: () => workers.shift(),
      quickHandshakeTimeoutMs: 1000,
    });

    await expect(manager.ensure("quick")).rejects.toThrow(
      /Stockfish 19 Lite failed to load/
    );
    expect(first.terminated).toBe(true);

    const info = await manager.ensure("quick");
    expect(info.kind).toBe("quick");
    expect(second.terminated).toBe(false);
  });

  it("times out a stalled handshake and cleans up the worker", async () => {
    const { manager, workers } = makeManager({
      ignoreUci: true,
      quickHandshakeTimeoutMs: 15,
    });
    await expect(manager.ensure("quick")).rejects.toThrow(/timed out|failed to load/i);
    expect(workers[0].terminated).toBe(true);
  });
});

describe("EngineManager search serialization and switching", () => {
  it("serializes searches on one worker and supports Quick/Full switching", async () => {
    const { manager, workers } = makeManager({ holdGo: true });
    const quick = manager.clientFor("quick");
    await manager.ensure("quick");
    const worker = workers[0];

    const first = quick.run({
      commands: ["position fen A", "go movetime 50"],
      until: "bestmove",
    });
    const second = quick.run({
      commands: ["position fen B", "go movetime 50"],
      until: "bestmove",
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(worker.posted.slice(4)).toEqual([
      "position fen A",
      "go movetime 50",
    ]);

    worker.completeSearch("e2e4");
    expect(await first).toEqual({ aborted: false, bestMove: "e2e4" });
    expect(worker.posted.slice(4)).toEqual([
      "position fen A",
      "go movetime 50",
      "position fen B",
      "go movetime 50",
    ]);

    worker.completeSearch("d2d4");
    expect(await second).toEqual({ aborted: false, bestMove: "d2d4" });

    const full = manager.clientFor("full");
    const fullInfo = await full.ensure();
    expect(fullInfo.kind).toBe("full");
    expect(workers).toHaveLength(2);
    expect(workers[1].url).toBe("/stockfish/stockfish-19-single.js");

    workers[1].options.holdGo = false;
    const report = await full.run({
      commands: ["position fen C", "go movetime 50"],
      until: "bestmove",
    });
    expect(report.bestMove).toBe("e2e4");
    expect(workers[0].posted.filter((msg) => msg.startsWith("go "))).toHaveLength(2);
  });

  it("shares a position cache across engines and terminates all workers", async () => {
    const { manager, workers } = makeManager();
    const cache = manager.cache;
    const opts = {
      engineType: "quick",
      multipv: 1,
      qualityType: "movetime",
      quality: 200,
    };
    cache.set(
      "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
      opts,
      { bestMove: "e2e4", score: 20, mate: null }
    );
    expect(manager.cacheStats().size).toBe(1);
    expect(manager.clientFor("quick").cache).toBe(cache);

    await manager.ensure("quick");
    await manager.ensure("full");
    manager.terminate();
    expect(workers.every((worker) => worker.terminated)).toBe(true);
    expect(manager.cacheStats().size).toBe(1);
    manager.clearCache();
    expect(manager.cacheStats().size).toBe(0);
    await expect(manager.ensure("quick")).rejects.toThrow(/terminated/);
  });
});
