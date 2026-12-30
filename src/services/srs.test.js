import { describe, it, expect } from "vitest";
import {
  INTERVALS_DAYS,
  DAY_MS,
  NEW_CARDS_PER_DAY,
  extractMistakeCards,
  mergeMistakeCards,
  scheduleReview,
  selectTodayDeck,
  selectAllActive,
  nextDue,
  localDayKey,
} from "./srs";
import { FAKE_NOW, makeAnalysis, makeGameRecord, makeMistakeCard } from "./test-utils";

describe("constants", () => {
  it("exposes the documented SRS constants", () => {
    expect(INTERVALS_DAYS).toEqual([1, 3, 7, 16, 35]);
    expect(DAY_MS).toBe(86400000);
    expect(NEW_CARDS_PER_DAY).toBe(8);
  });
});

describe("extractMistakeCards", () => {
  it("keeps only valid Mistake/Miss/Blunder entries with a differing best move", () => {
    const analysis = makeAnalysis(8);
    analysis[0] = { ...analysis[0], classification: "Mistake", bestMove: "d2d4" };
    analysis[1] = { ...analysis[1], classification: "Miss", bestMove: "e7e5" };
    analysis[2] = { ...analysis[2], classification: "Blunder", bestMove: "(none)" };
    analysis[3] = { ...analysis[3], classification: "Blunder", bestMove: "" };
    analysis[4] = { ...analysis[4], classification: "Inaccuracy", bestMove: "c2c4" };
    analysis[5] = { ...analysis[5], classification: "Blunder", bestMove: "e9e9" };
    analysis[6] = { ...analysis[6], classification: "Good", bestMove: "a2a3" };
    analysis[7] = { ...analysis[7], classification: "Miss", bestMove: null };

    const game = makeGameRecord({ id: "game-9", analysis, opening: "Italian Game" });
    const cards = extractMistakeCards(game, 12345);

    expect(cards).toHaveLength(2);
    const [first, second] = cards;

    expect(first).toEqual({
      id: "game-9:0",
      gameId: "game-9",
      ply: 0,
      fen: analysis[0].fenBefore,
      bestMove: "d2d4",
      bestSan: "d4",
      playedSan: analysis[0].san,
      playedFrom: analysis[0].from,
      playedTo: analysis[0].to,
      classification: "Mistake",
      color: analysis[0].color,
      moveNumber: analysis[0].moveNumber,
      opening: "Italian Game",
      active: true,
      createdAt: 12345,
      dueAt: 12345,
      intervalIndex: 0,
      streak: 0,
      lapses: 0,
      lastResult: null,
      lastReviewedAt: null,
      attempts: 0,
    });

    expect(second.id).toBe("game-9:5");
    expect(second.ply).toBe(5);
    expect(second.bestMove).toBe("e9e9");
    expect(second.bestSan).toBeNull();
  });

  it("defaults opening to an empty string and uses array index as ply", () => {
    const analysis = makeAnalysis(3);
    analysis[2] = { ...analysis[2], classification: "Blunder", bestMove: "a2a3" };
    const game = makeGameRecord({ id: "g", analysis, opening: undefined });

    const cards = extractMistakeCards(game, FAKE_NOW);
    expect(cards).toHaveLength(1);
    expect(cards[0].id).toBe("g:2");
    expect(cards[0].ply).toBe(2);
    expect(cards[0].opening).toBe("");
  });

  it("returns an empty array when no move qualifies", () => {
    const game = makeGameRecord({ analysis: makeAnalysis(4) });
    expect(extractMistakeCards(game, FAKE_NOW)).toEqual([]);
  });
});

