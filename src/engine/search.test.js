import { describe, it, expect } from "vitest";
import { searchPosition } from "./search.js";

describe("searchPosition", () => {
  it("keeps the first mate depth when Stockfish repeats a mate line", async () => {
    const lines = [
      "info depth 4 seldepth 2 multipv 1 score mate 1 nodes 10 nps 100 time 1 pv d8h4",
      "info depth 5 seldepth 2 multipv 1 score mate 1 nodes 40 nps 100 time 2 pv d8h4",
      "info depth 245 seldepth 2 multipv 1 score mate 1 nodes 7351 nps 432411 time 17 pv d8h4",
    ];
    const client = {
      async run(job) {
        for (const line of lines) job.onMessage?.(line);
        job.onMessage?.("bestmove d8h4");
        return { aborted: false, bestMove: "d8h4" };
      },
    };
    const report = await searchPosition(
      client,
      "rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2",
      { movetime: 180, cache: null }
    );
    expect(report).toMatchObject({
      bestMove: "d8h4",
      mate: -1,
      depth: 4,
      seldepth: 2,
      incomplete: false,
    });
  });

  it("updates depth when a later search finds a shorter mate", async () => {
    const lines = [
      "info depth 6 seldepth 8 multipv 1 score mate 3 nodes 100 time 4 pv e2e4",
      "info depth 9 seldepth 6 multipv 1 score mate 1 nodes 300 time 9 pv d1h5",
      "info depth 12 seldepth 6 multipv 1 score mate 1 nodes 500 time 12 pv d1h5",
    ];
    const client = {
      async run(job) {
        for (const line of lines) job.onMessage?.(line);
        job.onMessage?.("bestmove d1h5");
        return { aborted: false, bestMove: "d1h5" };
      },
    };
    const report = await searchPosition(
      client,
      "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
      { movetime: 180, cache: null }
    );
    expect(report.depth).toBe(9);
    expect(report.mate).toBe(1);
    expect(report.bestMove).toBe("d1h5");
  });
});
