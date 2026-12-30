import { describe, it, expect } from "vitest";
import {
  OPENING_BOOK,
  OPENING_LINES,
  detectOpening,
  summariseOpenings,
} from "./openings.js";
import { makeAnalysis, makeGameRecord } from "./test-utils.js";

describe("OPENING_BOOK", () => {
  it("has 18 named lines with the spec labels", () => {
    expect(OPENING_BOOK).toHaveLength(18);
    expect(OPENING_BOOK.map((entry) => entry.name)).toEqual([
      "Italian Game",
      "Ruy Lopez",
      "Sicilian Defence: Najdorf",
      "Sicilian Defence: Open",
      "French Defence",
      "Caro-Kann Defence",
      "Queen's Gambit Declined",
      "Queen's Gambit Accepted",
      "Slav Defence",
      "London System",
      "King's Indian Defence",
      "Nimzo-Indian Defence",
      "English Opening",
      "Réti Opening",
      "King's Indian Attack",
      "Nimzo-Larsen Attack",
      "Bird Opening",
      "Dunst Opening",
    ]);
    expect(OPENING_LINES).toHaveLength(18);
    expect(OPENING_BOOK[0].line.slice(0, 6)).toEqual([
      "e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5",
    ]);
  });
});

describe("detectOpening", () => {
  it("detects a named line once at least 6 plies match", () => {
    const italian = ["e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5"];
    expect(detectOpening(italian)).toBe("Italian Game");
    expect(detectOpening([...italian, "c3", "Nf6"])).toBe("Italian Game");
    expect(detectOpening(italian.slice(0, 5))).toBe("King's Pawn Opening");

    expect(
      detectOpening(["e4", "c5", "Nf3", "d6", "d4", "cxd4"]),
    ).toBe("Sicilian Defence: Najdorf");
    expect(
      detectOpening(["d4", "Nf6", "c4", "g6", "Nc3", "Bg7"]),
    ).toBe("King's Indian Defence");
  });

  it("falls back on White's first move", () => {
    expect(detectOpening(["e4"])).toBe("King's Pawn Opening");
    expect(detectOpening(["d4"])).toBe("Queen's Pawn Opening");
    expect(detectOpening(["c4"])).toBe("English Opening");
    expect(detectOpening(["Nf3"])).toBe("Réti Opening");
    expect(detectOpening(["g3"])).toBe("King's Indian Attack");
    expect(detectOpening(["b3"])).toBe("Nimzo-Larsen Attack");
    expect(detectOpening(["f4"])).toBe("Bird Opening");
    expect(detectOpening(["Nc3"])).toBe("Dunst Opening");
    expect(detectOpening(["a3"])).toBe("Uncommon Opening");
  });

  it("returns Unknown Opening for empty input", () => {
    expect(detectOpening([])).toBe("Unknown Opening");
    expect(detectOpening(null)).toBe("Unknown Opening");
  });
});

describe("summariseOpenings", () => {
  it("groups games by opening, computes side metrics, and finds first miss", () => {
    const italianAnalysis = makeAnalysis(4, {
      classification: (i) => (i === 2 ? "Mistake" : "Good"),
      winRateLoss: (i) => (i === 2 ? 10 : 0),
    });
    const italianGame = makeGameRecord({
      id: "g1",
      opening: "Italian Game",
      analysis: italianAnalysis,
      playedAt: 3000,
      createdAt: 1000,
    });

    const blackOnlyAnalysis = [makeAnalysis(2)[1]];
    const blackOnlyGame = makeGameRecord({
      id: "g2",
      opening: "Italian Game",
      analysis: blackOnlyAnalysis,
      playedAt: 4000,
      createdAt: 1000,
    });

    const ruyAnalysis = makeAnalysis(4, {
      classification: (i) => (i === 1 ? "Blunder" : "Good"),
      winRateLoss: (i) => (i === 1 ? 20 : 0),
    });
    const ruyGame = makeGameRecord({
      id: "g3",
      opening: "Ruy Lopez",
      analysis: ruyAnalysis,
      playedAt: 5000,
      createdAt: 2000,
    });

    const summary = summariseOpenings(
      [italianGame, ruyGame, blackOnlyGame],
      "w",
    );

    expect(summary.map((row) => row.name)).toEqual([
      "Italian Game",
      "Ruy Lopez",
    ]);

    const italian = summary[0];
    expect(italian.count).toBe(2);
    expect(italian.games).toEqual(["g2", "g1"]);
    expect(italian.mistakes).toBe(1);
    expect(italian.latestPlayedAt).toBe(4000);
    expect(italian.firstMiss).toEqual({ gameId: "g1", ply: 2 });
    expect(italian.avgAccuracy).toBeCloseTo(
      (moveAccuracyForTest(0) + moveAccuracyForTest(10)) / 2,
      5,
    );

    const ruy = summary[1];
    expect(ruy.count).toBe(1);
    expect(ruy.mistakes).toBe(0);
    expect(ruy.latestPlayedAt).toBe(5000);
    expect(ruy.firstMiss).toBeNull();
    expect(ruy.avgAccuracy).toBeCloseTo(moveAccuracyForTest(0), 5);
  });

  it("does not count opponent mistakes and handles empty groups", () => {
    const analysis = makeAnalysis(4, {
      classification: (i) => (i === 1 ? "Blunder" : "Good"),
    });
    const game = makeGameRecord({
      id: "g1",
      opening: "French Defence",
      analysis,
      playedAt: 1000,
      createdAt: 1000,
    });
    const summary = summariseOpenings([game], "w");
    expect(summary[0].mistakes).toBe(0);
    expect(summary[0].firstMiss).toBeNull();
    expect(summariseOpenings([], "w")).toEqual([]);
  });
});

function moveAccuracyForTest(loss) {
  if (loss <= 0) return 100;
  return Math.min(100, Math.max(0, 103.1668 * Math.exp(-0.04354 * loss) - 3.1669));
}
