import { describe, it, expect } from "vitest";
import {
  winPercent,
  expectedPoints,
  expectedPointsLoss,
  accuracyFromLoss,
  moveAccuracyPercent,
  classifyMoveV2,
} from "./grading.js";

describe("winPercent", () => {
  it("maps 0 cp to 50% and is symmetric", () => {
    expect(winPercent(0)).toBe(50);
    expect(winPercent(100)).toBeGreaterThan(50);
    expect(winPercent(-100)).toBeLessThan(50);
    expect(winPercent(100) + winPercent(-100)).toBeCloseTo(100, 8);
  });

  it("matches current project curve formula", () => {
    const cp = 200;
    const expected = 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
    expect(winPercent(cp)).toBeCloseTo(expected, 8);
  });

  it("clamps cp to [-1500, 1500] for EP use", () => {
    expect(winPercent(2000)).toBeCloseTo(winPercent(1500), 8);
    expect(winPercent(-2000)).toBeCloseTo(winPercent(-1500), 8);
  });

  it("handles mate sentinels as full win/loss", () => {
    expect(winPercent(100000)).toBe(100);
    expect(winPercent(-100000)).toBe(0);
    expect(winPercent(Infinity)).toBe(100);
    expect(winPercent(-Infinity)).toBe(0);
    expect(winPercent(NaN)).toBe(50);
  });
});

describe("expectedPoints", () => {
  it("returns 0..100 white expected points on same curve", () => {
    expect(expectedPoints(0)).toBe(50);
    expect(expectedPoints(300)).toBeCloseTo(winPercent(300), 8);
  });

  it("is mildly rating-aware (lower rating => flatter curve), default 1500 unchanged", () => {
    // At equal cp, lower-rated player has expected points closer to 50 (flatter).
    const cp = 200;
    const ep1500 = expectedPoints(cp, 1500);
    const ep1000 = expectedPoints(cp, 1000);
    const ep2000 = expectedPoints(cp, 2000);
    expect(ep1500).toBeCloseTo(winPercent(cp), 8);
    expect(ep1000).toBeLessThan(ep1500);
    expect(ep1000).toBeGreaterThan(50);
    expect(ep2000).toBeGreaterThan(ep1500);
    // Clamped scaling: extreme ratings do not explode.
    expect(expectedPoints(cp, 100)).toBeCloseTo(expectedPoints(cp, 1500 * 0.75), 8);
    expect(expectedPoints(cp, 4000)).toBeCloseTo(expectedPoints(cp, 1500 * 1.25), 8);
  });

  it("defaults rating to 1500 when missing/invalid", () => {
    expect(expectedPoints(120)).toBeCloseTo(expectedPoints(120, 1500), 8);
    expect(expectedPoints(120, undefined)).toBeCloseTo(expectedPoints(120, 1500), 8);
    expect(expectedPoints(120, null)).toBeCloseTo(expectedPoints(120, 1500), 8);
    expect(expectedPoints(120, "bad")).toBeCloseTo(expectedPoints(120, 1500), 8);
    expect(expectedPoints(120, 0)).toBeCloseTo(expectedPoints(120, 1500), 8);
  });

  it("clamps cp and handles mate sentinels", () => {
    expect(expectedPoints(99999)).toBe(100);
    expect(expectedPoints(-99999)).toBe(0);
    expect(expectedPoints(2000)).toBeCloseTo(expectedPoints(1500), 8);
  });
});

describe("expectedPointsLoss", () => {
  it("returns 0 for equal or improving move (white)", () => {
    expect(expectedPointsLoss(100, 100, true)).toBe(0);
    expect(expectedPointsLoss(100, 200, true)).toBe(0);
  });

  it("returns positive mover-perspective loss for white blunder", () => {
    const loss = expectedPointsLoss(100, -200, true);
    expect(loss).toBeGreaterThan(0);
    const before = expectedPoints(100);
    const after = expectedPoints(-200);
    expect(loss).toBeCloseTo(before - after, 8);
  });

  it("uses mover perspective for black", () => {
    // Black wants eval to go down (more negative = good for black).
    // Black moves from -100 (good for black) to +200 (bad for black) => loss.
    const loss = expectedPointsLoss(-100, 200, false);
    const beforeForBlack = 100 - expectedPoints(-100);
    const afterForBlack = 100 - expectedPoints(200);
    expect(loss).toBeCloseTo(Math.max(0, beforeForBlack - afterForBlack), 8);
    expect(loss).toBeGreaterThan(0);
  });

  it("returns 0 when black improves", () => {
    expect(expectedPointsLoss(100, -100, false)).toBe(0);
  });

  it("defaults rating to 1500 for missing/invalid rating", () => {
    expect(expectedPointsLoss(100, -100, true, undefined)).toBeCloseTo(
      expectedPointsLoss(100, -100, true, 1500),
      8,
    );
    expect(expectedPointsLoss(100, -100, true, "nope")).toBeCloseTo(
      expectedPointsLoss(100, -100, true, 1500),
      8,
    );
  });

  it("handles mate sentinels explicitly", () => {
    expect(expectedPointsLoss(100000, -100000, true)).toBeCloseTo(100, 8);
    expect(expectedPointsLoss(-100000, 100000, false)).toBeCloseTo(100, 8);
    expect(expectedPointsLoss(100000, 100000, true)).toBe(0);
  });
});

