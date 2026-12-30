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

  it("completes the daily circuit after review, three tactics, and an arena game", () => {
    const d = new Date("2026-01-02T10:00:00Z");
    let s = defaultGamificationState(d);
    s = applyGamificationEvent(s, "game_analyzed", d).state;
    expect(s.daily.reviewed).toBe(true);
    expect(s.daily.tactics).toBe(0);

    s = applyGamificationEvent(s, "puzzle_correct", d).state;
    s = applyGamificationEvent(s, "puzzle_correct", d).state;
    s = applyGamificationEvent(s, "mistake_retry_correct", d).state;
    expect(s.daily.tactics).toBe(3);
    expect(s.daily.circuitClaimed).toBe(false);

    const done = applyGamificationEvent(s, "game_completed", d);
    expect(done.state.daily.arena).toBe(true);
    expect(done.state.daily.circuitClaimed).toBe(true);
    expect(done.reward.circuitCompleted).toBe(true);
    expect(done.reward.circuitXp).toBe(40);
    // 15 + 10 + 10 + 20 + 50 quest + 10 arena + 40 circuit
    expect(done.state.xp).toBe(155);
    expect(done.state.stats.circuitsCleared).toBe(1);

    const again = applyGamificationEvent(done.state, "puzzle_correct", d);
    expect(again.state.daily.circuitClaimed).toBe(true);
    expect(again.reward.circuitXp).toBe(0);
  });

  it("resets the daily circuit on a new day", () => {
    const d1 = new Date("2026-01-02T10:00:00Z");
    const d2 = new Date("2026-01-03T10:00:00Z");
    let s = defaultGamificationState(d1);
    s = applyGamificationEvent(s, "game_analyzed", d1).state;
    s = applyGamificationEvent(s, "puzzle_correct", d1).state;
    expect(s.daily.reviewed).toBe(true);
    const next = applyGamificationEvent(s, "game_analyzed", d2).state;
    expect(next.daily.reviewed).toBe(true);
    expect(next.daily.day).toBe("2026-01-03");
    expect(next.daily.tactics).toBe(0);
    expect(next.daily.circuitClaimed).toBe(false);
  });
});
