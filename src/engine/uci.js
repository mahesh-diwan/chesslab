// UCI output parsing helpers. All scores are normalized to White's perspective.
import { normalizeUciScore } from "./evaluation.js";

function numberAfter(tokens, key) {
  const index = tokens.indexOf(key);
  if (index < 0 || index + 1 >= tokens.length) return null;
  const value = Number(tokens[index + 1]);
  return Number.isFinite(value) ? value : null;
}

/*
 * Parse one `info ...` line. Returns null for messages that are not UCI info
 * lines. `score` is null when the line has no score yet.
 */
export function parseUciInfo(message, fenOrSide) {
  const text = typeof message === "string" ? message.trim() : "";
  if (!text.startsWith("info ")) return null;
  const tokens = text.split(/\s+/);
  const multipvRaw = numberAfter(tokens, "multipv");
  const multipv = multipvRaw === null ? 1 : multipvRaw;
  const depth = numberAfter(tokens, "depth");
  const seldepth = numberAfter(tokens, "seldepth");
  const nodes = numberAfter(tokens, "nodes");
  const nps = numberAfter(tokens, "nps");
  const time = numberAfter(tokens, "time");

  let rawScore = null;
  const scoreIndex = tokens.indexOf("score");
  if (scoreIndex >= 0 && scoreIndex + 2 < tokens.length) {
    const kind = tokens[scoreIndex + 1];
    const value = Number(tokens[scoreIndex + 2]);
    if (Number.isFinite(value) && kind === "cp") rawScore = { cp: value, mate: null };
    if (Number.isFinite(value) && kind === "mate") rawScore = { cp: null, mate: value };
  }
  const score = rawScore ? normalizeUciScore(rawScore, fenOrSide) : null;

  let pv = [];
  const pvIndex = tokens.indexOf("pv");
  if (pvIndex >= 0) pv = tokens.slice(pvIndex + 1);

  const bound =
    tokens.includes("lowerbound")
      ? "lower"
      : tokens.includes("upperbound")
        ? "upper"
        : null;

  return {
    multipv,
    depth,
    seldepth,
    nodes,
    nps,
    time,
    score,
    bound,
    pv,
    pvString: pv.join(" "),
    move: pv[0] ?? null,
  };
}

export function parseUciBestMove(message) {
  const text = typeof message === "string" ? message.trim() : "";
  if (!text.startsWith("bestmove")) return null;
  const tokens = text.split(/\s+/);
  const bestMove = tokens[1] && tokens[1] !== "(none)" ? tokens[1] : null;
  const ponder = tokens[2] === "ponder" ? (tokens[3] ?? null) : null;
  return { bestMove, ponder };
}

export function parseUciIdName(message) {
  const text = typeof message === "string" ? message.trim() : "";
  const match = text.match(/^id\s+name\s+(.+)$/i);
  return match ? match[1].trim() : null;
}