describe("mergeMistakeCards", () => {
  const existingReviewed = makeMistakeCard({
    id: "game-1:2",
    ply: 2,
    active: true,
    createdAt: 100,
    dueAt: 500,
    intervalIndex: 3,
    streak: 4,
    lapses: 2,
    lastResult: "solved",
    lastReviewedAt: 450,
    attempts: 7,
    bestMove: "old",
    bestSan: "oldSan",
    playedSan: "oldPlayed",
    classification: "Mistake",
  });

  const existingOther = makeMistakeCard({
    id: "game-1:4",
    ply: 4,
    active: true,
    createdAt: 111,
    dueAt: 777,
    intervalIndex: 2,
    streak: 2,
    lapses: 1,
    lastResult: "missed",
    lastReviewedAt: 700,
    attempts: 5,
  });

  const existingInactive = makeMistakeCard({
    id: "game-1:6",
    ply: 6,
    active: false,
    createdAt: 222,
    dueAt: 888,
    intervalIndex: 1,
    streak: 1,
    lapses: 0,
    lastResult: "solved",
    lastReviewedAt: 800,
    attempts: 3,
  });

  it("preserves SRS fields on re-extracted cards and reactivates them", () => {
    const extracted = makeMistakeCard({
      id: "game-1:2",
      ply: 2,
      active: true,
      createdAt: 999,
      dueAt: 999,
      intervalIndex: 0,
      streak: 0,
      lapses: 0,
      lastResult: null,
      lastReviewedAt: null,
      attempts: 0,
      bestMove: "e2e4",
      bestSan: "e4",
      playedSan: "a3",
      playedFrom: "a2",
      playedTo: "a3",
      classification: "Blunder",
      moveNumber: 2,
      opening: "New Opening",
    });
    const reactivated = makeMistakeCard({
      ...existingInactive,
      active: true,
      bestMove: "new-best",
    });

    const merged = mergeMistakeCards(
      [existingReviewed, existingOther, existingInactive],
      [extracted, reactivated]
    );

    const updated = merged.find((card) => card.id === "game-1:2");
    expect(updated).toEqual({
      ...extracted,
      createdAt: 100,
      dueAt: 500,
      intervalIndex: 3,
      streak: 4,
      lapses: 2,
      lastResult: "solved",
      lastReviewedAt: 450,
      attempts: 7,
      active: true,
    });

    const reactivatedCard = merged.find((card) => card.id === "game-1:6");
    expect(reactivatedCard).toMatchObject({
      active: true,
      bestMove: "new-best",
      createdAt: 222,
      dueAt: 888,
      intervalIndex: 1,
      streak: 1,
      lapses: 0,
      lastResult: "solved",
      lastReviewedAt: 800,
      attempts: 3,
    });

    const deactivated = merged.find((card) => card.id === "game-1:4");
    expect(deactivated).toEqual({ ...existingOther, active: false });
    expect(merged).toHaveLength(3);
  });

  it("keeps new cards as-is and does not mutate inputs", () => {
    const existing = makeMistakeCard({ id: "a:0", active: true });
    const fresh = makeMistakeCard({
      id: "b:0",
      active: true,
      createdAt: FAKE_NOW,
      dueAt: FAKE_NOW,
    });
    const existingCopy = { ...existing };
    const freshCopy = { ...fresh };

    const merged = mergeMistakeCards([existing], [fresh]);

    expect(merged.find((card) => card.id === "b:0")).toEqual(fresh);
    expect(merged.find((card) => card.id === "a:0")).toEqual({
      ...existing,
      active: false,
    });
    expect(existing).toEqual(existingCopy);
    expect(fresh).toEqual(freshCopy);
  });
});

describe("scheduleReview", () => {
  it("walks the 1, 3, 7, 16, 35 day ladder then stays at 35", () => {
    let card = makeMistakeCard({ dueAt: FAKE_NOW, intervalIndex: 0 });
    const original = { ...card };
    const expectedDays = [1, 3, 7, 16, 35, 35];

    expectedDays.forEach((days, i) => {
      const before = card;
      card = scheduleReview(card, "solved", FAKE_NOW);
      expect(card).not.toBe(before);
      expect(card.dueAt).toBe(FAKE_NOW + days * DAY_MS);
      expect(card.streak).toBe(i + 1);
      expect(card.attempts).toBe(i + 1);
      expect(card.intervalIndex).toBe(Math.min(i + 1, INTERVALS_DAYS.length - 1));
      expect(card.lastResult).toBe("solved");
      expect(card.lastReviewedAt).toBe(FAKE_NOW);
      expect(card.lapses).toBe(0);
    });

    expect(card.intervalIndex).toBe(4);
    expect(original).toEqual(
      makeMistakeCard({ dueAt: FAKE_NOW, intervalIndex: 0 })
    );
  });

  it("resets a missed card to one day, index 0, streak 0 and increments lapses", () => {
    const card = makeMistakeCard({
      dueAt: FAKE_NOW,
      intervalIndex: 4,
      streak: 5,
      lapses: 2,
      attempts: 8,
      lastResult: "solved",
      lastReviewedAt: FAKE_NOW - DAY_MS,
    });
    const at = FAKE_NOW + 7 * DAY_MS;
    const original = { ...card };

    const missed = scheduleReview(card, "missed", at);

    expect(missed).toEqual({
      ...card,
      dueAt: at + DAY_MS,
      intervalIndex: 0,
      streak: 0,
      lapses: 3,
      lastResult: "missed",
      lastReviewedAt: at,
      attempts: 9,
    });
    expect(card).toEqual(original);
  });

  it("treats a missed fresh card as due tomorrow", () => {
    const card = makeMistakeCard({ dueAt: FAKE_NOW, attempts: 0 });
    const missed = scheduleReview(card, "missed", FAKE_NOW);
    expect(missed.dueAt).toBe(FAKE_NOW + DAY_MS);
    expect(missed.attempts).toBe(1);
    expect(missed.lapses).toBe(1);
  });
});

