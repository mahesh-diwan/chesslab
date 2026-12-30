import { describe, it, expect } from "vitest";
import {
  BLUNDER_CLASSES,
  SAFE_CLASSES,
  buildBlunderDrills,
  evaluateBlunderAnswer,
  getPunishTarget,
} from "./blunderDrills.js";
import { START_FEN, makeAnalysis } from "./test-utils.js";
import { Chess } from "chess.js";

const AFTER_E4_FEN =
  "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
const AFTER_A3_FEN =
  "rnbqkbnr/pppppppp/8/8/8/P7/1PPPPPPP/RNBQKBNR b KQkq - 0 1";

function entry(overrides = {}) {
  return {
    san: "e4",
    color: "w",
    from: "e2",
    to: "e4",
    fenBefore: START_FEN,
    fenAfter: AFTER_E4_FEN,
    bestMove: "e2e4",
    classification: "Good",
    ...overrides,
  };
}

function game(id, analysis) {
  return { id, analysis };
}

function gameWithAnalyses(id, classifications) {
  return game(
    id,
    classifications.map((classification, i) =>
      entry({ classification, san: `m${i}`, bestMove: null }),
    ),
  );
}

describe("classification constants", () => {
  it("exports exact blunder and safe class lists", () => {
    expect(BLUNDER_CLASSES).toEqual(["Mistake", "Miss", "Blunder"]);
    expect(SAFE_CLASSES).toEqual([
      "Best",
      "Excellent",
      "Good",
      "Great",
      "Brilliant",
      "Book",
    ]);
  });
});

