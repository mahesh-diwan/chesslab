import { describe, it, expect } from "vitest";
import {
  canonicalFenKey,
  normalizeUciScore,
  normalizeEvalShape,
  moverEval,
  expectedPointsFromEval,
  expectedPointsLossFromEval,
  outcomeModel,
  barPercent,
  formatEval,
  terminalEval,
  sideToMove,
  MATE_CP,
} from "./evaluation.js";

const START_FEN =
  "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const BLACK_FEN =
  "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1";

describe("evaluation normalization", () => {
  it("normalizes White-to-move centipawn scores without flipping", () => {
    expect(normalizeUciScore({ cp: 85 }, START_FEN)).toEqual({
      cp: 85,
      mate: null,
    });
  });

  it("normalizes Black-to-move centipawn scores into White perspective", () => {
    expect(normalizeUciScore({ cp: 85 }, BLACK_FEN)).toEqual({
      cp: -85,
      mate: null,
    });
    expect(normalizeUciScore({ cp: -40 }, "b")).toEqual({
      cp: 40,
      mate: null,
    });
  });

  it("keeps equality at zero for both sides", () => {
    expect(normalizeUciScore({ cp: 0 }, START_FEN)).toEqual({
      cp: 0,
      mate: null,
    });
    expect(normalizeUciScore({ cp: 0 }, BLACK_FEN)).toEqual({
      cp: 0,
      mate: null,
    });
    expect(expectedPointsFromEval({ cp: 0, mate: null })).toBe(50);
  });

  it("normalizes mate-in-N for White and Black to move", () => {
    expect(normalizeUciScore({ mate: 4 }, START_FEN)).toEqual({
      cp: MATE_CP,
      mate: 4,
    });
    expect(normalizeUciScore({ mate: 4 }, BLACK_FEN)).toEqual({
      cp: -MATE_CP,
      mate: -4,
    });
  });

  it("normalizes losing mate scores separately from centipawns", () => {
    expect(normalizeUciScore({ mate: -3 }, START_FEN)).toEqual({
      cp: -MATE_CP,
      mate: -3,
    });
    expect(normalizeUciScore({ mate: -3 }, BLACK_FEN)).toEqual({
      cp: MATE_CP,
      mate: 3,
    });
    expect(normalizeUciScore({ mate: 0 }, START_FEN)).toEqual({
      cp: 0,
      mate: 0,
    });
  });

  it("handles missing and non-finite scores safely", () => {
    expect(normalizeUciScore({}, START_FEN)).toEqual({ cp: 0, mate: null });
    expect(normalizeUciScore({ cp: NaN }, START_FEN)).toEqual({
      cp: 0,
      mate: null,
    });
    expect(normalizeUciScore(null, START_FEN)).toEqual({ cp: 0, mate: null });
  });

  it("converts White perspective to moving-player perspective", () => {
    expect(moverEval({ cp: 120, mate: null }, true)).toEqual({
      cp: 120,
      mate: null,
    });
    expect(moverEval({ cp: 120, mate: null }, false)).toEqual({
      cp: -120,
      mate: null,
    });
    expect(moverEval({ cp: 0, mate: -3 }, false)).toEqual({
      cp: MATE_CP,
      mate: 3,
    });
  });

  it("computes expected-points loss from the moving player's perspective", () => {
    expect(
      expectedPointsLossFromEval({ cp: 300, mate: null }, { cp: 0, mate: null }, true)
    ).toBeGreaterThan(20);
    expect(
      expectedPointsLossFromEval({ cp: -300, mate: null }, { cp: 0, mate: null }, false)
    ).toBeGreaterThan(20);
    expect(
      expectedPointsLossFromEval({ cp: 0, mate: null }, { cp: 0, mate: null }, false)
    ).toBe(0);
    expect(
      expectedPointsLossFromEval({ cp: 0, mate: null }, { cp: -300, mate: null }, false)
    ).toBe(0);
  });

  it("treats winning and losing mate as terminal expected points", () => {
    expect(expectedPointsFromEval({ mate: 2 })).toBe(100);
    expect(expectedPointsFromEval({ mate: -2 })).toBe(0);
    expect(expectedPointsFromEval({ mate: 0 })).toBe(50);
  });

  it("sets terminal checkmate evaluation from the mated side to move", () => {
    expect(terminalEval({ isCheckmate: true, turn: "w" })).toEqual({
      cp: -MATE_CP,
      mate: -1,
    });
    expect(terminalEval({ isCheckmate: true, turn: "b" })).toEqual({
      cp: MATE_CP,
      mate: 1,
    });
    expect(terminalEval({ isStalemate: true, turn: "w" })).toEqual({
      cp: 0,
      mate: null,
    });
  });
});

describe("evaluation bar and formatting", () => {
  it("places White advantage above the midpoint and Black below it", () => {
    expect(barPercent({ cp: 300, mate: null })).toBeGreaterThan(50);
    expect(barPercent({ cp: 0, mate: null })).toBe(50);
    expect(barPercent({ cp: -300, mate: null })).toBeLessThan(50);
  });

  it("shows mate separately and maps it to bar extremes", () => {
    expect(formatEval({ cp: MATE_CP, mate: 3 })).toBe("+M3");
    expect(formatEval({ cp: -MATE_CP, mate: -2 })).toBe("-M2");
    expect(formatEval({ cp: 55, mate: null })).toBe("+0.6");
    expect(barPercent({ mate: 2 })).toBe(100);
    expect(barPercent({ mate: -2 })).toBe(0);
  });

  it("does not convert centipawns directly to a percentage", () => {
    expect(barPercent({ cp: 1000, mate: null })).toBeLessThan(100);
    expect(barPercent({ cp: -1000, mate: null })).toBeGreaterThan(0);
    expect(barPercent({ cp: 5000, mate: null })).toBeLessThan(100);
  });

  it("keeps the three-outcome heuristic summing to 100", () => {
    for (const cp of [-1500, -300, 0, 120, 900]) {
      const model = outcomeModel({ cp, mate: null });
      expect(model.white + model.draw + model.black).toBeCloseTo(100, 5);
      expect(model.white).toBeGreaterThanOrEqual(0);
      expect(model.draw).toBeGreaterThanOrEqual(0);
      expect(model.black).toBeGreaterThanOrEqual(0);
    }
  });
});

describe("canonical position key", () => {
  it("ignores move clocks but includes placement, side, castling and en passant", () => {
    const base = "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1";
    expect(canonicalFenKey(base)).toBe(
      canonicalFenKey("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 14 42")
    );
    expect(canonicalFenKey(base)).not.toBe(
      canonicalFenKey("r3k2r/8/8/8/8/8/8/R3K2R w KQkq e6 0 1")
    );
    expect(canonicalFenKey(base)).not.toBe(
      canonicalFenKey("r3k2r/8/8/8/8/8/8/R3K2R w KQk - 0 1")
    );
    expect(canonicalFenKey(base)).not.toBe(
      canonicalFenKey("r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1")
    );
  });

  it("normalizes eval shapes and side strings", () => {
    expect(normalizeEvalShape(25)).toEqual({ cp: 25, mate: null });
    expect(normalizeEvalShape({ score: -10 })).toEqual({
      cp: -10,
      mate: null,
    });
    expect(sideToMove(BLACK_FEN)).toBe("b");
    expect(sideToMove("b")).toBe("b");
  });
});