describe("accuracyFromLoss", () => {
  it("returns 100 for zero loss", () => {
    expect(accuracyFromLoss(0)).toBe(100);
  });

  it("uses ChessGrader-style formula and clamps", () => {
    const loss = 5;
    const expected = Math.max(0, Math.min(100, 100 - 7.2 * (loss ** 1.75)));
    expect(accuracyFromLoss(loss)).toBeCloseTo(expected, 8);
    expect(accuracyFromLoss(100)).toBe(0);
    expect(accuracyFromLoss(-1)).toBe(100);
  });
});

describe("moveAccuracyPercent", () => {
  it("returns 100 when playedBest is true", () => {
    expect(
      moveAccuracyPercent({ playedBest: true, expectedLoss: 20 }),
    ).toBe(100);
  });

  it("uses expectedLoss when finite", () => {
    expect(
      moveAccuracyPercent({ playedBest: false, expectedLoss: 0 }),
    ).toBe(100);
    expect(
      moveAccuracyPercent({ playedBest: false, expectedLoss: 5 }),
    ).toBeCloseTo(accuracyFromLoss(5), 8);
  });

  it("falls back safely when expectedLoss missing/non-finite", () => {
    expect(moveAccuracyPercent({ playedBest: false })).toBe(0);
    expect(moveAccuracyPercent({ playedBest: false, expectedLoss: NaN })).toBe(0);
    expect(moveAccuracyPercent({ playedBest: false, expectedLoss: Infinity })).toBe(0);
  });

  it("handles mate fields without crashing (caller gives expectedLoss)", () => {
    expect(
      moveAccuracyPercent({
        playedBest: false,
        mateBefore: 2,
        mateAfter: null,
        expectedLoss: 10,
      }),
    ).toBeCloseTo(accuracyFromLoss(10), 8);
  });
});


