// Heuristic move motif detection and short plain-English motif notes.
import { Chess } from "chess.js";

const PIECE_VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const PIECE_NAME = {
  p: "pawn",
  n: "knight",
  b: "bishop",
  r: "rook",
  q: "queen",
  k: "king",
};

const FILES = "abcdefgh";

const SLIDER_DIRECTIONS = {
  b: [[1, 1], [1, -1], [-1, 1], [-1, -1]],
  r: [[1, 0], [-1, 0], [0, 1], [0, -1]],
  q: [
    [1, 1],
    [1, -1],
    [-1, 1],
    [-1, -1],
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ],
};

const BAD_CLASSES = new Set(["Inaccuracy", "Mistake", "Miss", "Blunder"]);
const SEVERE_CLASSES = new Set(["Mistake", "Miss", "Blunder"]);

const CHIP_PRIORITY = [
  "missedMate",
  "checkmate",
  "fork",
  "promotion",
  "pin",
  "wonMaterial",
  "hangingPiece",
  "onlyMove",
];

const UCI_PATTERN = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/i;

function squareToCoords(square) {
  return {
    col: FILES.indexOf(square[0]),
    row: Number(square[1]) - 1,
  };
}

function coordsToSquare(col, row) {
  if (col < 0 || col > 7 || row < 0 || row > 7) return null;
  return `${FILES[col]}${row + 1}`;
}

function normaliseUci(uci) {
  if (typeof uci !== "string") return null;
  const trimmed = uci.trim();
  const match = trimmed.match(UCI_PATTERN);
  if (!match) return null;
  return `${match[1]}${match[2]}${match[3] ?? ""}`.toLowerCase();
}

/*
 * Apply a UCI move to a FEN. Returns the canonical start FEN, computed end
 * FEN, and chess.js verbose move; null for unreadable input or illegal moves.
 */
function applyUci(fen, uci) {
  const parsed = normaliseUci(uci);
  if (typeof fen !== "string" || !parsed) return null;
  const match = parsed.match(UCI_PATTERN);
  try {
    const chess = new Chess(fen);
    const beforeFen = chess.fen();
    const move = chess.move({
      from: match[1],
      to: match[2],
      promotion: match[3] || undefined,
    });
    return { beforeFen, afterFen: chess.fen(), move };
  } catch {
    return null;
  }
}

/* Enemy pieces attacked by the moved piece, counting a check as a fork mate. */
function findForkTargets(after, move) {
  const moved = after.get(move.to);
  if (!moved) return { isFork: false, targets: [] };
  const moverColor = moved.color;
  const enemyColor = moverColor === "w" ? "b" : "w";
  const board = after.board();
  const pieces = [];
  let kingAttacked = false;

  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const cell = board[row][col];
      if (!cell || cell.color !== enemyColor) continue;
      const square = `${FILES[col]}${8 - row}`;
      const attackedByMoved = after
        .attackers(square, moverColor)
        .includes(move.to);
      if (cell.type === "k") {
        if (attackedByMoved) kingAttacked = true;
        continue;
      }
      if ((PIECE_VALUE[cell.type] ?? 0) < 3) continue;
      if (attackedByMoved) pieces.push({ type: cell.type, square });
    }
  }

  const isFork =
    pieces.length >= 2 || (kingAttacked && pieces.length >= 1);
  if (!isFork) return { isFork: false, targets: [] };

  pieces.sort((a, b) => {
    const valueDiff =
      (PIECE_VALUE[b.type] ?? 0) - (PIECE_VALUE[a.type] ?? 0);
    if (valueDiff !== 0) return valueDiff;
    if (a.square < b.square) return -1;
    if (a.square > b.square) return 1;
    return 0;
  });

  const targets = [];
  if (kingAttacked) targets.push("king");
  for (const piece of pieces) {
    targets.push(PIECE_NAME[piece.type] ?? "piece");
  }
  return { isFork: true, targets };
}

/*
 * A pin exists when the moved slider sits before an enemy piece worth 3+ on
 * a clear ray, and behind that enemy piece stands its own king or queen.
 * Returns the pinned piece's name, or null.
 */
function findPinTarget(after, move) {
  const moved = after.get(move.to);
  if (!moved) return null;
  const directions = SLIDER_DIRECTIONS[moved.type];
  if (!directions) return null;
  const moverColor = moved.color;
  const origin = squareToCoords(move.to);

  for (const [dc, dr] of directions) {
    let col = origin.col + dc;
    let row = origin.row + dr;
    let candidate = null;

    while (true) {
      const square = coordsToSquare(col, row);
      if (!square) break;
      const piece = after.get(square);
      if (piece) {
        candidate = { piece, col, row };
        break;
      }
      col += dc;
      row += dr;
    }

    if (!candidate) continue;
    if (candidate.piece.color === moverColor) continue;
    if (candidate.piece.type === "k") continue;
    if ((PIECE_VALUE[candidate.piece.type] ?? 0) < 3) continue;

    let behindCol = candidate.col + dc;
    let behindRow = candidate.row + dr;
    while (true) {
      const square = coordsToSquare(behindCol, behindRow);
      if (!square) break;
      const piece = after.get(square);
      if (piece) {
        if (
          piece.color !== moverColor &&
          (piece.type === "k" || piece.type === "q")
        ) {
          return PIECE_NAME[candidate.piece.type] ?? "piece";
        }
        break;
      }
      behindCol += dc;
      behindRow += dr;
    }
  }
  return null;
}

