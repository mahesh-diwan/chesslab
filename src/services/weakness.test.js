import { describe, it, expect } from "vitest";
import { computeWeaknessReport } from "./weakness.js";
import {
  cpToWinRate,
  moveAccuracy,
  computeGameMetrics,
} from "./metrics.js";
import { START_FEN, FAKE_NOW } from "./test-utils.js";

const LOW_MATERIAL_FEN = "8/8/8/3qk3/8/8/8/4K3 w - - 0 1";
const FORK_FEN = "4k3/r7/3q4/8/8/2N5/8/4K3 w - - 0 1";
const FORK_FEN_2 = "4k3/3q4/2r5/8/8/5N2/8/4K3 w - - 0 1";

function entry(color, overrides = {}) {
  return {
    color,
    classification: "Good",
    winRateLoss: 0,
    evalBefore: 0,
    evalAfter: 0,
    fenBefore: START_FEN,
    san: color === "w" ? "e4" : "e5",
    ...overrides,
  };
}

function game(id, analysis, overrides = {}) {
  return {
    id,
    analysis,
    meta: { result: "*", you: "w" },
    playedAt: FAKE_NOW,
    createdAt: FAKE_NOW,
    ...overrides,
  };
}

describe("computeWeaknessReport axes", () => {
  it("computes tactics with the weighted formula for the focus side only", () => {
    const analysis = [];
    for (let i = 0; i < 20; i++) {
      const color = i % 2 === 0 ? "w" : "b";
      let classification = "Good";
      if (color === "w") {
        const whiteIndex = i / 2;
        if (whiteIndex === 0) classification = "Inaccuracy";
        if (whiteIndex === 1) classification = "Mistake";
        if (whiteIndex === 2) classification = "Miss";
      } else {
        classification = "Blunder";
      }
      analysis.push(
        entry(color, {
          classification,
          winRateLoss: classification === "Good" ? 0 : 10,
        }),
      );
    }

    const report = computeWeaknessReport([game("g1", analysis)]);
    expect(report.side).toBe("w");
    expect(report.games).toBe(1);
    // (0.3 + 1 + 1.5) / 10 = 0.28 -> 72
    expect(report.axes.tactics).toBe(72);

    const metrics = computeGameMetrics(analysis).bySide.w;
    expect(report.axes.opening).toBe(
      Math.round(metrics.phases.opening.accuracy),
    );
    expect(report.axes.endgame).toBeNull();
  });

  it("returns null axes and no findings when there is no data", () => {
    const report = computeWeaknessReport([]);
    expect(report).toEqual({
      games: 0,
      side: "w",
      axes: {
        tactics: null,
        opening: null,
        endgame: null,
        advantageConversion: null,
        resourcefulness: null,
      },
      findings: [],
      blunderStat: null,
    });
  });

  it("skips games with no moves by the focus side", () => {
    const blackOnly = game("g1", [entry("b"), entry("b")]);
    const whiteMoves = game("g2", [entry("w")]);
    const report = computeWeaknessReport([blackOnly, whiteMoves]);
    expect(report.games).toBe(1);
    expect(report.axes.tactics).toBe(100);
  });

  it("averages opening and endgame accuracy across games, skipping null phases", () => {
    const openingGame = game("g1", [
      entry("w", { classification: "Good" }),
      entry("b"),
      entry("w", { classification: "Inaccuracy", winRateLoss: 10 }),
      entry("b"),
    ]);
    const late = [];
    for (let i = 0; i < 22; i++) {
      late.push(
        i === 21
          ? entry("w", { fenBefore: LOW_MATERIAL_FEN })
          : entry("b"),
      );
    }
    const endgameGame = game("g2", late);

    const report = computeWeaknessReport([openingGame, endgameGame]);
    expect(report.games).toBe(2);

    const openingMetrics = computeGameMetrics(openingGame.analysis).bySide.w;
    expect(report.axes.opening).toBe(
      Math.round(openingMetrics.phases.opening.accuracy),
    );
    expect(report.axes.endgame).toBe(100);

    const onlyOpening = computeWeaknessReport([openingGame]);
    expect(onlyOpening.axes.endgame).toBeNull();
    const onlyEndgame = computeWeaknessReport([endgameGame]);
    expect(onlyEndgame.axes.opening).toBeNull();
  });

  it("computes advantage conversion for the focus side perspective", () => {
    const games = [
      game("g1", [entry("w", { evalBefore: 300 })], {
        meta: { result: "1-0" },
      }),
      game("g2", [entry("w", { evalBefore: 0, evalAfter: 300 })], {
        meta: { result: "1-0" },
      }),
      game("g3", [entry("w", { evalBefore: 300 })], {
        meta: { result: "0-1" },
      }),
      game("g4", [entry("w", { evalBefore: 300 })], {
        meta: { result: "*" },
      }),
      // Never reached 65, so this win is not in the denominator.
      game("g5", [entry("w", { evalBefore: 0 })], {
        meta: { result: "1-0" },
      }),
    ];
    expect(cpToWinRate(300)).toBeGreaterThanOrEqual(65);
    expect(cpToWinRate(0)).toBeLessThan(65);

    const white = computeWeaknessReport(games);
    expect(white.axes.advantageConversion).toBe(50);

    const blackGames = [
      game("b1", [entry("b", { evalBefore: -300 })], {
        meta: { result: "0-1" },
      }),
      game("b2", [entry("b", { evalBefore: -300 })], {
        meta: { result: "1-0" },
      }),
    ];
    const black = computeWeaknessReport(blackGames, "b");
    expect(black.side).toBe("b");
    expect(black.axes.advantageConversion).toBe(50);
  });

  it("averages resourcefulness only over moves with sub-40 win rate before", () => {
    expect(cpToWinRate(-200)).toBeLessThan(40);
    const analysis = [
      entry("w", { evalBefore: -200, winRateLoss: 10 }),
      entry("w", { evalBefore: -200, winRateLoss: 0 }),
      entry("w", { evalBefore: 0, winRateLoss: 50 }),
      entry("w", { evalBefore: 300, winRateLoss: 0 }),
      entry("w", { evalBefore: -300, evalAfter: -300, winRateLoss: undefined }),
      entry("b", { evalBefore: -200, winRateLoss: 10 }),
    ];
    const report = computeWeaknessReport([game("g1", analysis)]);
    const expected = Math.round(
      (moveAccuracy(10) + moveAccuracy(0) + moveAccuracy(0)) / 3,
    );
    expect(report.axes.resourcefulness).toBe(expected);
  });
});

