import { describe, it, expect } from "vitest";
import { classifyMove, MOVE_CLASSES } from "./moveClassifier.js";
import { MATE_CP } from "./evaluation.js";

function classify(overrides = {}) {
  return classifyMove({
    before: { cp: 0, mate: null },
    after: { cp: 0, mate: null },
    isWhite: true,
    playedMove: "d2d4",
    bestMove: "e2e4",
    legalCount: 20,
    isBook: false,
    ...overrides,
  });
}

describe("move classifier ordinary bands", () => {
  it("classifies the engine's exact move as Best", () => {
    const result = classify({
      before: { cp: 120, mate: null },
      after: { cp: 90, mate: null },
      playedMove: "e2e4",
      bestMove: "e2e4",
    });
    expect(result.classification).toBe("Best");
    expect(result.playedBest).toBe(true);
    expect(result.accuracy).toBe(100);
  });

  it("maps expected-points loss to Excellent, Good, Inaccuracy, Mistake and Blunder", () => {
    const cases = [
      [11, "Excellent"],
      [30, "Good"],
      [80, "Inaccuracy"],
      [150, "Mistake"],
      [300, "Blunder"],
    ];
    for (const [drop, expected] of cases) {
      const white = classify({
        before: { cp: 0, mate: null },
        after: { cp: -drop, mate: null },
        isWhite: true,
      });
      expect(white.classification, `white drop ${drop}`).toBe(expected);
      expect(white.expectedLoss).toBeGreaterThanOrEqual(0);
      expect(white.classificationBasis).toBe("expectedPoints");

      const black = classify({
        before: { cp: 0, mate: null },
        after: { cp: drop, mate: null },
        isWhite: false,
        playedMove: "d7d5",
        bestMove: "e7e5",
      });
      expect(black.classification, `black drop ${drop}`).toBe(expected);
    }
  });

  it("uses moving-player perspective for Black blunder detection", () => {
    const result = classify({
      before: { cp: -100, mate: null },
      after: { cp: 300, mate: null },
      isWhite: false,
      playedMove: "g8f6",
      bestMove: "b8c6",
    });
    expect(result.classification).toBe("Blunder");
    expect(result.expectedLoss).toBeGreaterThan(20);
    expect(result.cpLoss).toBeGreaterThan(0);
  });

  it("uses centipawn loss only as secondary diagnostic", () => {
    const result = classify({
      before: { cp: 0, mate: null },
      after: { cp: -300, mate: null },
    });
    expect(result.classification).toBe("Blunder");
    expect(result.cpLoss).toBe(300);
    expect(result.cpLossSecondary).toBe(result.cpLoss);
    expect(result.classificationBasis).toBe("expectedPoints");
  });
});

describe("move classifier special cases", () => {
  it("labels forced moves separately and gives full accuracy", () => {
    const result = classify({
      before: { cp: 100, mate: null },
      after: { cp: -200, mate: null },
      legalCount: 1,
      playedMove: "a2a3",
      bestMove: "a2a3",
    });
    expect(result.classification).toBe("Forced");
    expect(result.reason).toBe("forced");
    expect(result.accuracy).toBe(100);
  });

  it("keeps forced mate when the played move preserves it", () => {
    const result = classify({
      before: { mate: 3, cp: MATE_CP },
      after: { mate: 2, cp: MATE_CP },
      playedMove: "e2e4",
      bestMove: "e2e4",
    });
    expect(result.classification).toBe("Best");
  });

  it("classifies missed forced mate separately", () => {
    const result = classify({
      before: { mate: 2, cp: MATE_CP },
      after: { mate: null, cp: 0 },
    });
    expect(result.classification).toBe("Miss");
    expect(result.reason).toBe("missed-mate");
    expect(result.label).toBe("Missed mate");
  });

  it("detects lost winning positions as Missed win", () => {
    const result = classify({
      before: { cp: 1000, mate: null },
      after: { cp: 0, mate: null },
    });
    expect(result.classification).toBe("Miss");
    expect(result.reason).toBe("missed-win");
    expect(result.label).toBe("Missed win");
  });

  it("detects missed drawing opportunities separately", () => {
    const result = classify({
      before: { cp: 0, mate: null },
      after: { cp: -1000, mate: null },
    });
    expect(result.classification).toBe("Miss");
    expect(result.reason).toBe("missed-draw");
    expect(result.label).toBe("Missed draw");
  });

  it("treats allowing a forced mate from an equal position as a blunder", () => {
    const result = classify({
      before: { cp: 0, mate: null },
      after: { cp: -100000, mate: -1 },
    });
    expect(result.classification).toBe("Blunder");
    expect(result.reason).toBe("blunder");
  });

  it("does not call a slight disadvantage collapsing a missed draw", () => {
    const result = classify({
      before: { cp: -100, mate: null },
      after: { cp: -1200, mate: null },
    });
    expect(result.reason).not.toBe("missed-draw");
    expect(result.classification).toBe("Blunder");
  });

  it("does not inflate errors in already-lost positions", () => {
    const result = classify({
      before: { cp: -500, mate: null },
      after: { cp: -1500, mate: null },
    });
    expect(result.alreadyLost).toBe(true);
    expect(result.classification).toBe("Inaccuracy");
    expect(result.reason).toBe("already-lost");
  });

  it("guards against provisional blunders from shallow searches", () => {
    const provisional = classify({
      before: { cp: 0, mate: null },
      after: { cp: -300, mate: null },
      provisional: true,
    });
    expect(provisional.classification).toBe("Mistake");
    expect(provisional.reason).toBe("mistake");

    const verified = classify({
      before: { cp: 0, mate: null },
      after: { cp: -300, mate: null },
      provisional: false,
    });
    expect(verified.classification).toBe("Blunder");
  });

  it("does not define deprecated Brilliant or Great labels", () => {
    expect(MOVE_CLASSES).not.toContain("Brilliant");
    expect(MOVE_CLASSES).not.toContain("Great");
    expect(MOVE_CLASSES).toContain("Best");
    expect(MOVE_CLASSES).toContain("Miss");
  });
});
