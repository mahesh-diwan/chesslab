export const REASON_TEXT = {
  "missed-mate": "Missed a forced mate.",
  "missed-win": "Missed a winning advantage.",
  "missed-draw": "Missed a drawing chance.",
  "already-lost": "Already lost: this continuation did not change the outcome.",
  "lost-forced-mate": "Lost a forced mate but stayed winning.",
  "missed-tactic": "Missed a tactic and lost ground.",
  "missed-opportunity": "Missed an opportunity to punish the previous mistake.",
  brilliant: "Brilliant move: a strong, sound idea.",
  "great-only-move": "Great move: the only move that holds.",
  "great-punish": "Great move: punished the previous mistake.",
  best: "Best move.",
  "best-equivalent": "Best equivalent move.",
  book: "Book move from known opening theory.",
  forced: "Forced move: only legal option.",
  excellent: "Excellent, accurate move.",
  good: "Good, solid move.",
  tricky: "Tricky move: set a hard tactical problem.",
  inaccuracy: "Inaccuracy: a small slip.",
  mistake: "Mistake: lost significant advantage.",
  blunder: "Blunder: a serious error.",
};

const CLASSIFICATION_FALLBACK = {
  Brilliant: "Brilliant move.",
  Great: "Great move.",
  Best: "Best move.",
  Excellent: "Excellent move.",
  Good: "Good move.",
  Tricky: "Tricky move.",
  Book: "Book move.",
  Inaccuracy: "Inaccuracy.",
  Mistake: "Mistake.",
  Miss: "Missed chance.",
  Blunder: "Blunder.",
  Forced: "Forced move.",
};

export function explainReason(reason, move = {}) {
  const key = typeof reason === "string" ? reason.trim() : "";
  if (key && REASON_TEXT[key]) return REASON_TEXT[key];

  const cls =
    (move && typeof move.classification === "string" && move.classification) ||
    "";
  if (cls && CLASSIFICATION_FALLBACK[cls]) return CLASSIFICATION_FALLBACK[cls];

  if (key) {
    // Unknown reason code: make readable fallback.
    return key.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) + ".";
  }

  const san = move && typeof move.san === "string" ? move.san : "";
  if (san) return `${san} played.`;
  return "No explanation available.";
}

function momentKind(move) {
  const reason = typeof move?.reason === "string" ? move.reason : "";
  const cls = typeof move?.classification === "string" ? move.classification : "";

  if (reason === "missed-mate" || reason === "lost-forced-mate") return "missed-mate";
  if (reason === "missed-win") return "missed-win";
  if (reason === "missed-draw") return "missed-draw";
  if (reason === "missed-opportunity" || reason === "missed-tactic") return "missed-opportunity";
  if (reason === "brilliant" || cls === "Brilliant") return "brilliant";
  if (reason === "great-only-move" || reason === "great-punish" || cls === "Great") return "great";
  if (reason === "tricky" || cls === "Tricky") return "tricky";
  if (cls === "Blunder") return "blunder";
  if (cls === "Miss") return "missed-opportunity";
  if (cls === "Mistake") return "mistake";
  if (reason === "best" && cls === "Best") return "best";
  return null;
}

const KIND_LABEL = {
  "missed-mate": "Missed mate",
  "missed-win": "Missed win",
  "missed-draw": "Missed draw",
  "missed-opportunity": "Missed chance",
  brilliant: "Brilliant",
  great: "Great",
  tricky: "Tricky",
  blunder: "Blunder",
  mistake: "Mistake",
  best: "Best",
};

const KIND_PRIORITY = {
  "missed-mate": 0,
  "missed-win": 1,
  blunder: 2,
  brilliant: 3,
  "missed-opportunity": 4,
  "missed-draw": 5,
  great: 6,
  tricky: 7,
  mistake: 8,
  best: 9,
};

export function keyMoments(analysis) {
  if (!Array.isArray(analysis) || analysis.length === 0) return [];

  const candidates = [];
  for (let index = 0; index < analysis.length; index++) {
    const move = analysis[index];
    const kind = momentKind(move);
    if (!kind) continue;
    // Skip plain "best" moments by default to keep list meaningful/small.
    if (kind === "best") continue;
    const ply = index + 1;
    const moveNo = Math.ceil(ply / 2);
    const side = ply % 2 === 1 ? "W" : "B";
    const san = typeof move?.san === "string" && move.san ? ` ${move.san}` : "";
    candidates.push({
      index,
      kind,
      label: `${KIND_LABEL[kind]} · ${moveNo}${side === "W" ? "." : "..."}${san}`,
      priority: KIND_PRIORITY[kind] ?? 99,
    });
  }

  // Keep small (max 8). Prefer higher-priority kinds, then worst/first by order.
  candidates.sort((a, b) => a.priority - b.priority || a.index - b.index);
  const picked = candidates.slice(0, 8);
  picked.sort((a, b) => a.index - b.index);
  return picked.map(({ index, kind, label }) => ({ index, kind, label }));
}