describe("computeWeaknessReport window", () => {
  it("caps the window at the 30 most recent games", () => {
    const games = [];
    for (let i = 0; i < 31; i++) {
      const analysis =
        i === 0
          ? [
              entry("w", { classification: "Blunder", winRateLoss: 20 }),
              entry("w", { classification: "Blunder", winRateLoss: 20 }),
              entry("w", { classification: "Blunder", winRateLoss: 20 }),
              entry("w", { classification: "Blunder", winRateLoss: 20 }),
            ]
          : [entry("w")];
      games.push(
        game(`g${i}`, analysis, {
          playedAt: FAKE_NOW + i * 1000,
          createdAt: FAKE_NOW + i * 1000,
        }),
      );
    }

    const report = computeWeaknessReport(games);
    expect(report.games).toBe(30);
    expect(report.axes.tactics).toBe(100);
    expect(report.findings).toEqual([]);
  });

  it("slices 30 games before filtering games with no focus-side moves", () => {
    const games = [];
    for (let i = 0; i < 31; i++) {
      let analysis;
      if (i === 30) analysis = [entry("b")];
      else if (i === 0) {
        analysis = [
          entry("w", { classification: "Blunder", winRateLoss: 20 }),
        ];
      } else {
        analysis = [entry("w")];
      }
      games.push(
        game(`g${i}`, analysis, {
          playedAt: FAKE_NOW + i * 1000,
          createdAt: FAKE_NOW + i * 1000,
        }),
      );
    }

    const report = computeWeaknessReport(games);
    expect(report.games).toBe(29);
    expect(report.axes.tactics).toBe(100);
  });
});

