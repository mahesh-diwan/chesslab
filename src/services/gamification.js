export const XP_PER_LEVEL = 200;

const QUEST_ID = "fix_3_mistakes";

function dayKey(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function prevDayKey(key) {
  const [y, m, d] = key.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() - 1);
  return dayKey(dt);
}

export function levelForXp(xp) {
  return Math.floor(Math.max(0, Number(xp) || 0) / XP_PER_LEVEL) + 1;
}

export const RANKS = [
  { level: 1, title: "Pawn", icon: "♟", tint: "#cbb8ff" },
  { level: 3, title: "Knight", icon: "♞", tint: "#7dd3ff" },
  { level: 5, title: "Bishop", icon: "♝", tint: "#7dffcb" },
  { level: 7, title: "Rook", icon: "♜", tint: "#8a6bff" },
  { level: 9, title: "Queen", icon: "♛", tint: "#ff7ad9" },
  { level: 15, title: "King", icon: "♚", tint: "#ffd36a" },
];

export function rankForLevel(level) {
  const lv = Math.max(1, Number(level) || 1);
  let rank = RANKS[0];
  for (const r of RANKS) {
    if (lv >= r.level) rank = r;
  }
  return rank;
}

export function nextRank(level) {
  const lv = Math.max(1, Number(level) || 1);
  return RANKS.find((r) => r.level > lv) || null;
}

export function xpIntoLevel(xp) {
  const safe = Math.max(0, Number(xp) || 0);
  return safe % XP_PER_LEVEL;
}

function makeQuest(day) {
  return {
    day,
    id: QUEST_ID,
    label: "Fix 3 mistakes",
    target: 3,
    progress: 0,
    rewardXp: 50,
    claimed: false,
  };
}

export function defaultGamificationState(now = new Date()) {
  const day = dayKey(now);
  return {
    xp: 0,
    level: 1,
    streakDays: 0,
    lastActiveDay: null,
    quest: makeQuest(day),
    stats: {
      puzzlesCorrect: 0,
      puzzlesWrong: 0,
      mistakesFixed: 0,
      gamesAnalyzed: 0,
      gamesCompleted: 0,
    },
  };
}

function normalize(state, now = new Date()) {
  const base = defaultGamificationState(now);
  const s = state && typeof state === "object" ? state : {};
  const day = dayKey(now);
  const quest = s.quest && typeof s.quest === "object" ? s.quest : {};
  const sameDay = quest.day === day && quest.id === QUEST_ID;
  const lastActiveDay = typeof s.lastActiveDay === "string" ? s.lastActiveDay : null;
  const streakAlive =
    lastActiveDay === day ||
    (lastActiveDay !== null && lastActiveDay === prevDayKey(day));
  const safeXp = Math.max(0, Number(s.xp) || 0);
  return {
    ...base,
    ...s,
    xp: safeXp,
    level: levelForXp(safeXp),
    streakDays: streakAlive ? Math.max(0, Number(s.streakDays) || 0) : 0,
    lastActiveDay,
    quest: sameDay
      ? {
          ...makeQuest(day),
          ...quest,
          day,
          id: QUEST_ID,
          label: "Fix 3 mistakes",
          target: 3,
          rewardXp: 50,
          progress: Math.max(0, Math.min(3, Number(quest.progress) || 0)),
          claimed: Boolean(quest.claimed),
        }
      : makeQuest(day),
    stats: { ...base.stats, ...(s.stats && typeof s.stats === "object" ? s.stats : {}) },
  };
}

const EVENT_XP = {
  puzzle_correct: 10,
  puzzle_wrong: 0,
  mistake_retry_correct: 20,
  game_analyzed: 15,
  game_completed: 10,
};

export const XP_GUIDE = [
  { key: "puzzle_correct", label: "Solve a puzzle", xp: EVENT_XP.puzzle_correct },
  { key: "mistake_retry_correct", label: "Retry & find the best move", xp: EVENT_XP.mistake_retry_correct },
  { key: "game_analyzed", label: "Analyze a game", xp: EVENT_XP.game_analyzed },
  { key: "game_completed", label: "Finish a game vs engine", xp: EVENT_XP.game_completed },
];

export const QUEST_REWARD_XP = 50;

export function normalizeGamificationState(state, now = new Date()) {
  return normalize(state, now);
}

const ACTIVE_EVENTS = new Set([
  "puzzle_correct",
  "mistake_retry_correct",
  "game_analyzed",
  "game_completed",
]);

export function applyGamificationEvent(state, event, now = new Date()) {
  const type = typeof event === "string" ? event : event?.type;
  const normalized = normalize(state, now);
  if (!type || !(type in EVENT_XP)) {
    return { state: normalized, reward: { xp: 0, questXp: 0, leveledUp: false, questCompleted: false } };
  }

  const day = dayKey(now);
  let streakDays = normalized.streakDays;
  let lastActiveDay = normalized.lastActiveDay;
  if (ACTIVE_EVENTS.has(type)) {
    if (lastActiveDay === day) {
      // keep
    } else if (lastActiveDay === prevDayKey(day)) {
      streakDays += 1;
      lastActiveDay = day;
    } else {
      streakDays = 1;
      lastActiveDay = day;
    }
  }

  let xp = normalized.xp + (EVENT_XP[type] || 0);
  const stats = { ...normalized.stats };
  if (type === "puzzle_correct") stats.puzzlesCorrect += 1;
  if (type === "puzzle_wrong") stats.puzzlesWrong += 1;
  if (type === "mistake_retry_correct") stats.mistakesFixed += 1;
  if (type === "game_analyzed") stats.gamesAnalyzed += 1;
  if (type === "game_completed") stats.gamesCompleted += 1;

  const quest = { ...normalized.quest };
  const fixesMistake = type === "puzzle_correct" || type === "mistake_retry_correct";
  let questXp = 0;
  let questCompleted = false;
  if (fixesMistake && !quest.claimed) {
    quest.progress = Math.min(quest.target, quest.progress + 1);
    if (quest.progress >= quest.target) {
      quest.claimed = true;
      questCompleted = true;
      questXp = quest.rewardXp;
      xp += questXp;
    }
  }

  const beforeLevel = levelForXp(normalized.xp);
  const level = levelForXp(xp);

  return {
    state: {
      xp,
      level,
      streakDays,
      lastActiveDay,
      quest,
      stats,
    },
    reward: {
      xp: EVENT_XP[type] || 0,
      questXp,
      totalXp: (EVENT_XP[type] || 0) + questXp,
      leveledUp: level > beforeLevel,
      questCompleted,
      type,
    },
  };
}
