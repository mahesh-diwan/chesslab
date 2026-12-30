// Spaced-repetition scheduling and mistake card extraction.
// Pure module: no DOM or storage access.
import { Chess } from "chess.js";

export const INTERVALS_DAYS = [1, 3, 7, 16, 35];
export const DAY_MS = 86400000;
export const NEW_CARDS_PER_DAY = 8;

const MISTAKE_CLASSES = new Set(["Mistake", "Miss", "Blunder"]);
const SRS_FIELDS = [
  "createdAt",
  "dueAt",
  "intervalIndex",
  "streak",
  "lapses",
  "lastResult",
  "lastReviewedAt",
  "attempts",
];

/* Convert a UCI move to SAN for a position. Returns null when illegal. */
function uciToSan(fen, uci) {
  if (!fen || !uci) return null;
  try {
    const chess = new Chess(fen);
    const input = { from: uci.slice(0, 2), to: uci.slice(2, 4) };
    if (uci.length > 4) input.promotion = uci[4];
    const move = chess.move(input);
    return move ? move.san : null;
  } catch {
    return null;
  }
}

function byStringAsc(a, b) {
  const left = String(a ?? "");
  const right = String(b ?? "");
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function byNumberAsc(a, b) {
  return (Number(a) || 0) - (Number(b) || 0);
}

function isActive(card) {
  return Boolean(card?.active);
}

function isReviewCard(card) {
  return (
    (Number(card.attempts) || 0) > 0 ||
    (Number(card.intervalIndex) || 0) > 0 ||
    card.lastReviewedAt != null
  );
}

function isFreshCard(card) {
  return (
    (Number(card.attempts) || 0) === 0 && card.lastReviewedAt == null
  );
}

/*
 * Extract mistake cards from a game record's analysis array.
 * `ply` is the 0-based analysis array index (the same value used in the
 * card id `${gameRecord.id}:${ply}`). UI move numbers are 1-based elsewhere.
 */
export function extractMistakeCards(gameRecord, now = Date.now()) {
  const analysis = Array.isArray(gameRecord?.analysis)
    ? gameRecord.analysis
    : [];
  const cards = [];

  analysis.forEach((entry, ply) => {
    if (!entry || !MISTAKE_CLASSES.has(entry.classification)) return;
    const bestMove = entry.bestMove;
    if (typeof bestMove !== "string" || bestMove === "" || bestMove === "(none)") {
      return;
    }
    if (bestMove.slice(0, 4) === `${entry.from}${entry.to}`) return;

    cards.push({
      id: `${gameRecord.id}:${ply}`,
      gameId: gameRecord.id,
      ply,
      fen: entry.fenBefore,
      bestMove,
      bestSan: uciToSan(entry.fenBefore, bestMove),
      playedSan: entry.san,
      playedFrom: entry.from,
      playedTo: entry.to,
      classification: entry.classification,
      color: entry.color,
      moveNumber: entry.moveNumber,
      opening: gameRecord.opening ?? "",
      active: true,
      createdAt: now,
      dueAt: now,
      intervalIndex: 0,
      streak: 0,
      lapses: 0,
      lastResult: null,
      lastReviewedAt: null,
      attempts: 0,
    });
  });

  return cards;
}

/*
 * Merge freshly extracted cards into existing cards by id.
 * Existing cards keep all SRS history; cards no longer extracted stay in
 * the deck with active: false so their history is never lost.
 */
export function mergeMistakeCards(existingCards, extractedCards) {
  const existing = Array.isArray(existingCards) ? existingCards : [];
  const extracted = Array.isArray(extractedCards) ? extractedCards : [];
  const existingById = new Map(existing.map((card) => [card.id, card]));
  const extractedIds = new Set(extracted.map((card) => card.id));

  const merged = extracted.map((card) => {
    const previous = existingById.get(card.id);
    if (!previous) return card;
    const keptSrs = {};
    for (const field of SRS_FIELDS) {
      if (field in previous) keptSrs[field] = previous[field];
    }
    return { ...card, ...keptSrs, active: true };
  });

  for (const card of existing) {
    if (!extractedIds.has(card.id)) {
      merged.push({ ...card, active: false });
    }
  }

  return merged;
}

/* Schedule one review outcome without mutating the input card. */
export function scheduleReview(card, result, at = Date.now()) {
  if (result !== "solved" && result !== "missed") {
    throw new Error(`Unknown review result: ${result}`);
  }
  const attempts = (Number(card.attempts) || 0) + 1;

  if (result === "solved") {
    const intervalIndex = Math.min(
      Number(card.intervalIndex) || 0,
      INTERVALS_DAYS.length - 1
    );
    return {
      ...card,
      dueAt: at + INTERVALS_DAYS[intervalIndex] * DAY_MS,
      intervalIndex: Math.min(
        (Number(card.intervalIndex) || 0) + 1,
        INTERVALS_DAYS.length - 1
      ),
      streak: (Number(card.streak) || 0) + 1,
      lastResult: "solved",
      lastReviewedAt: at,
      attempts,
    };
  }

  return {
    ...card,
    dueAt: at + DAY_MS,
    intervalIndex: 0,
    streak: 0,
    lapses: (Number(card.lapses) || 0) + 1,
    lastResult: "missed",
    lastReviewedAt: at,
    attempts,
  };
}

/*
 * Build Today's deck: due reviews first, then up to the remaining daily
 * allowance of fresh cards. Practice ahead uses selectAllActive instead.
 */
export function selectTodayDeck(cards, newUsedToday, now = Date.now()) {
  const active = (Array.isArray(cards) ? cards : []).filter(isActive);

  const reviews = active
    .filter((card) => card.dueAt <= now && isReviewCard(card))
    .sort(
      (a, b) => byNumberAsc(a.dueAt, b.dueAt) || byStringAsc(a.id, b.id)
    );

  const used = Math.max(0, Number(newUsedToday) || 0);
  const remainingNew = Math.max(0, NEW_CARDS_PER_DAY - used);

  const fresh = active
    .filter(isFreshCard)
    .sort(
      (a, b) => byNumberAsc(a.createdAt, b.createdAt) || byStringAsc(a.id, b.id)
    )
    .slice(0, remainingNew);

  return { reviews, fresh, remainingNew };
}

/* Practice ahead: every active card, ignoring due dates and the daily cap. */
export function selectAllActive(cards) {
  return (Array.isArray(cards) ? cards : [])
    .filter(isActive)
    .sort(
      (a, b) =>
        byNumberAsc(a.dueAt, b.dueAt) ||
        byNumberAsc(a.createdAt, b.createdAt) ||
        byStringAsc(a.id, b.id)
    );
}

/* Earliest future due date among active previously-seen cards, or null. */
export function nextDue(cards) {
  const now = Date.now();
  let next = null;
  for (const card of Array.isArray(cards) ? cards : []) {
    if (!isActive(card)) continue;
    if (!isReviewCard(card)) continue;
    if (!(card.dueAt > now)) continue;
    if (next === null || card.dueAt < next) next = card.dueAt;
  }
  return next;
}

/* Local calendar day key, YYYY-MM-DD. */
export function localDayKey(now = Date.now()) {
  const date = new Date(now);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}
