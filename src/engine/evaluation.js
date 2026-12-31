/*
 * Central chess evaluation utilities.
 *
 * Convention used everywhere in BlunderFix:
 *   positive = White is better
 *   negative = Black is better
 *   zero     = equal
 *
 * Stockfish UCI scores are relative to the side to move, so every UCI score
 * must pass through normalizeUciScore() before it is stored or compared.
 * Mate and centipawn scores stay separate: mate is always a signed mate
 * distance, never a fake centipawn score alone.
 */

export const MATE_CP = 100000;
export const MATE_THRESHOLD = 90000;
const EP_CLAMP_CP = 1500;
const EP_K = 0.00368208;

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function sideToMove(fenOrSide) {
  if (fenOrSide === "w" || fenOrSide === "b") return fenOrSide;
  const side = String(fenOrSide ?? "").trim().split(/\s+/)[1];
  return side === "b" ? "b" : "w";
}

/*
 * Canonical position key for caches. Includes piece placement, side to move,
 * castling rights and en-passant square; move clocks are not part of position
 * identity for search.
 */
export function canonicalFenKey(fen) {
  const parts = String(fen ?? "").trim().split(/\s+/);
  if (parts.length < 4) return parts.join(" ");
  return parts.slice(0, 4).join(" ");
}

function finiteNumber(value) {
  if (value === undefined || value === null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function mateFromRaw(raw) {
  if (!raw || raw.mate === undefined || raw.mate === null) return null;
  return finiteNumber(raw.mate);
}

function cpFromRaw(raw) {
  if (!raw) return null;
  if (raw.cp !== undefined && raw.cp !== null) return finiteNumber(raw.cp);
  if (raw.score !== undefined && raw.score !== null) return finiteNumber(raw.score);
  return null;
}

/*
 * Normalize a raw UCI score object ({ cp, mate }) from the side-to-move
 * perspective into White's perspective.
 *
 * - Winning mate for side to move => positive White-perspective mate.
 * - Losing mate for side to move  => negative White-perspective mate.
 * - mate 0 is preserved as a mate score, not silently converted to cp.
 * - Missing or non-finite input falls back to a safe 0 cp score; callers
 *   track incomplete searches separately and mark them provisional.
 */
export function normalizeUciScore(raw = {}, fenOrSide) {
  const side = sideToMove(fenOrSide);
  const sign = side === "b" ? -1 : 1;
  const mateRaw = mateFromRaw(raw);
  if (mateRaw !== null) {
    const mate = mateRaw * sign;
    return {
      cp: mate > 0 ? MATE_CP : mate < 0 ? -MATE_CP : 0,
      mate,
    };
  }
  const cpRaw = cpFromRaw(raw);
  if (cpRaw !== null) {
    const cp = cpRaw * sign;
    return { cp: cp === 0 ? 0 : cp, mate: null };
  }
  return { cp: 0, mate: null };
}

// US spelling alias for callers that prefer normalize*.
export const normalizeUciEval = normalizeUciScore;

/* Build a White-perspective eval from already-normalized analysis fields. */
export function whiteEval(cp = 0, mate = null) {
  const numericMate = finiteNumber(mate);
  if (numericMate !== null) {
    return {
      cp: numericMate > 0 ? MATE_CP : numericMate < 0 ? -MATE_CP : 0,
      mate: numericMate,
    };
  }
  const numericCp = finiteNumber(cp);
  return { cp: numericCp ?? 0, mate: null };
}

export function normalizeEvalShape(value) {
  if (typeof value === "number") {
    return Number.isFinite(value) ? { cp: value, mate: null } : { cp: 0, mate: null };
  }
  if (!value || typeof value !== "object") return { cp: 0, mate: null };
  const mate = finiteNumber(value.mate);
  if (mate !== null) {
    return {
      cp: mate > 0 ? MATE_CP : mate < 0 ? -MATE_CP : 0,
      mate,
    };
  }
  const cp =
    finiteNumber(value.cp) ??
    finiteNumber(value.score) ??
    0;
  return { cp, mate: null };
}

/* Convert White-perspective eval to the moving player's perspective. */
export function moverEval(evalWhite, isWhite) {
  const sign = isWhite ? 1 : -1;
  const input = normalizeEvalShape(evalWhite);
  if (input.mate !== null) {
    const mate = input.mate * sign;
    return {
      cp: mate > 0 ? MATE_CP : mate < 0 ? -MATE_CP : 0,
      mate,
    };
  }
  const cp = input.cp * sign;
  return { cp: cp === 0 ? 0 : cp, mate: null };
}

export function evalToCp(value) {
  const ev = normalizeEvalShape(value);
  if (ev.mate !== null) {
    return ev.mate > 0 ? MATE_CP : ev.mate < 0 ? -MATE_CP : 0;
  }
  return ev.cp;
}

/* Terminal positions without a search result. */
export function terminalEval({ isCheckmate = false, isStalemate = false, turn = "w" } = {}) {
  if (isStalemate) return { cp: 0, mate: null };
  if (isCheckmate) {
    // Side to move is checkmated, so the other side delivered mate.
    const mate = turn === "w" ? -1 : 1;
    return { cp: mate > 0 ? MATE_CP : -MATE_CP, mate };
  }
  return { cp: 0, mate: null };
}

/* White expected points (0..100) for a White-perspective eval. */
export function expectedPointsFromEval(value) {
  const ev = normalizeEvalShape(value);
  if (ev.mate !== null) {
    if (ev.mate > 0) return 100;
    if (ev.mate < 0) return 0;
    return 50;
  }
  const clamped = clamp(ev.cp, -EP_CLAMP_CP, EP_CLAMP_CP);
  return 100 / (1 + Math.exp(-EP_K * clamped));
}

/*
 * White-perspective expected-points loss for a move. Both inputs are
 * White-perspective evaluations. Uses the moving player's point of view.
 */
export function expectedPointsLossFromEval(beforeWhite, afterWhite, isWhite) {
  const beforeMover = isWhite
    ? expectedPointsFromEval(beforeWhite)
    : 100 - expectedPointsFromEval(beforeWhite);
  const afterMover = isWhite
    ? expectedPointsFromEval(afterWhite)
    : 100 - expectedPointsFromEval(afterWhite);
  return Math.max(0, beforeMover - afterMover);
}

/*
 * Three-outcome advantage indicator (White win / draw / Black win).
 * Sums to 100. This is a transparent heuristic, NOT a calibrated win
 * probability model, and must be shown as an indicator rather than a
 * numerical win probability.
 */
export function outcomeModel(value) {
  const ev = normalizeEvalShape(value);
  if (ev.mate !== null) {
    if (ev.mate > 0) return { white: 100, draw: 0, black: 0 };
    if (ev.mate < 0) return { white: 0, draw: 0, black: 100 };
    return { white: 0, draw: 100, black: 0 };
  }
  const whitePoints = expectedPointsFromEval(ev);
  const distance = Math.min(1, Math.abs(whitePoints - 50) / 50);
  const draw = 60 * (1 - distance) ** 2;
  const white = Math.max(0, whitePoints - draw / 2);
  const black = Math.max(0, 100 - white - draw);
  return { white, draw, black };
}

/* Eval bar fill percent (White share including half of draws). */
export function barPercent(value) {
  const model = outcomeModel(value);
  return clamp(model.white + model.draw / 2, 0, 100);
}

/* Human-readable eval. Mate is displayed separately from centipawns. */
export function formatEval(value) {
  const ev = normalizeEvalShape(value);
  if (ev.mate !== null) {
    if (ev.mate === 0) return "M0";
    return `${ev.mate > 0 ? "+" : "-"}M${Math.abs(ev.mate)}`;
  }
  if (Math.abs(ev.cp) >= MATE_THRESHOLD) {
    return ev.cp > 0 ? "+M" : "-M";
  }
  const pawns = clamp(ev.cp / 100, -99, 99);
  const abs = Math.abs(pawns).toFixed(1);
  if (pawns > 0) return `+${abs}`;
  if (pawns < 0) return `-${abs}`;
  return "0.0";
}

/* Material-free cp loss diagnostic in mover perspective. */
export function cpLossForMover(beforeWhite, afterWhite, isWhite) {
  const before = moverEval(beforeWhite, isWhite);
  const after = moverEval(afterWhite, isWhite);
  const value = (ev) =>
    ev.mate !== null ? (ev.mate > 0 ? MATE_CP : ev.mate < 0 ? -MATE_CP : 0) : ev.cp;
  return Math.max(0, value(before) - value(after));
}
