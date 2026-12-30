// Archive record helpers: PGN normalisation/hash, date parsing, build/sort.
import { Chess } from "chess.js";
import { detectOpening } from "./openings.js";

/* Trim, normalise line endings, collapse blank runs, and end with one newline. */
export function normalisePgn(pgn) {
  const text = String(pgn ?? "")
    .replace(/\r\n?/g, "\n")
    .trim();
  const collapsed = text.replace(/\n{3,}/g, "\n\n");
  return `${collapsed}\n`;
}

/* FNV-1a 32-bit hash as 8-digit lowercase hex. */
export function hashString(str) {
  const text = String(str ?? "");
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function gameIdForPgn(pgn) {
  return `g-${hashString(normalisePgn(pgn))}`;
}

/*
 * Parse PGN `YYYY.MM.DD` dates at local noon to avoid timezone day shifts.
 * Returns null for malformed or out-of-range dates.
 */
export function parsePgnDate(dateStr) {
  if (typeof dateStr !== "string") return null;
  const match = dateStr.trim().match(/^(\d{4})\.(\d{2})\.(\d{2})/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1000 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const date = new Date(year, month - 1, day, 12, 0, 0, 0);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return null;
  }
  return date.getTime();
}

const META_DEFAULTS = {
  white: "",
  black: "",
  result: "*",
  date: null,
  time: null,
  you: "w",
};

function normaliseMeta(meta) {
  const raw = meta && typeof meta === "object" ? meta : {};
  const next = { ...raw };
  for (const [key, fallback] of Object.entries(META_DEFAULTS)) {
    if (next[key] === undefined) next[key] = fallback;
  }
  return next;
}

function sansFromAnalysis(analysis) {
  if (!Array.isArray(analysis)) return [];
  return analysis
    .map((entry) => entry?.san)
    .filter((san) => typeof san === "string");
}

function sansFromPgn(pgn) {
  try {
    const chess = new Chess();
    chess.loadPgn(pgn);
    return chess.history();
  } catch {
    return [];
  }
}

export function buildArchiveRecord({
  pgn,
  meta,
  analysis,
  mode,
  lastRun,
  opening,
  now = Date.now(),
  existing = null,
}) {
  const nextMeta = normaliseMeta(meta);
  const normalisedPgn = normalisePgn(pgn);
  const nextAnalysis = Array.isArray(analysis) ? analysis : [];

  let sans = sansFromAnalysis(nextAnalysis);
  if (sans.length === 0) sans = sansFromPgn(pgn);

  const playedAt =
    parsePgnDate(meta?.date) ?? existing?.playedAt ?? now;
  const createdAt = existing?.createdAt ?? now;
  const id = existing?.id ?? gameIdForPgn(pgn);

  return {
    id,
    pgn: normalisedPgn,
    meta: nextMeta,
    analysis: nextAnalysis,
    mode,
    lastRun,
    opening: opening ?? detectOpening(sans),
    playedAt,
    createdAt,
    updatedAt: now,
  };
}

/* Newest playedAt first (createdAt fallback), then createdAt desc, then id. */
export function sortArchive(records) {
  return [...(Array.isArray(records) ? records : [])].sort((a, b) => {
    const playedA = a?.playedAt ?? a?.createdAt ?? 0;
    const playedB = b?.playedAt ?? b?.createdAt ?? 0;
    if (playedB !== playedA) return playedB - playedA;
    const createdA = a?.createdAt ?? 0;
    const createdB = b?.createdAt ?? 0;
    if (createdB !== createdA) return createdB - createdA;
    const idA = String(a?.id ?? "");
    const idB = String(b?.id ?? "");
    if (idA < idB) return -1;
    if (idA > idB) return 1;
    return 0;
  });
}
