import "fake-indexeddb/auto";
import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  STORES,
  DEFAULT_REVIEW_SETTINGS,
  isStorageAvailable,
  loadArchive,
  getArchivedGame,
  saveArchivedGame,
  deleteArchivedGame,
  clearArchive,
  loadAllMistakes,
  upsertMistakes,
  recordMistakeReview,
  deleteMistake,
  loadSettings,
  saveSettings,
  loadTrainingStat,
  saveTrainingStat,
  recordBlunderDrill,
} from "./storage";
import { DAY_MS, scheduleReview } from "./srs";
import { FAKE_NOW, makeGameRecord, makeMistakeCard } from "./test-utils";

beforeEach(async () => {
  await clearArchive();
  const mistakes = await loadAllMistakes();
  for (const card of mistakes) await deleteMistake(card.id);
  await saveSettings("review", DEFAULT_REVIEW_SETTINGS);
  await saveSettings("dashboard", { side: "w" });
  await saveTrainingStat("blunderDrills", { attempted: 0, correct: 0 });
});

describe("storage setup", () => {
  it("exposes the four store names", () => {
    expect(STORES).toEqual(["games", "mistakes", "settings", "training"]);
  });

  it("reports real IndexedDB availability under fake-indexeddb", () => {
    expect(isStorageAvailable()).toBe(true);
  });
});

describe("archive", () => {
  it("saves games and loads them by playedAt desc then createdAt desc", async () => {
    const older = makeGameRecord({ id: "old", playedAt: 1000, createdAt: 5000 });
    const newer = makeGameRecord({ id: "new", playedAt: 3000, createdAt: 1000 });
    const tieOld = makeGameRecord({ id: "tie-old", playedAt: 2000, createdAt: 100 });
    const tieNew = makeGameRecord({ id: "tie-new", playedAt: 2000, createdAt: 900 });
    const fallback = makeGameRecord({
      id: "fallback",
      playedAt: null,
      createdAt: 2500,
    });

    for (const record of [older, newer, tieOld, tieNew, fallback]) {
      const saved = await saveArchivedGame(record);
      expect(saved).toEqual(record);
    }

    const archive = await loadArchive();
    expect(archive.map((record) => record.id)).toEqual([
      "new",
      "fallback",
      "tie-new",
      "tie-old",
      "old",
    ]);
  });

  it("gets a game by id and returns null when missing", async () => {
    const record = makeGameRecord({ id: "game-a", opening: "Ruy Lopez" });
    await saveArchivedGame(record);

    expect(await getArchivedGame("game-a")).toEqual(record);
    expect(await getArchivedGame("missing")).toBeNull();
  });

  it("upserts an existing id instead of duplicating it", async () => {
    const first = makeGameRecord({ id: "same", opening: "Italian Game", updatedAt: 1 });
    const second = {
      ...first,
      opening: "Sicilian Defence: Najdorf",
      updatedAt: 2,
      meta: { ...first.meta, white: "Updated White" },
    };

    await saveArchivedGame(first);
    await saveArchivedGame(second);

    const archive = await loadArchive();
    expect(archive).toHaveLength(1);
    expect(archive[0]).toEqual(second);
  });

  it("deletes one game and clears the whole archive", async () => {
    await saveArchivedGame(makeGameRecord({ id: "a" }));
    await saveArchivedGame(makeGameRecord({ id: "b" }));

    await deleteArchivedGame("a");
    expect(await getArchivedGame("a")).toBeNull();
    expect((await loadArchive()).map((record) => record.id)).toEqual(["b"]);

    await clearArchive();
    expect(await loadArchive()).toEqual([]);
  });
});

