// Shared fixtures for service tests. Not imported by runtime UI code.
import { Chess } from "chess.js";

export const START_FEN =
  "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

// Local noon avoids local-day boundary flakiness in tests.
export const FAKE_NOW = new Date(2026, 0, 15, 12, 0, 0).getTime();

// Opera game (Morphy) moves, enough legal plies for fixture analyses.
const SAMPLE_SANS = [
  "e4", "e5", "Nf3", "d6", "d4", "Bg4", "dxe5", "Bxf3", "Qxf3", "dxe5",
  "Bc4", "Nf6", "Qb3", "Qe7", "Nc3", "c6", "Bg5", "b5", "Nxb5", "cxb5",
  "Bxb5+", "Nbd7", "O-O-O", "Rd8", "Rxd7", "Rxd7", "Rd1", "Qe6", "Bxd7+",
  "Nxd7", "Qb8+", "Nxb8", "Rd8#",
];

/*
 * Build `n` analysis entries matching the shape produced by analyzer.js.
 * Per-entry override values may be functions of the index.
 */
export function makeAnalysis(n = 6, overrides = {}) {
  const chess = new Chess();
  const out = [];
  for (let i = 0; i < n; i++) {
    const san = SAMPLE_SANS[i];
    if (!san) {
      throw new RangeError(`makeAnalysis supports up to ${SAMPLE_SANS.length} plies`);
    }
    const fenBefore = chess.fen();
    const move = chess.move(san);
    const fenAfter = chess.fen();
    const extra = {};
    for (const [key, value] of Object.entries(overrides)) {
      extra[key] = typeof value === "function" ? value(i) : value;
    }
    out.push({
      moveNumber: Math.floor(i / 2) + 1,
      san: move.san,
      color: move.color,
      from: move.from,
      to: move.to,
      fenBefore,
      fenAfter,
      evalBefore: 0,
      evalAfter: 0,
      bestMove: `${move.from}${move.to}${move.promotion ?? ""}`,
      secondMove: null,
      winRateLoss: 0,
      classification: "Good",
      ...extra,
    });
  }
  return out;
}

export function makeGameRecord(overrides = {}) {
  return {
    id: "game-1",
    pgn: "1. e4 e5 2. Nf3 d6",
    meta: {
      white: "White",
      black: "Black",
      result: "1-0",
      time: null,
      date: null,
      you: "w",
    },
    analysis: makeAnalysis(4),
    mode: { kind: "quick", depth: 12, firstPassNodes: null, verifyNodes: null },
    lastRun: { ms: 100, plies: 4, depth: 12, mode: "quick", label: "Quick d12" },
    opening: "Italian Game",
    playedAt: FAKE_NOW,
    createdAt: FAKE_NOW,
    updatedAt: FAKE_NOW,
    ...overrides,
  };
}

export function makeMistakeCard(overrides = {}) {
  return {
    id: "game-1:0",
    gameId: "game-1",
    ply: 0,
    fen: START_FEN,
    bestMove: "e2e4",
    bestSan: "e4",
    playedSan: "a3",
    playedFrom: "a2",
    playedTo: "a3",
    classification: "Mistake",
    color: "w",
    moveNumber: 1,
    opening: "Italian Game",
    active: true,
    createdAt: FAKE_NOW,
    dueAt: FAKE_NOW,
    intervalIndex: 0,
    streak: 0,
    lapses: 0,
    lastResult: null,
    lastReviewedAt: null,
    attempts: 0,
    ...overrides,
  };
}
