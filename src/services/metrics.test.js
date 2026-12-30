import { describe, it, expect } from "vitest";
import {
  clamp,
  roundTo10,
  moveAccuracy,
  estimateRating,
  materialPoints,
  classifyPhase,
  computeGameMetrics,
  cpToWinRate,
  classifyMove,
} from "./metrics.js";
import {
  cpToWinRate as analyzerCpToWinRate,
  classifyMove as analyzerClassifyMove,
} from "./analyzer.js";
import { START_FEN, makeAnalysis } from "./test-utils.js";

const LOW_MATERIAL_FEN = "8/8/8/3qk3/8/8/8/4K3 w - - 0 1";

function metricEntry(
  color,
  {
    winRateLoss,
    evalBefore = 0,
    evalAfter = 0,
    fenBefore = START_FEN,
    classification = "Good",
  } = {},
) {
  return {
    color,
    winRateLoss,
    evalBefore,
    evalAfter,
    fenBefore,
    classification,
    san: color === "w" ? "e4" : "e5",
  };
}

describe("basic helpers", () => {
  it("clamps and rounds to tens", () => {
    expect(clamp(5, 0, 10)).toBe(5);
    expect(clamp(-1, 0, 10)).toBe(0);
    expect(clamp(11, 0, 10)).toBe(10);
    expect(roundTo10(1234)).toBe(1230);
    expect(roundTo10(1235)).toBe(1240);
    expect(roundTo10(-4)).toBe(0);
  });

  it("keeps analyzer re-exports working", () => {
    expect(analyzerCpToWinRate).toBe(cpToWinRate);
    expect(analyzerClassifyMove).toBe(classifyMove);
    expect(cpToWinRate(0)).toBe(50);
    expect(classifyMove(0, true)).toBe("Best");
    expect(classifyMove(20)).toBe("Blunder");
  });
});

describe("moveAccuracy", () => {
  it("is about 100 at zero loss and follows the exponential formula", () => {
    expect(moveAccuracy(0)).toBe(100);
    const expected = 103.1668 * Math.exp(-0.04354 * 10) - 3.1669;
    expect(moveAccuracy(10)).toBeCloseTo(expected, 8);
  });

  it("clamps to 0..100", () => {
    expect(moveAccuracy(-5)).toBe(100);
    expect(moveAccuracy(10000)).toBe(0);
  });
});

describe("estimateRating", () => {
  it("uses the heuristic formula and rounds to 10", () => {
    expect(estimateRating(80, 40)).toBe(1560);
    expect(estimateRating(50, 100)).toBe(roundTo10(400 + 18 * 50 - 7 * 100));
  });

  it("returns null for missing inputs and clamps the range", () => {
    expect(estimateRating(null, 40)).toBeNull();
    expect(estimateRating(80, null)).toBeNull();
    expect(estimateRating(80, undefined)).toBeNull();
    expect(estimateRating(0, 1000)).toBe(300);
    expect(estimateRating(100, -100)).toBe(2800);
  });
});

describe("materialPoints", () => {
  it("sums non-king, non-pawn material with n/b=3 r=5 q=9 for both sides", () => {
    expect(materialPoints(START_FEN)).toBe(62);
    expect(materialPoints(LOW_MATERIAL_FEN)).toBe(9);
    expect(
      materialPoints("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"),
    ).toBe(62);
  });

  it("excludes pawns from material total and phase classification", () => {
    const pawnsAndQueen = "pppppppp/8/8/3qk3/8/8/PPPPPPPP/4K3 w - - 0 1";
    expect(materialPoints(pawnsAndQueen)).toBe(9);
    const analysis = Array.from({ length: 21 }, () => ({
      fenBefore: pawnsAndQueen,
    }));
    expect(classifyPhase(analysis, 20)).toBe("endgame");
    expect(classifyPhase(analysis, 19)).toBe("opening");
  });
});

describe("classifyPhase", () => {
  it("treats plies 0..19 as opening even with low material", () => {
    const analysis = Array.from({ length: 22 }, () => ({
      fenBefore: LOW_MATERIAL_FEN,
    }));
    expect(classifyPhase(analysis, 0)).toBe("opening");
    expect(classifyPhase(analysis, 19)).toBe("opening");
    expect(classifyPhase(analysis, 20)).toBe("endgame");
    expect(classifyPhase(analysis, 21)).toBe("endgame");
  });

  it("uses materialPoints after ply 20 for endgame vs middlegame", () => {
    const analysis = Array.from({ length: 22 }, () => ({
      fenBefore: START_FEN,
    }));
    analysis[21] = { fenBefore: LOW_MATERIAL_FEN };
    expect(classifyPhase(analysis, 20)).toBe("middlegame");
    expect(classifyPhase(analysis, 21)).toBe("endgame");
  });
});

