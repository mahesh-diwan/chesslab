import { describe, it, expect } from "vitest";
import { createPositionCache } from "./positionCache.js";

const START_FEN =
  "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const START_BLACK_FEN =
  "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1";

function report(overrides = {}) {
  return {
    bestMove: "e2e4",
    score: 25,
    mate: null,
    pv: "e2e4 e7e5",
    pvTokens: ["e2e4", "e7e5"],
    second: { score: 15, mate: null, move: "d2d4" },
    lines: [{ multipv: 1, pv: ["e2e4"], score: 25 }],
    ...overrides,
  };
}

describe("position cache", () => {
  it("stores and retrieves a result with canonical FEN and returns a clone", () => {
    const cache = createPositionCache();
    cache.set(
      START_FEN,
      { engineType: "quick", multipv: 1, qualityType: "movetime", quality: 200 },
      report()
    );

    const hit = cache.get(
      "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 8 20",
      { engineType: "quick", multipv: 1, qualityType: "movetime", quality: 150 }
    );
    expect(hit).toMatchObject({
      bestMove: "e2e4",
      score: 25,
      fromCache: true,
    });
    expect(cache.stats()).toMatchObject({ hits: 1, misses: 0, size: 1 });

    hit.pvTokens.push("mutated");
    hit.second.score = 999;
    hit.lines[0].pv.push("mutated");
    const again = cache.get(START_FEN, {
      engineType: "quick",
      multipv: 1,
      qualityType: "movetime",
      quality: 200,
    });
    expect(again.pvTokens).toEqual(["e2e4", "e7e5"]);
    expect(again.second.score).toBe(15);
    expect(again.lines[0].pv).toEqual(["e2e4"]);
  });

  it("does not reuse a weaker result for a stronger search budget", () => {
    const cache = createPositionCache();
    cache.set(
      START_FEN,
      { engineType: "full", multipv: 1, qualityType: "movetime", quality: 200 },
      report({ score: 20 })
    );
    expect(
      cache.get(START_FEN, {
        engineType: "full",
        multipv: 1,
        qualityType: "movetime",
        quality: 900,
      })
    ).toBeNull();
    expect(cache.stats().misses).toBe(1);
  });

  it("replaces a weaker entry with a stronger one and serves weaker requests", () => {
    const cache = createPositionCache();
    const opts = { engineType: "full", multipv: 1, qualityType: "movetime" };
    cache.set(START_FEN, { ...opts, quality: 200 }, report({ score: 20 }));
    cache.set(START_FEN, { ...opts, quality: 900 }, report({ score: 65 }));
    const hit = cache.get(START_FEN, { ...opts, quality: 300 });
    expect(hit.score).toBe(65);
    expect(cache.stats().size).toBe(1);
  });

  it("separates castling rights, en passant squares, side to move and engine", () => {
    const cache = createPositionCache();
    const castling = "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1";
    const noCastling = "r3k2r/8/8/8/8/8/8/R3K2R w - - 0 1";
    const ep = "r3k2r/8/8/8/8/8/8/R3K2R w KQkq e6 0 1";
    const opts = { engineType: "quick", multipv: 1, qualityType: "movetime", quality: 200 };

    cache.set(START_FEN, opts, report({ score: 10 }));
    cache.set(castling, opts, report({ score: 15 }));
    cache.set(noCastling, opts, report({ score: 20 }));
    cache.set(ep, opts, report({ score: 30 }));
    cache.set(START_BLACK_FEN, opts, report({ score: 40 }));

    expect(cache.get(START_FEN, opts).score).toBe(10);
    expect(cache.get(castling, opts).score).toBe(15);
    expect(cache.get(noCastling, opts).score).toBe(20);
    expect(cache.get(ep, opts).score).toBe(30);
    expect(cache.get(START_BLACK_FEN, opts).score).toBe(40);
    expect(cache.get(castling, { ...opts, engineType: "full" })).toBeNull();
    expect(cache.get(castling, { ...opts, multipv: 2 })).toBeNull();
  });

  it("evicts least-recently-used entries and supports clear", () => {
    const cache = createPositionCache({ maxEntries: 2 });
    const opts = { engineType: "quick", multipv: 1, qualityType: "movetime", quality: 100 };
    const fen = (n) =>
      `r3k2r/8/8/8/8/8/8/R3K2R w ${["KQkq", "KQk", "KQ"][n - 1]} - 0 1`;
    cache.set(fen(1), opts, report({ score: 1 }));
    cache.set(fen(2), opts, report({ score: 2 }));
    expect(cache.get(fen(1), opts).score).toBe(1);
    cache.set(fen(3), opts, report({ score: 3 }));
    expect(cache.get(fen(2), opts)).toBeNull();
    expect(cache.get(fen(1), opts).score).toBe(1);
    expect(cache.get(fen(3), opts).score).toBe(3);
    cache.clear();
    expect(cache.stats()).toEqual({ hits: 0, misses: 0, size: 0, maxEntries: 2 });
  });
});