describe("buildBlunderDrills", () => {
  it("filters out Inaccuracy, Forced, and unknown classes", () => {
    const g = gameWithAnalyses("g1", [
      "Good",
      "Inaccuracy",
      "Forced",
      "Blunder",
      "Mistake",
      "Best",
      "Weird",
    ]);
    const items = buildBlunderDrills([g], { limit: 50 });
    expect(items).toHaveLength(4);
    expect(items.every((item) => !["Inaccuracy", "Forced"].includes(item.classification))).toBe(true);
    expect(items.map((item) => item.ply).sort()).toEqual([0, 3, 4, 5]);
  });

  it("classifies safe and blunder moves", () => {
    const g = gameWithAnalyses("g1", [
      "Best",
      "Excellent",
      "Good",
      "Great",
      "Brilliant",
      "Book",
      "Mistake",
      "Miss",
      "Blunder",
    ]);
    const items = buildBlunderDrills([g], { limit: 50 });
    const byPly = new Map(items.map((item) => [item.ply, item]));
    for (let ply = 0; ply < 6; ply++) {
      expect(byPly.get(ply).kind).toBe("safe");
    }
    for (let ply = 6; ply < 9; ply++) {
      expect(byPly.get(ply).kind).toBe("blunder");
    }
  });

  it("builds the DrillItem shape and computes bestSan", () => {
    const played = entry({
      san: "a3",
      from: "a2",
      to: "a3",
      fenAfter: AFTER_A3_FEN,
      bestMove: "e2e4",
      classification: "Mistake",
    });
    const g = game("g1", [played]);
    const [item] = buildBlunderDrills([g], { limit: 10 });
    expect(item).toMatchObject({
      id: "g1:0",
      kind: "blunder",
      gameId: "g1",
      ply: 0,
      fen: START_FEN,
      playedSan: "a3",
      playedFrom: "a2",
      playedTo: "a3",
      color: "w",
      classification: "Mistake",
      fenAfter: AFTER_A3_FEN,
      bestMove: "e2e4",
      bestSan: "e4",
      nextEntry: null,
    });
  });

  it("sets nextEntry only when the next entry follows the same position", () => {
    const analysis = makeAnalysis(3);
    const items = buildBlunderDrills([game("g1", analysis)], { limit: 10 });
    const byPly = new Map(items.map((item) => [item.ply, item]));
    expect(byPly.get(0).nextEntry).toBe(analysis[1]);
    expect(byPly.get(1).nextEntry).toBe(analysis[2]);
    expect(byPly.get(2).nextEntry).toBeNull();

    const mismatched = game("g2", [
      entry({ classification: "Good", fenAfter: AFTER_E4_FEN }),
      entry({
        classification: "Good",
        fenBefore: AFTER_A3_FEN,
        fenAfter: "8/8/8/8/8/8/8/K6k w - - 0 1",
      }),
    ]);
    const [first] = buildBlunderDrills([mismatched], { limit: 10 }).sort(
      (a, b) => a.ply - b.ply,
    );
    expect(first.nextEntry).toBeNull();
  });

  it("dedupes by gameId:ply and respects limit", () => {
    const g = gameWithAnalyses("g1", ["Good", "Blunder", "Best", "Mistake"]);
    const items = buildBlunderDrills([g, g], { limit: 50 });
    expect(items).toHaveLength(4);
    expect(new Set(items.map((item) => item.id)).size).toBe(4);
    expect(items.map((item) => item.id).sort()).toEqual([
      "g1:0",
      "g1:1",
      "g1:2",
      "g1:3",
    ]);

    expect(buildBlunderDrills([g], { limit: 2 })).toHaveLength(2);
    expect(buildBlunderDrills([g], { limit: 0 })).toEqual([]);
    expect(buildBlunderDrills([])).toEqual([]);
    expect(buildBlunderDrills(null)).toEqual([]);
  });

  it("shuffles deterministically with the same seed and mixes kinds", () => {
    const analyses = [
      ...Array.from({ length: 10 }, (_, i) =>
        entry({ classification: "Good", san: `g${i}`, bestMove: null }),
      ),
      ...Array.from({ length: 10 }, (_, i) =>
        entry({ classification: "Blunder", san: `b${i}`, bestMove: null }),
      ),
    ];
    const games = [game("g1", analyses)];
    const a = buildBlunderDrills(games, { limit: 20, seed: "chesslab" });
    const b = buildBlunderDrills(games, { limit: 20, seed: "chesslab" });
    expect(a.map((item) => item.id)).toEqual(b.map((item) => item.id));
    expect(a).toHaveLength(20);
    expect(new Set(a.map((item) => item.kind))).toEqual(
      new Set(["safe", "blunder"]),
    );

    const c = buildBlunderDrills(games, { limit: 20, seed: "other-seed" });
    expect(c.map((item) => item.id)).not.toEqual(a.map((item) => item.id));
    expect(c).toHaveLength(20);
  });

  it("returns all items when the deck is one kind", () => {
    const games = [
      game("g1", [
        ...Array.from({ length: 5 }, () =>
          entry({ classification: "Good", bestMove: null }),
        ),
      ]),
    ];
    const items = buildBlunderDrills(games, { limit: 20, seed: "chesslab" });
    expect(items).toHaveLength(5);
    expect(items.every((item) => item.kind === "safe")).toBe(true);
  });
});