describe("mistakes", () => {
  it("upserts and loads cards", async () => {
    const cards = [
      makeMistakeCard({ id: "g1:2", ply: 2, createdAt: 10 }),
      makeMistakeCard({ id: "g1:0", ply: 0, createdAt: 20 }),
    ];

    const saved = await upsertMistakes(cards);
    expect(saved).toEqual(cards);

    const loaded = await loadAllMistakes();
    expect(loaded).toEqual([cards[1], cards[0]]);
  });

  it("replaces the stored card by id (dumb upsert)", async () => {
    const first = makeMistakeCard({
      id: "g1:2",
      bestMove: "e2e4",
      intervalIndex: 0,
      dueAt: FAKE_NOW,
    });
    const replacement = makeMistakeCard({
      id: "g1:2",
      bestMove: "d2d4",
      intervalIndex: 3,
      dueAt: FAKE_NOW + 7 * DAY_MS,
    });

    await upsertMistakes([first]);
    await upsertMistakes([replacement]);

    const loaded = await loadAllMistakes();
    expect(loaded).toHaveLength(1);
    expect(loaded[0]).toEqual(replacement);
  });

  it("records a solved review with the SRS schedule and persists it", async () => {
    const card = makeMistakeCard({
      id: "g2:0",
      dueAt: FAKE_NOW,
      intervalIndex: 0,
      streak: 0,
      lapses: 0,
      attempts: 0,
    });
    await upsertMistakes([card]);

    const at = FAKE_NOW + 123;
    const reviewed = await recordMistakeReview("g2:0", "solved", at);

    expect(reviewed).toEqual(scheduleReview(card, "solved", at));
    expect(reviewed.dueAt).toBe(at + DAY_MS);
    expect(reviewed.intervalIndex).toBe(1);
    expect(reviewed.streak).toBe(1);
    expect(reviewed.attempts).toBe(1);
    expect(reviewed.lastResult).toBe("solved");
    expect(reviewed.lastReviewedAt).toBe(at);

    const loaded = await loadAllMistakes();
    expect(loaded).toEqual([reviewed]);
  });

  it("records a missed review and returns null for an unknown card", async () => {
    const card = makeMistakeCard({
      id: "g3:0",
      intervalIndex: 2,
      streak: 2,
      lapses: 0,
      attempts: 2,
      dueAt: FAKE_NOW,
    });
    await upsertMistakes([card]);

    const at = FAKE_NOW + 5 * DAY_MS;
    const missed = await recordMistakeReview("g3:0", "missed", at);

    expect(missed).toEqual({
      ...card,
      dueAt: at + DAY_MS,
      intervalIndex: 0,
      streak: 0,
      lapses: 1,
      lastResult: "missed",
      lastReviewedAt: at,
      attempts: 3,
    });
    expect((await loadAllMistakes())[0]).toEqual(missed);
    expect(await recordMistakeReview("nope:0", "solved", at)).toBeNull();
  });

  it("deletes a card", async () => {
    await upsertMistakes([
      makeMistakeCard({ id: "del:1" }),
      makeMistakeCard({ id: "keep:1" }),
    ]);

    await deleteMistake("del:1");

    expect((await loadAllMistakes()).map((card) => card.id)).toEqual(["keep:1"]);
  });
});

describe("settings", () => {
  it("loads review defaults and dashboard default", async () => {
    expect(DEFAULT_REVIEW_SETTINGS).toEqual({
      showBestArrow: true,
      showClassOnBoard: true,
      keySide: "both",
      autoplayDelayMs: 850,
      flipDefault: false,
      showMotifNotes: true,
    });
    expect(await loadSettings("review")).toEqual(DEFAULT_REVIEW_SETTINGS);
    expect(await loadSettings("dashboard")).toEqual({ side: "w" });
  });

  it("merges patches over defaults and retains unspecified fields", async () => {
    const first = await saveSettings("review", { flipDefault: true, keySide: "w" });
    expect(first).toEqual({
      ...DEFAULT_REVIEW_SETTINGS,
      flipDefault: true,
      keySide: "w",
    });
    expect(await loadSettings("review")).toEqual(first);

    const second = await saveSettings("review", { autoplayDelayMs: 400 });
    expect(second).toEqual({
      ...DEFAULT_REVIEW_SETTINGS,
      flipDefault: true,
      keySide: "w",
      autoplayDelayMs: 400,
    });
    expect(await loadSettings("review")).toEqual(second);
    expect(second).not.toHaveProperty("key");
    expect(DEFAULT_REVIEW_SETTINGS.flipDefault).toBe(false);
  });

  it("saves dashboard side independently", async () => {
    const saved = await saveSettings("dashboard", { side: "b" });
    expect(saved).toEqual({ side: "b" });
    expect(await loadSettings("dashboard")).toEqual({ side: "b" });
    expect(await loadSettings("review")).toEqual(DEFAULT_REVIEW_SETTINGS);
  });
});

