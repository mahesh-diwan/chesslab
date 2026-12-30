// Spot-the-Blunder drill queue, answer evaluation, and punish targets.
import { Chess } from "chess.js";
import { hashString } from "./archive.js";

export const BLUNDER_CLASSES = ["Mistake", "Miss", "Blunder"];
export const SAFE_CLASSES = [
  "Best",
  "Excellent",
  "Good",
  "Great",
  "Brilliant",
  "Book",
];

const BLUNDER_SET = new Set(BLUNDER_CLASSES);
const SAFE_SET = new Set(SAFE_CLASSES);

function mulberry32(seed) {
  let state = seed >>> 0;
  return function next() {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seededRandom(seed) {
  const hash = hashString(String(seed ?? "chesslab"));
  return mulberry32(Number.parseInt(hash, 16) >>> 0);
}

function shuffle(items, random) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

const UCI_PATTERN = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/i;

function applyUci(fen, uci) {
  if (typeof fen !== "string" || typeof uci !== "string") return null;
  const match = uci.trim().match(UCI_PATTERN);
  if (!match) return null;
  try {
    const chess = new Chess(fen);
    const move = chess.move({
      from: match[1].toLowerCase(),
      to: match[2].toLowerCase(),
      promotion: match[3] ? match[3].toLowerCase() : undefined,
    });
    return move?.san ?? null;
  } catch {
    return null;
  }
}

function sanForUci(fen, uci) {
  return applyUci(fen, uci);
}

export function buildBlunderDrills(
  games,
  { limit = 20, seed = "chesslab" } = {},
) {
  const list = Array.isArray(games) ? games : [];
  const seen = new Set();
  const items = [];

  for (const game of list) {
    if (!game) continue;
    const gameId = game.id;
    if (gameId == null) continue;
    const analysis = Array.isArray(game.analysis) ? game.analysis : [];

    analysis.forEach((entry, ply) => {
      if (!entry) return;
      const classification = entry.classification;
      let kind;
      if (BLUNDER_SET.has(classification)) kind = "blunder";
      else if (SAFE_SET.has(classification)) kind = "safe";
      else return;

      const id = `${gameId}:${ply}`;
      if (seen.has(id)) return;
      seen.add(id);

      const fen = entry.fenBefore ?? null;
      const fenAfter = entry.fenAfter ?? null;
      const bestMove = entry.bestMove ?? null;
      const bestSan =
        entry.bestSan ??
        (bestMove && fen ? sanForUci(fen, bestMove) : null) ??
        null;

      const following = analysis[ply + 1] ?? null;
      const nextEntry =
        following &&
        typeof entry.fenAfter === "string" &&
        following.fenBefore === entry.fenAfter
          ? following
          : null;

      items.push({
        id,
        kind,
        gameId,
        ply,
        fen,
        playedSan: entry.san ?? "",
        playedFrom: entry.from ?? null,
        playedTo: entry.to ?? null,
        color: entry.color ?? (typeof fen === "string" ? fen.split(" ")[1] : null),
        classification,
        fenAfter,
        bestMove,
        bestSan,
        nextEntry,
      });
    });
  }

  const max = Number.isFinite(limit)
    ? Math.max(0, Math.floor(limit))
    : items.length;
  return shuffle(items, seededRandom(seed)).slice(0, max);
}

export function evaluateBlunderAnswer(item, answer) {
  const kind = item?.kind === "safe" ? "safe" : "blunder";
  const isSafe = kind === "safe";
  const validAnswer = answer === "safe" || answer === "blunder";
  const correct = validAnswer && (answer === "safe") === isSafe;
  const classification = item?.classification ?? "";

  if (correct && isSafe) {
    return {
      correct: true,
      text: `Correct. ${classification} — this move held up.`,
    };
  }
  if (correct) {
    return {
      correct: true,
      text: `Blunder. ${item?.bestSan ?? "Another move"} was the move.`,
    };
  }
  if (isSafe) {
    return {
      correct: false,
      text: `It was safe — ${classification}. Calling a good move a blunder counts as a mistake too.`,
    };
  }
  return {
    correct: false,
    text: `It was a ${classification}. ${
      item?.bestSan ? `${item.bestSan} was the move.` : "There was a better move."
    }`,
  };
}

export function getPunishTarget(item, nextEntry) {
  if (!item || item.kind !== "blunder") return null;
  if (!nextEntry) return null;
  if (typeof item.fenAfter !== "string" || !item.fenAfter) return null;
  if (nextEntry.fenBefore !== item.fenAfter) return null;
  const bestMove = nextEntry.bestMove;
  if (typeof bestMove !== "string") return null;
  const trimmed = bestMove.trim();
  if (!trimmed || trimmed === "(none)" || trimmed === "0000") return null;

  const bestSan = applyUci(item.fenAfter, trimmed);
  if (!bestSan) return null;
  return { bestMove: trimmed, bestSan };
}