describe("selectTodayDeck", () => {
  const now = FAKE_NOW;
  const cards = [
    makeMistakeCard({
      id: "g:2",
      active: true,
      attempts: 2,
      lastReviewedAt: now - DAY_MS,
      dueAt: now - 1000,
    }),
    makeMistakeCard({
      id: "g:1",
      active: true,
      attempts: 1,
      lastReviewedAt: now - DAY_MS,
      dueAt: now - 1000,
    }),
    makeMistakeCard({
      id: "g:3",
      active: true,
      attempts: 1,
      lastReviewedAt: now - DAY_MS,
      dueAt: now - 5000,
    }),
    makeMistakeCard({
      id: "g:4",
      active: true,
      attempts: 1,
      lastReviewedAt: now - DAY_MS,
      dueAt: now,
    }),
    makeMistakeCard({
      id: "b:1",
      active: true,
      attempts: 0,
      lastReviewedAt: null,
      intervalIndex: 0,
      createdAt: now - 2000,
      dueAt: now - 2000,
    }),
    makeMistakeCard({
      id: "a:1",
      active: true,
      attempts: 0,
      lastReviewedAt: null,
      intervalIndex: 0,
      createdAt: now - 1000,
      dueAt: now - 1000,
    }),
    makeMistakeCard({
      id: "a:0",
      active: true,
      attempts: 0,
      lastReviewedAt: null,
      intervalIndex: 0,
      createdAt: now - 1000,
      dueAt: now - 1000,
    }),
    makeMistakeCard({
      id: "off:0",
      active: false,
      attempts: 0,
      lastReviewedAt: null,
      createdAt: now - 9000,
      dueAt: now - 9000,
    }),
    makeMistakeCard({
      id: "off:1",
      active: false,
      attempts: 1,
      lastReviewedAt: now - 100,
      dueAt: now - 100,
    }),
    makeMistakeCard({
      id: "later:0",
      active: true,
      attempts: 1,
      lastReviewedAt: now - 10,
      intervalIndex: 1,
      dueAt: now + DAY_MS,
    }),
    makeMistakeCard({
      id: "missed:0",
      active: true,
      attempts: 1,
      lastReviewedAt: now - 10,
      intervalIndex: 0,
      createdAt: now - 50,
      dueAt: now + DAY_MS,
    }),
  ];

  it("returns due reviews before fresh cards and caps fresh by remaining daily allowance", () => {
    const deck = selectTodayDeck(cards, 6, now);

    expect(deck.reviews.map((card) => card.id)).toEqual(["g:3", "g:1", "g:2", "g:4"]);
    expect(deck.fresh.map((card) => card.id)).toEqual(["b:1", "a:0"]);
    expect(deck.remainingNew).toBe(2);
  });

  it("caps fresh at 8 when no new cards were used today", () => {
    const manyFresh = Array.from({ length: 10 }, (_, i) =>
      makeMistakeCard({
        id: `fresh:${String(i).padStart(2, "0")}`,
        active: true,
        attempts: 0,
        lastReviewedAt: null,
        createdAt: now - i,
        dueAt: now - i,
      })
    );
    const deck = selectTodayDeck(manyFresh, 0, now);
    expect(deck.fresh).toHaveLength(8);
    expect(deck.remainingNew).toBe(NEW_CARDS_PER_DAY);
    expect(deck.reviews).toEqual([]);
  });

  it("returns no fresh cards when the daily cap is spent", () => {
    const deck = selectTodayDeck(cards, 8, now);
    expect(deck.fresh).toEqual([]);
    expect(deck.remainingNew).toBe(0);
    expect(deck.reviews).toHaveLength(4);

    const over = selectTodayDeck(cards, 12, now);
    expect(over.fresh).toEqual([]);
    expect(over.remainingNew).toBe(0);
  });

  it("keeps a missed new card out of today's deck because it is due tomorrow", () => {
    const deck = selectTodayDeck(cards, 0, now);
    expect(deck.reviews.map((card) => card.id)).not.toContain("missed:0");
    expect(deck.fresh.map((card) => card.id)).not.toContain("missed:0");
    expect(deck.reviews.map((card) => card.id)).not.toContain("later:0");
  });

  it("excludes inactive cards from every queue", () => {
    const deck = selectTodayDeck(cards, 0, now);
    const ids = [...deck.reviews, ...deck.fresh].map((card) => card.id);
    expect(ids).not.toContain("off:0");
    expect(ids).not.toContain("off:1");
  });
});