describe("evaluateBlunderAnswer", () => {
  it("accepts a safe call on a safe move", () => {
    const result = evaluateBlunderAnswer(
      { kind: "safe", classification: "Good", bestSan: "e4" },
      "safe",
    );
    expect(result).toEqual({
      correct: true,
      text: "Correct. Good — this move held up.",
    });
  });

  it("accepts a blunder call on a blunder move", () => {
    const withSan = evaluateBlunderAnswer(
      { kind: "blunder", classification: "Blunder", bestSan: "Qxf7#" },
      "blunder",
    );
    expect(withSan).toEqual({
      correct: true,
      text: "Blunder. Qxf7# was the move.",
    });
    const withoutSan = evaluateBlunderAnswer(
      { kind: "blunder", classification: "Mistake", bestSan: null },
      "blunder",
    );
    expect(withoutSan).toEqual({
      correct: true,
      text: "Blunder. Another move was the move.",
    });
  });

  it("corrects calling a safe move a blunder", () => {
    const result = evaluateBlunderAnswer(
      { kind: "safe", classification: "Excellent", bestSan: null },
      "blunder",
    );
    expect(result).toEqual({
      correct: false,
      text: "It was safe — Excellent. Calling a good move a blunder counts as a mistake too.",
    });
  });

  it("corrects calling a blunder safe", () => {
    const withSan = evaluateBlunderAnswer(
      { kind: "blunder", classification: "Mistake", bestSan: "Nf3" },
      "safe",
    );
    expect(withSan).toEqual({
      correct: false,
      text: "It was a Mistake. Nf3 was the move.",
    });
    const withoutSan = evaluateBlunderAnswer(
      { kind: "blunder", classification: "Miss", bestSan: null },
      "safe",
    );
    expect(withoutSan).toEqual({
      correct: false,
      text: "It was a Miss. There was a better move.",
    });
  });

  it("treats an invalid answer as incorrect", () => {
    expect(
      evaluateBlunderAnswer(
        { kind: "blunder", classification: "Blunder", bestSan: "e4" },
        "maybe",
      ).correct,
    ).toBe(false);
  });
});

describe("getPunishTarget", () => {
  const item = {
    kind: "blunder",
    fenAfter: AFTER_E4_FEN,
  };

  it("returns the next entry's best move and computed SAN", () => {
    const nextEntry = {
      fenBefore: AFTER_E4_FEN,
      bestMove: "e7e5",
      bestSan: "not-trusted",
    };
    expect(getPunishTarget(item, nextEntry)).toEqual({
      bestMove: "e7e5",
      bestSan: "e5",
    });
    expect(
      getPunishTarget(item, {
        fenBefore: AFTER_E4_FEN,
        bestMove: "b8c6",
      }),
    ).toEqual({ bestMove: "b8c6", bestSan: "Nc6" });
  });

  it("returns null for safe items, missing next entries, or bad best moves", () => {
    const validNext = { fenBefore: AFTER_E4_FEN, bestMove: "e7e5" };
    expect(
      getPunishTarget({ kind: "safe", fenAfter: AFTER_E4_FEN }, validNext),
    ).toBeNull();
    expect(getPunishTarget(item, null)).toBeNull();
    expect(getPunishTarget(item, undefined)).toBeNull();
    expect(
      getPunishTarget(item, { fenBefore: AFTER_E4_FEN, bestMove: "(none)" }),
    ).toBeNull();
    expect(
      getPunishTarget(item, { fenBefore: AFTER_E4_FEN, bestMove: "" }),
    ).toBeNull();
    expect(getPunishTarget(item, { fenBefore: AFTER_E4_FEN })).toBeNull();
    expect(
      getPunishTarget(item, { fenBefore: AFTER_E4_FEN, bestMove: "e7e9" }),
    ).toBeNull();
    expect(
      getPunishTarget(item, { fenBefore: AFTER_E4_FEN, bestMove: "e7e5e" }),
    ).toBeNull();
  });

  it("returns null when the next entry does not follow fenAfter", () => {
    expect(
      getPunishTarget(item, {
        fenBefore: START_FEN,
        bestMove: "e7e5",
      }),
    ).toBeNull();
    expect(
      getPunishTarget(
        { kind: "blunder", fenAfter: "not a fen" },
        { fenBefore: "not a fen", bestMove: "e7e5" },
      ),
    ).toBeNull();
  });

  it("works from the built item and its nextEntry", () => {
    const analysis = makeAnalysis(3);
    analysis[0].classification = "Blunder";
    const [first] = buildBlunderDrills([game("g1", analysis)], { limit: 5 })
      .filter((drill) => drill.ply === 0);
    expect(first.nextEntry).toBe(analysis[1]);
    const target = getPunishTarget(first, first.nextEntry);
    const chess = new Chess(AFTER_E4_FEN);
    const played = chess.move(analysis[1].san);
    expect(target).toEqual({
      bestMove: analysis[1].bestMove,
      bestSan: played.san,
    });
  });
});