describe("computeGameMetrics", () => {
  it("computes side accuracy, ACPL, phases, and clamps mate evals", () => {
    const analysis = [
      metricEntry("w", { winRateLoss: 0, evalBefore: 0, evalAfter: 0 }),
      metricEntry("b", { winRateLoss: 10, evalBefore: 0, evalAfter: 100 }),
      metricEntry("w", { winRateLoss: undefined, evalBefore: 100000, evalAfter: 0 }),
      metricEntry("b", { winRateLoss: 0, evalBefore: -100, evalAfter: -200 }),
    ];

    const { bySide } = computeGameMetrics(analysis);

    const fallbackWinLoss =
      cpToWinRate(1000) - cpToWinRate(0);
    const expectedWhiteAccuracy =
      (moveAccuracy(0) + moveAccuracy(fallbackWinLoss)) / 2;
    expect(bySide.w.moves).toBe(2);
    expect(bySide.w.accuracy).toBeCloseTo(expectedWhiteAccuracy, 8);
    expect(bySide.w.acpl).toBe(500);
    expect(bySide.w.estRating).toBeNull();
    expect(bySide.w.phases.opening.moves).toBe(2);
    expect(bySide.w.phases.middlegame).toEqual({
      moves: 0,
      accuracy: null,
      acpl: null,
    });
    expect(bySide.w.phases.endgame).toEqual({
      moves: 0,
      accuracy: null,
      acpl: null,
    });

    const expectedBlackAccuracy =
      (moveAccuracy(10) + moveAccuracy(0)) / 2;
    expect(bySide.b.moves).toBe(2);
    expect(bySide.b.accuracy).toBeCloseTo(expectedBlackAccuracy, 8);
    expect(bySide.b.acpl).toBe(50);
    expect(bySide.b.estRating).toBeNull();
  });

  it("splits phases by index/material and estimates rating at 6+ moves", () => {
    const analysis = [];
    for (let i = 0; i < 24; i++) {
      const color = i % 2 === 0 ? "w" : "b";
      const fenBefore =
        i >= 22 ? LOW_MATERIAL_FEN : START_FEN;
      analysis.push(
        metricEntry(color, {
          winRateLoss: 0,
          evalBefore: 0,
          evalAfter: 0,
          fenBefore,
        }),
      );
    }

    const { bySide } = computeGameMetrics(analysis);
    for (const side of ["w", "b"]) {
      const metrics = bySide[side];
      expect(metrics.moves).toBe(12);
      expect(metrics.accuracy).toBeCloseTo(moveAccuracy(0), 8);
      expect(metrics.acpl).toBe(0);
      expect(metrics.estRating).toBe(
        roundTo10(clamp(400 + 18 * moveAccuracy(0), 300, 2800)),
      );
      expect(metrics.phases.opening.moves).toBe(10);
      expect(metrics.phases.middlegame.moves).toBe(1);
      expect(metrics.phases.endgame.moves).toBe(1);
      expect(metrics.phases.opening.accuracy).toBeCloseTo(moveAccuracy(0), 8);
      expect(metrics.phases.endgame.accuracy).toBeCloseTo(moveAccuracy(0), 8);
    }
  });

  it("uses per-move accuracy when present and excludes forced only", () => {
    const analysis = [
      { ...metricEntry("w", { winRateLoss: 20, evalBefore: 0, evalAfter: -200 }), accuracy: 42, classification: "Mistake" },
      { ...metricEntry("b", { winRateLoss: 0, evalBefore: 0, evalAfter: 0 }), accuracy: 100, classification: "Book" },
      { ...metricEntry("w", { winRateLoss: 99, evalBefore: 0, evalAfter: 0 }), accuracy: 100, classification: "Forced" },
      { ...metricEntry("b", { winRateLoss: 5, evalBefore: 0, evalAfter: -50 }), accuracy: 88, classification: "Inaccuracy" },
    ];
    const { bySide } = computeGameMetrics(analysis);
    expect(bySide.w.moves).toBe(1); // forced excluded
    expect(bySide.w.accuracy).toBeCloseTo(42, 8);
    expect(bySide.b.moves).toBe(2); // book counted
    expect(bySide.b.accuracy).toBeCloseTo((100 + 88) / 2, 8);
  });

  it("falls back to expectedLoss/legacy winRateLoss when accuracy missing", () => {
    const analysis = [
      { ...metricEntry("w", { winRateLoss: 0, evalBefore: 0, evalAfter: 0 }), expectedLoss: 0 },
      { ...metricEntry("b", { winRateLoss: 10, evalBefore: 0, evalAfter: 100 }) }, // legacy
    ];
    const { bySide } = computeGameMetrics(analysis);
    expect(bySide.w.accuracy).toBeCloseTo(100, 8);
    expect(bySide.b.accuracy).toBeCloseTo(moveAccuracy(10), 8);
  });

  it("returns null accuracy for a side with no moves", () => {
    const analysis = makeAnalysis(4).map((entry, i) => ({
      ...entry,
      color: i % 2 === 0 ? "b" : "w",
      winRateLoss: 0,
    }));
    const { bySide } = computeGameMetrics(analysis);
    expect(bySide.w.moves).toBe(2);
    expect(bySide.b.moves).toBe(2);
    const empty = computeGameMetrics([]);
    expect(empty.bySide.w).toEqual({
      moves: 0,
      accuracy: null,
      acpl: null,
      phases: {
        opening: { moves: 0, accuracy: null, acpl: null },
        middlegame: { moves: 0, accuracy: null, acpl: null },
        endgame: { moves: 0, accuracy: null, acpl: null },
      },
      estRating: null,
    });
  });
});
