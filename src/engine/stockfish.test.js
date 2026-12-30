import { describe, it, expect } from "vitest";
import { createEngineClient } from "./stockfish.js";

class FakeWorker {
  constructor() {
    this.posted = [];
    this.onmessage = null;
    this.onerror = null;
    this.terminated = false;
  }

  postMessage(message) {
    this.posted.push(message);
  }

  emit(data) {
    this.onmessage?.({ data });
  }

  fail(message) {
    this.onerror?.({ message, preventDefault() {} });
  }

  terminate() {
    this.terminated = true;
  }
}

function makeClient() {
  const workers = [];
  const client = createEngineClient(() => {
    const worker = new FakeWorker();
    workers.push(worker);
    return worker;
  });
  return { client, workers };
}

describe("createEngineClient", () => {
  it("queues jobs serially, forwards string messages, and resolves on bestmove", async () => {
    const { client, workers } = makeClient();
    const received = [];

    const first = client.run({
      commands: ["position fen A", "go depth 1"],
      onMessage: (msg) => received.push(msg),
    });
    const second = client.run({
      commands: ["position fen B", "go depth 2"],
    });

    expect(workers).toHaveLength(1);
    expect(workers[0].posted).toEqual(["position fen A", "go depth 1"]);

    workers[0].emit({ not: "a string" });
    workers[0].emit("info depth 1 multipv 1 score cp 10 pv e2e4");
    workers[0].emit("bestmove e2e4 ponder e7e5");
    expect(await first).toEqual({ aborted: false, bestMove: "e2e4" });
    expect(received).toEqual([
      "info depth 1 multipv 1 score cp 10 pv e2e4",
      "bestmove e2e4 ponder e7e5",
    ]);

    expect(workers[0].posted).toEqual([
      "position fen A",
      "go depth 1",
      "position fen B",
      "go depth 2",
    ]);

    workers[0].emit("bestmove d2d4");
    expect(await second).toEqual({ aborted: false, bestMove: "d2d4" });
  });

  it("resolves aborted without posting when signal is already aborted", async () => {
    const { client, workers } = makeClient();
    const controller = new AbortController();
    controller.abort();

    const result = await client.run(
      { commands: ["go depth 1"] },
      { signal: controller.signal }
    );

    expect(result.aborted).toBe(true);
    expect(workers).toHaveLength(0);
  });

  it("posts stop on abort during run, waits for bestmove, then continues queue", async () => {
    const { client, workers } = makeClient();
    const controller = new AbortController();

    const first = client.run({ commands: ["go depth 1"] }, { signal: controller.signal });
    const second = client.run({ commands: ["go depth 2"] });

    controller.abort();
    expect(workers[0].posted).toEqual(["go depth 1", "stop"]);
    expect(workers[0].posted).not.toContain("go depth 2");

    workers[0].emit("bestmove (none)");
    const firstResult = await first;
    expect(firstResult.aborted).toBe(true);

    expect(workers[0].posted).toEqual(["go depth 1", "stop", "go depth 2"]);
    workers[0].emit("bestmove e2e4");
    expect(await second).toEqual({ aborted: false, bestMove: "e2e4" });
  });

  it("resolves queued job aborted immediately when its signal aborts before start", async () => {
    const { client, workers } = makeClient();
    const first = client.run({ commands: ["go depth 1"] });
    const controller = new AbortController();
    const second = client.run(
      { commands: ["go depth 2"] },
      { signal: controller.signal }
    );

    controller.abort();
    expect((await second).aborted).toBe(true);
    expect(workers[0].posted).toEqual(["go depth 1"]);

    workers[0].emit("bestmove e2e4");
    await first;
    expect(workers[0].posted).toEqual(["go depth 1"]);
  });

  it("rejects current job with a friendly error on worker error and continues safely", async () => {
    const { client, workers } = makeClient();
    const first = client.run({ commands: ["go depth 1"] });
    const second = client.run({ commands: ["go depth 2"] });

    workers[0].fail("raw stack trace text");

    await expect(first).rejects.toThrow(/Stockfish/i);
    expect(workers[0].terminated).toBe(true);
    expect(workers).toHaveLength(2);
    expect(workers[1].posted).toEqual(["go depth 2"]);

    workers[1].emit("bestmove e2e4");
    expect(await second).toEqual({ aborted: false, bestMove: "e2e4" });
  });

  it("terminates worker and resolves pending jobs aborted", async () => {
    const { client, workers } = makeClient();
    const first = client.run({ commands: ["go depth 1"] });
    const second = client.run({ commands: ["go depth 2"] });

    client.terminate();
    expect(workers[0].terminated).toBe(true);
    expect((await first).aborted).toBe(true);
    expect((await second).aborted).toBe(true);
  });

  it("supports a custom until marker", async () => {
    const { client, workers } = makeClient();
    const job = client.run({
      commands: ["isready"],
      until: "readyok",
    });

    workers[0].emit("readyok");
    expect(await job).toEqual({ aborted: false, bestMove: null });
  });
});