describe("classifyMoveV2", () => {
  it("classifies ordinary EP loss bands", () => {
    expect(classifyMoveV2({ expectedLoss: 0, playedBest: false }).grade).toBe("Excellent");
    expect(classifyMoveV2({ expectedLoss: 1.9, playedBest: false }).grade).toBe("Excellent");
    expect(classifyMoveV2({ expectedLoss: 2, playedBest: false }).grade).toBe("Good");
    expect(classifyMoveV2({ expectedLoss: 4.9, playedBest: false }).grade).toBe("Good");
    expect(classifyMoveV2({ expectedLoss: 5, playedBest: false }).grade).toBe("Inaccuracy");
    expect(classifyMoveV2({ expectedLoss: 9.9, playedBest: false }).grade).toBe("Inaccuracy");
    expect(classifyMoveV2({ expectedLoss: 10, playedBest: false }).grade).toBe("Mistake");
    expect(classifyMoveV2({ expectedLoss: 19.9, playedBest: false }).grade).toBe("Mistake");
    expect(classifyMoveV2({ expectedLoss: 20, playedBest: false }).grade).toBe("Blunder");
    expect(classifyMoveV2({ expectedLoss: 40, playedBest: false }).grade).toBe("Blunder");
  });

  it("returns Best for played best and exposes loss fields", () => {
    const r = classifyMoveV2({ playedBest: true, expectedLoss: 0 });
    expect(r.grade).toBe("Best");
    expect(r.reason).toBe("best");
    expect(r.expectedLoss).toBe(0);
    expect(r.accuracyLoss).toBe(0);
  });

  it("treats same mate distance as best-equivalent", () => {
    const r = classifyMoveV2({
      playedBest: false,
      isBestEquivalent: false,
      mateBefore: 3,
      mateAfter: 3,
      expectedLoss: 0,
    });
    expect(r.grade).toBe("Best");
    expect(r.reason).toBe("best-equivalent");
  });

  it("treats non-mating tie within 10cp as best-equivalent", () => {
    const r = classifyMoveV2({
      playedBest: false,
      cpAfter: 120,
      secondEvalCp: 112,
      expectedLoss: 1,
      mateBefore: null,
      mateAfter: null,
    });
    expect(r.grade).toBe("Best");
    expect(r.reason).toBe("best-equivalent");
  });

  it("does not mark best-equivalent when cp gap over 10", () => {
    const r = classifyMoveV2({
      playedBest: false,
      cpAfter: 120,
      secondEvalCp: 100,
      expectedLoss: 3,
    });
    expect(r.grade).not.toBe("Best");
  });

  it("marks Forced before other labels", () => {
    const r = classifyMoveV2({ legalMoves: 1, expectedLoss: 30, playedBest: false });
    expect(r.grade).toBe("Forced");
    expect(r.reason).toBe("forced");
  });

  it("marks Book for low-loss book move", () => {
    const r = classifyMoveV2({ isBook: true, expectedLoss: 1, playedBest: false });
    expect(r.grade).toBe("Book");
    expect(r.reason).toBe("book");
  });

  it("does not mark Book when loss is high", () => {
    const r = classifyMoveV2({ isBook: true, expectedLoss: 12, playedBest: false });
    expect(r.grade).not.toBe("Book");
  });

  it("marks missed mate-in-1 as Miss", () => {
    const r = classifyMoveV2({ missedMateInOne: true, playedBest: false, expectedLoss: 0 });
    expect(r.grade).toBe("Miss");
    expect(r.reason).toBe("missed-mate");
  });

  it("marks lost forced mate but still winning as Miss", () => {
    const r = classifyMoveV2({
      mateBefore: 2,
      mateAfter: null,
      winAfter: 95,
      cpAfter: 800,
      expectedLoss: 4,
      playedBest: false,
    });
    expect(r.grade).toBe("Miss");
    expect(r.reason).toBe("lost-forced-mate");
  });

  it("marks missed tactic/opportunity as Miss only with meaningful loss", () => {
    expect(
      classifyMoveV2({ missedTactic: true, expectedLoss: 12, playedBest: false }).grade,
    ).toBe("Miss");
    expect(
      classifyMoveV2({ missedTactic: true, expectedLoss: 4, playedBest: false }).grade,
    ).not.toBe("Miss");
    expect(
      classifyMoveV2({ opponentPrevDrop: true, expectedLoss: 12, playedBest: false }).reason,
    ).toBe("missed-opportunity");
  });

  it("marks Miss when winning after opponent blunder but gave it back (win swing)", () => {
    const r = classifyMoveV2({
      opponentPrevDrop: true,
      expectedLoss: 8, // below 10 EP but big win swing
      winBefore: 75,
      winAfter: 50,
      playedBest: false,
    });
    expect(r.grade).toBe("Miss");
    expect(r.reason).toBe("missed-opportunity");
  });

  it("does not mark Miss win-swing when not previously winning enough", () => {
    const r = classifyMoveV2({
      opponentPrevDrop: true,
      expectedLoss: 8,
      winBefore: 65,
      winAfter: 50,
      playedBest: false,
    });
    expect(r.grade).not.toBe("Miss");
  });

  it("awards Brilliant only when verified sacrifice best and sound", () => {
    const base = {
      playedBest: true,
      sacrifice: true,
      verified: true,
      winBefore: 55,
      cpBefore: 80,
      winAfter: 60,
      mateAfter: null,
      expectedLoss: 0,
    };
    expect(classifyMoveV2(base).grade).toBe("Brilliant");
    expect(classifyMoveV2({ ...base, verified: false }).grade).toBe("Best");
    expect(classifyMoveV2({ ...base, sacrifice: false }).grade).toBe("Best");
    expect(classifyMoveV2({ ...base, winBefore: 95, cpBefore: 800 }).grade).toBe("Best");
    expect(classifyMoveV2({ ...base, winAfter: 30, mateAfter: null }).grade).toBe("Best");
  });

  it("awards Great for only-good-move by pv gap", () => {
    const r = classifyMoveV2({
      playedBest: true,
      pvGapWin: 20,
      winBefore: 55,
      winAfter: 56,
      expectedLoss: 0,
    });
    expect(r.grade).toBe("Great");
    expect(r.reason).toBe("great-only-move");
  });

  it("awards Great for punish", () => {
    const r = classifyMoveV2({
      playedBest: true,
      opponentPrevDrop: true,
      winBefore: 40,
      winAfter: 80,
      expectedLoss: 0,
    });
    expect(r.grade).toBe("Great");
    expect(r.reason).toBe("great-punish");
  });

  it("awards Great for losing->equal and equal->winning swings (best move)", () => {
    const losingToEqual = classifyMoveV2({
      playedBest: true,
      expectedLoss: 0,
      winBefore: 30,
      winAfter: 50,
    });
    expect(losingToEqual.grade).toBe("Great");
    expect(losingToEqual.reason).toBe("great-swing");

    const equalToWinning = classifyMoveV2({
      playedBest: true,
      expectedLoss: 0,
      winBefore: 50,
      winAfter: 75,
    });
    expect(equalToWinning.grade).toBe("Great");
    expect(equalToWinning.reason).toBe("great-swing");
  });

  it("does not award Great swing when not best or not a qualifying transition", () => {
    expect(
      classifyMoveV2({ playedBest: false, expectedLoss: 0, winBefore: 30, winAfter: 50 }).grade,
    ).not.toBe("Great");
    expect(
      classifyMoveV2({ playedBest: true, expectedLoss: 0, winBefore: 40, winAfter: 60 }).grade,
    ).not.toBe("Great");
  });

  it("falls back to ordinary band when data insufficient", () => {
    const r = classifyMoveV2({ expectedLoss: 12 });
    expect(r.grade).toBe("Mistake");
    expect(r.accuracyLoss).toBe(12);
  });
});