describe("computeWeaknessReport findings", () => {
  it("groups bad moves by best-move motif with labels, counts, games and avgLoss", () => {
    const game1 = game("g1", [
      entry("w", {
        classification: "Mistake",
        fenBefore: FORK_FEN,
        bestMove: "c3b5",
        winRateLoss: 10,
      }),
      entry("w", {
        classification: "Blunder",
        fenBefore: START_FEN,
        bestMove: "e2e4",
        winRateLoss: 30,
      }),
      entry("w", {
        classification: "Miss",
        fenBefore: START_FEN,
        san: "Qh5",
        mateInOne: "Qxf7#",
        winRateLoss: 20,
      }),
    ]);
    const game2 = game("g2", [
      entry("w", {
        classification: "Mistake",
        fenBefore: FORK_FEN_2,
        bestMove: "f3e5",
        winRateLoss: 30,
      }),
    ]);

    const report = computeWeaknessReport([game1, game2]);
    expect(report.findings).toHaveLength(3);

    const fork = report.findings.find((f) => f.label === "Allowed a fork");
    expect(fork).toMatchObject({
      label: "Allowed a fork",
      count: 2,
      games: 2,
      avgLoss: 20,
    });
    expect(typeof fork.advice).toBe("string");
    expect(fork.advice.length).toBeGreaterThan(0);

    const missedMate = report.findings.find((f) => f.label === "Missed mate");
    expect(missedMate).toMatchObject({
      label: "Missed mate",
      count: 1,
      games: 1,
      avgLoss: 20,
    });

    const other = report.findings.find((f) => f.label === "Other mistakes");
    expect(other).toMatchObject({
      label: "Other mistakes",
      count: 1,
      games: 1,
      avgLoss: 30,
    });

    // Sorted by count desc, then avgLoss desc.
    expect(report.findings.map((f) => f.label)).toEqual([
      "Allowed a fork",
      "Other mistakes",
      "Missed mate",
    ]);
  });

  it("classifies a only-move best move when onlyMoveGap is 8 or more", () => {
    const entryWithOnlyMove = entry("w", {
      classification: "Mistake",
      fenBefore: START_FEN,
      bestMove: "e2e4",
      onlyMoveGap: 8,
      winRateLoss: 12,
    });
    const report = computeWeaknessReport([
      game("g1", [entryWithOnlyMove]),
    ]);
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]).toMatchObject({
      label: "Only move",
      count: 1,
      games: 1,
      avgLoss: 12,
    });
    expect(report.findings[0].advice.length).toBeGreaterThan(0);

    const lowGap = computeWeaknessReport([
      game("g1", [
        entry("w", {
          classification: "Mistake",
          fenBefore: START_FEN,
          bestMove: "e2e4",
          onlyMoveGap: 7,
          winRateLoss: 12,
        }),
      ]),
    ]);
    expect(lowGap.findings[0].label).toBe("Other mistakes");
  });

  it("adds repeated-position findings across games and keeps top 3 overall", () => {
    const repeatFenA =
      "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    const repeatFenB =
      "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 4 7";

    const game1 = game("g1", [
      entry("w", {
        classification: "Mistake",
        fenBefore: repeatFenA,
        winRateLoss: 10,
      }),
      entry("w", {
        classification: "Blunder",
        fenBefore: repeatFenA,
        winRateLoss: 30,
      }),
      // Fork count 1
      entry("w", {
        classification: "Mistake",
        fenBefore: FORK_FEN,
        bestMove: "c3b5",
        winRateLoss: 10,
      }),
    ]);
    const game2 = game("g2", [
      entry("w", {
        classification: "Mistake",
        fenBefore: repeatFenB,
        winRateLoss: 20,
      }),
      // Fork count 2, using a distinct position so only the repeated start
      // position repeats across games.
      entry("w", {
        classification: "Mistake",
        fenBefore: FORK_FEN_2,
        bestMove: "f3e5",
        winRateLoss: 30,
      }),
      entry("w", {
        classification: "Miss",
        fenBefore: "4k3/8/8/8/8/8/8/4K3 w - - 0 1",
        san: "Qh5",
        mateInOne: "Qxf7#",
        winRateLoss: 20,
      }),
    ]);

    const report = computeWeaknessReport([game1, game2]);
    expect(report.findings).toHaveLength(3);

    const repeated = report.findings.find(
      (f) => f.label === "Repeated position",
    );
    expect(repeated).toEqual({
      label: "Repeated position",
      count: 3,
      games: 2,
      avgLoss: 20,
      advice:
        "You have missed this position before — drill it until it is automatic.",
    });
    expect(
      report.findings.some((f) => f.label === "Missed mate"),
    ).toBe(false);
  });
});

describe("computeWeaknessReport training stat", () => {
  it("includes blunderStat only when drills were attempted", () => {
    expect(computeWeaknessReport([], "w", null).blunderStat).toBeNull();
    expect(
      computeWeaknessReport([], "w", {
        blunderDrills: { attempted: 0, correct: 0 },
      }).blunderStat,
    ).toBeNull();
    expect(
      computeWeaknessReport([], "w", {
        blunderDrills: { attempted: 5, correct: 3 },
      }).blunderStat,
    ).toEqual({ attempted: 5, correct: 3 });
  });
});