/* Moved piece can be captured by a cheaper piece, or is simply undefended. */
function isHangingPiece(after, move) {
  const moved = after.get(move.to);
  if (!moved || moved.type === "k") return false;
  const moverColor = moved.color;
  const enemyColor = moverColor === "w" ? "b" : "w";
  const attackers = after.attackers(move.to, enemyColor);
  if (attackers.length === 0) return false;
  const defenders = after.attackers(move.to, moverColor);
  if (defenders.length === 0) return true;
  const victimValue = PIECE_VALUE[moved.type] ?? 0;
  return attackers.some((square) => {
    const attacker = after.get(square);
    if (!attacker || attacker.type === "k") return false;
    return (PIECE_VALUE[attacker.type] ?? 0) < victimValue;
  });
}

/*
 * A capture wins material when the captured piece is worth more than the
 * capturing piece, or when a 3+ point piece is taken from an undefended
 * square. Equal pawn and minor trades are deliberately not flagged.
 */
function isWonMaterial(beforeFen, move) {
  if (!move.captured) return false;
  const capturedValue = PIECE_VALUE[move.captured] ?? 0;
  const movedValue = PIECE_VALUE[move.piece] ?? 0;
  if (capturedValue > movedValue) return true;
  if (capturedValue < 3) return false;
  try {
    const before = new Chess(beforeFen);
    const enemyColor = move.color === "w" ? "b" : "w";
    return before.attackers(move.to, enemyColor).length === 0;
  } catch {
    return false;
  }
}

function analyseMove(fenBefore, uciMove, options = {}) {
  const empty = {
    motifs: [],
    forkTargets: [],
    pinTarget: null,
    movedType: null,
    san: null,
  };
  const applied = applyUci(fenBefore, uciMove);
  if (!applied) return empty;

  let afterFen = applied.afterFen;
  if (typeof options.fenAfter === "string") {
    try {
      new Chess(options.fenAfter);
      afterFen = options.fenAfter;
    } catch {
      afterFen = applied.afterFen;
    }
  }

  let after;
  try {
    after = new Chess(afterFen);
  } catch {
    return { ...empty, san: applied.move.san };
  }

  const move = applied.move;
  const moved = after.get(move.to);
  const movedType = moved?.type ?? move.promotion ?? move.piece;

  if (after.isCheckmate()) {
    const motifs = move.promotion
      ? ["checkmate", "promotion"]
      : ["checkmate"];
    return {
      motifs,
      forkTargets: [],
      pinTarget: null,
      movedType,
      san: move.san,
    };
  }

  const motifs = [];
  const fork = findForkTargets(after, move);
  const pinTarget = findPinTarget(after, move);
  const hangingPiece = isHangingPiece(after, move);
  const wonMaterial = isWonMaterial(applied.beforeFen, move);
  const onlyMove = Number(options.onlyMoveGap) >= 8;

  if (move.promotion) motifs.push("promotion");
  if (fork.isFork) motifs.push("fork");
  if (pinTarget) motifs.push("pin");
  if (hangingPiece) motifs.push("hangingPiece");
  if (wonMaterial) motifs.push("wonMaterial");
  if (onlyMove) motifs.push("onlyMove");

  return {
    motifs,
    forkTargets: fork.isFork ? fork.targets : [],
    pinTarget,
    movedType,
    san: move.san,
  };
}

export function detectMoveMotifs(fenBefore, uciMove, options = {}) {
  const { fenAfter, onlyMoveGap } = options ?? {};
  return analyseMove(fenBefore, uciMove, { fenAfter, onlyMoveGap }).motifs;
}

function uciFromEntry(entry, fenBefore) {
  if (!entry) return null;
  if (
    typeof entry.from === "string" &&
    typeof entry.to === "string" &&
    /^[a-h][1-8]$/.test(entry.from) &&
    /^[a-h][1-8]$/.test(entry.to)
  ) {
    let promotion = "";
    if (typeof entry.promotion === "string") {
      promotion = entry.promotion.toLowerCase();
    } else if (typeof entry.san === "string") {
      const match = entry.san.match(/=([QRBNqrbn])/);
      if (match) promotion = match[1].toLowerCase();
    }
    return normaliseUci(`${entry.from}${entry.to}${promotion}`);
  }
  if (typeof entry.san === "string" && typeof fenBefore === "string") {
    try {
      const chess = new Chess(fenBefore);
      const match = chess
        .moves({ verbose: true })
        .find((move) => move.san === entry.san);
      if (match) {
        return normaliseUci(
          `${match.from}${match.to}${match.promotion ?? ""}`,
        );
      }
    } catch {
      return null;
    }
  }
  return null;
}