describe("classifyMoveV2 perspective guards", () => {
  it("does not call missed mate when checkmate was delivered", () => {
    const r = classifyMoveV2({
      playedBest: false,
      missedMateInOne: false,
      mateInOne: "Qh5#",
      givesCheckmate: true,
      expectedLoss: 0,
      winBefore: 99,
      winAfter: 100,
    });
    expect(r.grade).not.toBe("Miss");
  });

  it("does not mark Miss when mateAfter is unknown (undefined)", () => {
    const r = classifyMoveV2({
      playedBest: false,
      mateBefore: 2,
      // mateAfter omitted/unknown
      winAfter: 99,
      cpAfter: 900,
      expectedLoss: 1,
    });
    expect(r.grade).not.toBe("Miss");
  });

  it("handles black-perspective cp for still-winning gate via isWhite", () => {
    // White-perspective cp +600 means white winning; for black mover cp is -600 (not winning).
    // winAfter also not winning for black.
    const r = classifyMoveV2({
      playedBest: false,
      mateBefore: 3,
      mateAfter: null,
      winAfter: 45,
      cpAfter: 600, // white-perspective
      isWhite: false,
      expectedLoss: 1,
    });
    expect(r.grade).not.toBe("Miss");
  });

  it("treats mover-perspective cp tie with isWhite", () => {
    const r = classifyMoveV2({
      playedBest: false,
      isBestEquivalent: false,
      cpAfter: -120, // white perspective, black to move => mover cp +120
      secondEvalCp: -125,
      isWhite: false,
      mateBefore: null,
      mateAfter: null,
      expectedLoss: 0.2,
      winBefore: 60,
      winAfter: 60,
    });
    expect(r.grade).toBe("Best");
  });
});

describe("classifyMoveV2 tricky", () => {
  it("marks Good-range tricky move as Tricky", () => {
    const r = classifyMoveV2({ playedBest: false, expectedLoss: 3, tricky: true });
    expect(r.grade).toBe("Tricky");
    expect(r.reason).toBe("tricky");
  });

  it("marks Inaccuracy-range tricky move as Tricky", () => {
    const r = classifyMoveV2({ playedBest: false, expectedLoss: 7, tricky: true });
    expect(r.grade).toBe("Tricky");
    expect(r.reason).toBe("tricky");
  });

  it("does not override Mistake/Blunder with Tricky", () => {
    expect(classifyMoveV2({ playedBest: false, expectedLoss: 12, tricky: true }).grade).toBe("Mistake");
    expect(classifyMoveV2({ playedBest: false, expectedLoss: 25, tricky: true }).grade).toBe("Blunder");
  });

  it("does not override Best/Great/Brilliant/Forced/Book/Miss", () => {
    expect(classifyMoveV2({ playedBest: true, expectedLoss: 0, tricky: true }).grade).toBe("Best");
    expect(classifyMoveV2({ isForced: true, expectedLoss: 2, tricky: true }).grade).toBe("Forced");
    expect(classifyMoveV2({ isBook: true, expectedLoss: 1, tricky: true }).grade).toBe("Book");
    expect(classifyMoveV2({ missedMateInOne: true, expectedLoss: 2, tricky: true }).grade).toBe("Miss");
    expect(classifyMoveV2({ playedBest: true, expectedLoss: 0, tricky: true, verified: true, sacrifice: true, winBefore: 60, winAfter: 80 }).grade).toBe("Brilliant");
  });
});
