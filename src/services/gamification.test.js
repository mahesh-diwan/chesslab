import { describe, it, expect } from "vitest";
import {
  applyGamificationEvent,
  defaultGamificationState,
  levelForXp,
  normalizeGamificationState,
  rankForLevel,
} from "./gamification.js";

describe("gamification", () => {
  it("levels up by xp", () => {
    expect(levelForXp(0)).toBe(1);
    expect(levelForXp(199)).toBe(1);
    expect(levelForXp(200)).toBe(2);
  });

  it("maps level to chess rank", () => {
    expect(rankForLevel(1).title).toBe("Pawn");
    expect(rankForLevel(5).title).toBe("Bishop");
    expect(rankForLevel(15).title).toBe("King");
  });

  it("awards xp for puzzle correct and tracks quest", () => {
    const d = new Date("2026-01-02T10:00:00Z");
    let s = defaultGamificationState(d);
    let r = applyGamificationEvent(s, "puzzle_correct", d);
    s = r.state;
    expect(s.xp).toBe(10);
    expect(s.quest.progress).toBe(1);
    expect(s.streakDays).toBe(1);

    r = applyGamificationEvent(s, "puzzle_correct", d);
    s = r.state;
    r = applyGamificationEvent(s, "mistake_retry_correct", d);
    s = r.state;
    expect(s.quest.progress).toBe(3);
    expect(s.quest.claimed).toBe(true);
    expect(s.xp).toBe(10 + 10 + 20 + 50);
  });

  it("resets quest on new day but keeps xp", () => {
    const d1 = new Date("2026-01-02T10:00:00Z");
    const d2 = new Date("2026-01-03T10:00:00Z");
    let s = defaultGamificationState(d1);
    s = applyGamificationEvent(s, "puzzle_correct", d1).state;
    const next = applyGamificationEvent(s, "puzzle_correct", d2).state;
    expect(next.xp).toBe(20);
    expect(next.quest.day).toBe("2026-01-03");
    expect(next.quest.progress).toBe(1);
    expect(next.streakDays).toBe(2);
  });

  it("does not give xp for wrong answer", () => {
    const d = new Date("2026-01-02T10:00:00Z");
    const r = applyGamificationEvent(defaultGamificationState(d), "puzzle_wrong", d);
    expect(r.state.xp).toBe(0);
    expect(r.state.stats.puzzlesWrong).toBe(1);
  });

  it("normalizes loaded state, resets expired quest and broken streak", () => {
    const d = new Date("2026-01-10T10:00:00Z");
    const saved = {
      xp: 450,
      level: 1,
      streakDays: 6,
      lastActiveDay: "2026-01-05",
      quest: { day: "2026-01-05", id: "fix_3_mistakes", progress: 2, claimed: false },
      stats: { puzzlesCorrect: 4 },
    };
    const n = normalizeGamificationState(saved, d);
    expect(n.level).toBe(3);
    expect(n.streakDays).toBe(0);
    expect(n.quest.day).toBe("2026-01-10");
    expect(n.quest.progress).toBe(0);
    expect(n.stats.puzzlesCorrect).toBe(4);
  });

  it("keeps streak alive when last active was yesterday", () => {
    const d = new Date("2026-01-10T10:00:00Z");
    const saved = { xp: 20, streakDays: 4, lastActiveDay: "2026-01-09" };
    const n = normalizeGamificationState(saved, d);
    expect(n.streakDays).toBe(4);
  });
});