describe("training stats", () => {
  it("returns null for a missing stat and patches existing data", async () => {
    expect(await loadTrainingStat("missing-key-xyz")).toBeNull();

    const first = await saveTrainingStat("newCards:2026-01-15", { count: 3 });
    expect(first).toEqual({ count: 3 });

    const second = await saveTrainingStat("newCards:2026-01-15", {
      ids: ["g:0"],
    });
    expect(second).toEqual({ count: 3, ids: ["g:0"] });
    expect(await loadTrainingStat("newCards:2026-01-15")).toEqual(second);
  });

  it("tracks blunder drill attempts and correct answers", async () => {
    const first = await recordBlunderDrill(true);
    expect(first).toEqual({ attempted: 1, correct: 1 });

    const second = await recordBlunderDrill(false);
    expect(second).toEqual({ attempted: 2, correct: 1 });

    expect(await loadTrainingStat("blunderDrills")).toEqual({
      attempted: 2,
      correct: 1,
    });
  });
});

describe("error handling and memory fallback", () => {
  it("rejects with a friendly Error when an IndexedDB operation fails", async () => {
    const putSpy = vi
      .spyOn(IDBObjectStore.prototype, "put")
      .mockImplementation(() => {
        throw new Error("QuotaExceededError");
      });
    try {
      await expect(
        saveArchivedGame(makeGameRecord({ id: "fail-game" }))
      ).rejects.toThrow(/local storage/i);
    } finally {
      putSpy.mockRestore();
    }
  });

  it("uses in-memory Maps when indexedDB is undefined", async () => {
    vi.resetModules();
    vi.stubGlobal("indexedDB", undefined);
    try {
      const mem = await import("./storage");
      expect(mem.isStorageAvailable()).toBe(false);

      const record = makeGameRecord({ id: "mem-1", playedAt: 5 });
      await mem.saveArchivedGame(record);
      expect(await mem.loadArchive()).toEqual([record]);
      expect(await mem.getArchivedGame("mem-1")).toEqual(record);
      await mem.deleteArchivedGame("mem-1");
      expect(await mem.getArchivedGame("mem-1")).toBeNull();

      const card = makeMistakeCard({ id: "mem:0", dueAt: FAKE_NOW });
      await mem.upsertMistakes([card]);
      const reviewed = await mem.recordMistakeReview("mem:0", "solved", FAKE_NOW);
      expect(reviewed.dueAt).toBe(FAKE_NOW + DAY_MS);
      expect(await mem.loadAllMistakes()).toEqual([reviewed]);
      await mem.deleteMistake("mem:0");
      expect(await mem.loadAllMistakes()).toEqual([]);

      expect(await mem.loadSettings("review")).toEqual(DEFAULT_REVIEW_SETTINGS);
      const settings = await mem.saveSettings("review", { flipDefault: true });
      expect(settings.flipDefault).toBe(true);
      expect(await mem.loadSettings("review")).toEqual(settings);

      const drill = await mem.recordBlunderDrill(true);
      expect(drill).toEqual({ attempted: 1, correct: 1 });
      expect(await mem.loadTrainingStat("blunderDrills")).toEqual(drill);
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it("falls back to memory when opening IndexedDB fails", async () => {
    vi.resetModules();
    vi.stubGlobal("indexedDB", {
      open() {
        throw new Error("blocked");
      },
    });
    try {
      const mem = await import("./storage");
      const record = makeGameRecord({ id: "blocked-1" });
      await mem.saveArchivedGame(record);
      expect(mem.isStorageAvailable()).toBe(false);
      expect(await mem.loadArchive()).toEqual([record]);
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });
});