describe("selectAllActive", () => {
  it("returns every active card sorted by dueAt then createdAt", () => {
    const cards = [
      makeMistakeCard({ id: "c", active: true, dueAt: 300, createdAt: 100 }),
      makeMistakeCard({ id: "b", active: true, dueAt: 200, createdAt: 500 }),
      makeMistakeCard({ id: "a", active: true, dueAt: 200, createdAt: 400 }),
      makeMistakeCard({ id: "x", active: false, dueAt: 1, createdAt: 1 }),
      makeMistakeCard({ id: "d", active: true, dueAt: 50, createdAt: 999 }),
    ];

    expect(selectAllActive(cards).map((card) => card.id)).toEqual([
      "d",
      "a",
      "b",
      "c",
    ]);
  });
});

describe("nextDue", () => {
  it("returns the earliest future dueAt among active previously-seen cards", () => {
    const now = Date.now();
    const cards = [
      makeMistakeCard({
        id: "fresh",
        active: true,
        attempts: 0,
        lastReviewedAt: null,
        dueAt: now + DAY_MS,
      }),
      makeMistakeCard({
        id: "inactive",
        active: false,
        attempts: 2,
        lastReviewedAt: now - DAY_MS,
        dueAt: now + 2 * DAY_MS,
      }),
      makeMistakeCard({
        id: "overdue",
        active: true,
        attempts: 2,
        lastReviewedAt: now - 2 * DAY_MS,
        dueAt: now - DAY_MS,
      }),
      makeMistakeCard({
        id: "soon",
        active: true,
        attempts: 1,
        lastReviewedAt: now - DAY_MS,
        dueAt: now + 3 * DAY_MS,
      }),
      makeMistakeCard({
        id: "earliest",
        active: true,
        attempts: 0,
        lastReviewedAt: now - DAY_MS,
        dueAt: now + 2 * DAY_MS,
      }),
      makeMistakeCard({
        id: "later",
        active: true,
        attempts: 3,
        lastReviewedAt: now - DAY_MS,
        dueAt: now + 10 * DAY_MS,
      }),
    ];

    expect(nextDue(cards)).toBe(now + 2 * DAY_MS);
  });

  it("returns null when no active seen card is due in the future", () => {
    const now = Date.now();
    const cards = [
      makeMistakeCard({
        id: "fresh",
        active: true,
        attempts: 0,
        lastReviewedAt: null,
        dueAt: now + DAY_MS,
      }),
      makeMistakeCard({
        id: "overdue",
        active: true,
        attempts: 2,
        lastReviewedAt: now - DAY_MS,
        dueAt: now - 1,
      }),
      makeMistakeCard({
        id: "inactive",
        active: false,
        attempts: 2,
        lastReviewedAt: now - DAY_MS,
        dueAt: now + DAY_MS,
      }),
    ];

    expect(nextDue(cards)).toBeNull();
    expect(nextDue([])).toBeNull();
  });
});

describe("localDayKey", () => {
  it("formats the local calendar day as YYYY-MM-DD", () => {
    expect(localDayKey(new Date(2026, 0, 5, 0, 30, 0).getTime())).toBe("2026-01-05");
    expect(localDayKey(new Date(2026, 11, 25, 23, 59, 59).getTime())).toBe(
      "2026-12-25"
    );
  });
});