function selectChips(motifs, extra = []) {
  const keys = new Set([...extra, ...(Array.isArray(motifs) ? motifs : [])]);
  return CHIP_PRIORITY.filter((key) => keys.has(key)).slice(0, 2);
}

function formatTargets(targets) {
  const names = Array.isArray(targets) ? targets.filter(Boolean) : [];
  if (names.length === 0) return "a piece";
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export function describeMoveMotifs({ entry, index, analysis } = {}) {
  const move =
    entry ?? (Array.isArray(analysis) ? analysis[index] : undefined);
  if (!move) return { chips: [], sentence: "Quiet improvement." };

  const fenBefore = move.fenBefore;
  const classification = move.classification;
  const playedUci = uciFromEntry(move, fenBefore);
  const playedApplied =
    typeof fenBefore === "string" && playedUci
      ? applyUci(fenBefore, playedUci)
      : null;
  const playedSan = move.san ?? playedApplied?.move.san ?? "This move";

  if (BAD_CLASSES.has(classification)) {
    const missedMate = Boolean(
      move.mateInOne &&
        playedSan !== move.mateInOne &&
        SEVERE_CLASSES.has(classification),
    );
    const bestUci = normaliseUci(move.bestMove);
    const hasAlternative = Boolean(bestUci && bestUci !== playedUci);
    const bestAnalysis =
      hasAlternative && typeof fenBefore === "string"
        ? analyseMove(fenBefore, bestUci)
        : null;
    const analysisSan =
      typeof bestAnalysis?.san === "string" && bestAnalysis.san
        ? bestAnalysis.san
        : null;
    const entrySan =
      typeof move.bestSan === "string" && move.bestSan.trim()
        ? move.bestSan
        : null;
    const bestSan = analysisSan ?? entrySan;

    if (missedMate) {
      const mateSan = move.mateInOne ?? bestSan;
      return {
        chips: selectChips(bestAnalysis?.motifs ?? [], ["missedMate"]),
        sentence: `Best was ${mateSan}: mate in one.`,
      };
    }

    if (!analysisSan && !bestSan) {
      return { chips: [], sentence: "A better move was available." };
    }

    const motifs = bestAnalysis?.motifs ?? [];
    const chips = selectChips(motifs);
    if (motifs.includes("checkmate")) {
      return { chips, sentence: `Best was ${bestSan}: checkmate.` };
    }
    if (motifs.includes("fork")) {
      return {
        chips,
        sentence: `Best was ${bestSan}: forks ${formatTargets(bestAnalysis.forkTargets)}.`,
      };
    }
    if (motifs.includes("promotion")) {
      return { chips, sentence: `Best was ${bestSan}: promotes.` };
    }
    return { chips, sentence: `Best was ${bestSan}.` };
  }

  const playedAnalysis =
    typeof fenBefore === "string" && playedUci
      ? analyseMove(fenBefore, playedUci, {
          fenAfter: move.fenAfter,
          onlyMoveGap: move.onlyMoveGap,
        })
      : null;
  const motifs = playedAnalysis?.motifs ?? [];
  const chips = selectChips(motifs);

  if (motifs.length === 0) {
    return { chips, sentence: "Quiet improvement." };
  }
  if (motifs.includes("checkmate")) {
    return { chips, sentence: `${playedSan}: checkmate.` };
  }
  if (motifs.includes("fork")) {
    return {
      chips,
      sentence: `${playedSan}: forks ${formatTargets(playedAnalysis.forkTargets)}.`,
    };
  }
  if (motifs.includes("promotion")) {
    return { chips, sentence: `${playedSan}: promotes.` };
  }
  if (motifs.includes("pin")) {
    return {
      chips,
      sentence: `${playedSan}: pins the ${playedAnalysis.pinTarget ?? "piece"}.`,
    };
  }
  if (motifs.includes("wonMaterial")) {
    return { chips, sentence: `${playedSan}: wins material.` };
  }
  if (motifs.includes("hangingPiece")) {
    const name = PIECE_NAME[playedAnalysis.movedType] ?? "piece";
    return { chips, sentence: `${playedSan}: leaves the ${name} hanging.` };
  }
  if (motifs.includes("onlyMove")) {
    return { chips, sentence: `${playedSan}: the only move.` };
  }
  return { chips, sentence: "Quiet improvement." };
}
