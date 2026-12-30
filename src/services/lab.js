// FEN editor helpers and share-link encoding for the Lab tab.
import { Chess } from "chess.js";

const START_FEN =
  "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const CLEAR_BOARD_BOARD = "4k3/8/8/8/8/8/8/4K3";
const FILES = "abcdefgh";
const PIECE_TYPES = new Set(["p", "n", "b", "r", "q", "k"]);

function isSquare(value) {
  return typeof value === "string" && /^[a-h][1-8]$/.test(value);
}

function isValidCastling(castling) {
  if (castling === "-") return true;
  if (!/^[KQkq]+$/.test(castling)) return false;
  const seen = new Set();
  for (const ch of castling) {
    if (seen.has(ch)) return false;
    seen.add(ch);
  }
  return true;
}

function isValidEp(ep) {
  return ep === "-" || isSquare(ep);
}

/* Strict FEN check: eight valid ranks, both kings, legal fields and chess.js. */
export function isValidFen(fen) {
  if (typeof fen !== "string") return false;
  const text = fen.trim();
  if (!text) return false;
  const parts = text.split(/\s+/);
  if (parts.length !== 6) return false;
  const [placement, turn, castling, ep, halfmove, fullmove] = parts;
  if (turn !== "w" && turn !== "b") return false;
  if (!isValidCastling(castling)) return false;
  if (!isValidEp(ep)) return false;
  if (!/^\d+$/.test(halfmove) || !/^\d+$/.test(fullmove)) return false;

  const ranks = placement.split("/");
  if (ranks.length !== 8) return false;
  let whiteKings = 0;
  let blackKings = 0;
  for (const rank of ranks) {
    if (!rank) return false;
    let squares = 0;
    for (const ch of rank) {
      if (ch >= "1" && ch <= "8") {
        squares += Number(ch);
      } else if (/^[pnbrqk]$/.test(ch)) {
        squares += 1;
        if (ch === "k") blackKings += 1;
      } else if (/^[PNBRQK]$/.test(ch)) {
        squares += 1;
        if (ch === "K") whiteKings += 1;
      } else {
        return false;
      }
    }
    if (squares !== 8) return false;
  }
  if (whiteKings !== 1 || blackKings !== 1) return false;

  try {
    new Chess(text);
  } catch {
    return false;
  }
  return true;
}

function parseBoard(placement) {
  const board = {};
  const ranks = placement.split("/");
  for (let row = 0; row < 8; row++) {
    let file = 0;
    for (const ch of ranks[row]) {
      if (ch >= "1" && ch <= "8") {
        file += Number(ch);
        continue;
      }
      const square = `${FILES[file]}${8 - row}`;
      board[square] = {
        type: ch.toLowerCase(),
        color: ch === ch.toUpperCase() ? "w" : "b",
      };
      file += 1;
    }
  }
  return board;
}

function buildPlacement(board) {
  const ranks = [];
  for (let rank = 8; rank >= 1; rank--) {
    let row = "";
    let empty = 0;
    for (const file of FILES) {
      const piece = board[`${file}${rank}`];
      if (!piece) {
        empty += 1;
        continue;
      }
      if (empty > 0) {
        row += String(empty);
        empty = 0;
      }
      row += piece.color === "w" ? piece.type.toUpperCase() : piece.type;
    }
    if (empty > 0) row += String(empty);
    ranks.push(row);
  }
  return ranks.join("/");
}

function buildFen(board, turn, castling, ep, halfmove, fullmove) {
  return `${buildPlacement(board)} ${turn} ${castling} ${ep} ${halfmove} ${fullmove}`;
}

export function parseEditorFen(fen) {
  if (!isValidFen(fen)) return null;
  const [placement, turn, castling, ep] = fen.trim().split(/\s+/);
  return {
    board: parseBoard(placement),
    turn,
    castling,
    ep,
  };
}

function normalisePiece(piece) {
  if (!piece || typeof piece !== "object") return null;
  const type =
    typeof piece.type === "string" ? piece.type.toLowerCase() : "";
  const color = piece.color;
  if (!PIECE_TYPES.has(type)) return null;
  if (color !== "w" && color !== "b") return null;
  return { type, color };
}

/* Place or remove ({type,color} or null) a piece, clearing castling and ep. */
export function setPieceOnFen(fen, square, piece) {
  if (!isValidFen(fen)) return null;
  if (!isSquare(square)) return null;
  const parsed = parseEditorFen(fen);
  const board = { ...parsed.board };

  if (piece === null) {
    delete board[square];
  } else {
    const nextPiece = normalisePiece(piece);
    if (!nextPiece) return null;
    board[square] = nextPiece;
  }

  const result = buildFen(board, parsed.turn, "-", "-", "0", "1");
  return isValidFen(result) ? result : null;
}

export function setSideToMove(fen, turn) {
  if (!isValidFen(fen)) return null;
  if (turn !== "w" && turn !== "b") return null;
  const fields = fen.trim().split(/\s+/);
  const parsed = parseEditorFen(fen);
  const result = buildFen(
    parsed.board,
    turn,
    parsed.castling,
    parsed.ep,
    fields[4],
    fields[5],
  );
  return isValidFen(result) ? result : null;
}

/*
 * Free-placement drag: move the piece from -> to, replacing any occupant.
 * Castling and ep clear; both kings must remain.
 */
export function applyEditorDrop(fen, from, to) {
  if (!isValidFen(fen)) return null;
  if (!isSquare(from) || !isSquare(to)) return null;
  const parsed = parseEditorFen(fen);
  if (!parsed.board[from]) return null;
  const board = { ...parsed.board };
  const piece = board[from];
  delete board[from];
  board[to] = piece;
  const result = buildFen(board, parsed.turn, "-", "-", "0", "1");
  return isValidFen(result) ? result : null;
}

export function clearBoardFen(turn = "w") {
  const side = turn === "b" ? "b" : "w";
  return `${CLEAR_BOARD_BOARD} ${side} - - 0 1`;
}

export function startFen() {
  return START_FEN;
}

export function parseShareHash(hash) {
  const empty = { fen: null, mode: null };
  if (typeof hash !== "string") return empty;
  let text = hash.trim();
  if (text.startsWith("#")) text = text.slice(1);
  if (text.startsWith("?")) text = text.slice(1);
  if (!text) return empty;

  let encoded = null;
  for (const param of text.split("&")) {
    const eq = param.indexOf("=");
    const key = eq >= 0 ? param.slice(0, eq) : param;
    if (key === "fen") {
      encoded = eq >= 0 ? param.slice(eq + 1) : "";
      break;
    }
  }
  if (encoded === null) return empty;

  let decoded;
  try {
    decoded = decodeURIComponent(encoded);
  } catch {
    return empty;
  }
  if (!isValidFen(decoded)) return empty;
  return { fen: decoded.trim(), mode: "analyse" };
}

export function buildShareUrl(baseUrl, fen) {
  const base = String(baseUrl ?? "");
  const path = base.split(/[?#]/)[0];
  return `${path}#fen=${encodeURIComponent(String(fen ?? ""))}`;
}
