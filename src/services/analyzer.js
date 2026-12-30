// src/services/analyzer.js
import { Chess } from "chess.js";
import { cpToWinRate, classifyMove } from "./metrics.js";
import {
  winPercent,
  expectedPointsLoss,
  moveAccuracyPercent,
  classifyMoveV2,
} from "./grading.js";
import { detectMoveMotifs } from "./motifs.js";
import { OPENING_LINES } from "./openings.js";

export { cpToWinRate, classifyMove };

const PIECE_VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };

const MAX_BOOK_PLIES = 24;
const MAX_VERIFY_CANDIDATES = 20;
const DEFAULT_FIRST_PASS_NODES = 200000;
const DEFAULT_VERIFY_NODES = 900000;
const DEFAULT_RATING = 1500;

const VERIFY_SEVERITY = {
  Blunder: 0,
  Miss: 1,
  Mistake: 2,
  Brilliant: 3,
  Great: 4,
};

function makeAbortError() {
  const error = new Error("Analysis aborted.");
  error.name = "AbortError";
  return error;
}

function checkAborted(signal) {
  if (signal?.aborted) throw makeAbortError();
}

function goCommand({ depth, nodes }) {
  if (nodes != null && Number.isFinite(Number(nodes))) {
    return `go nodes ${Number(nodes)}`;
  }
  const useDepth =
    depth != null && Number.isFinite(Number(depth)) ? Number(depth) : 12;
  return `go depth ${useDepth}`;
}

/*
 * Parse one `info ... pv ...` line into a White-perspective score and mate
 * distance. UCI scores are relative to the side to move.
 */
function parseInfoLine(msg, sign) {
  if (!msg.startsWith("info ") || !msg.includes(" pv ")) return null;
  const mp = msg.match(/\bmultipv (\d+)/);
  const idx = mp ? parseInt(mp[1], 10) : 1;
  const pvMatch = msg.match(/ pv (\S+)/);
  if (!pvMatch) return null;

  const mateMatch = msg.match(/score mate (-?\d+)/);
  if (mateMatch) {
    const mate = parseInt(mateMatch[1], 10) * sign;
    const score = mate > 0 ? 100000 : mate < 0 ? -100000 : 0;
    return { multipv: idx, score, mate, move: pvMatch[1] };
  }
  const cpMatch = msg.match(/score cp (-?\d+)/);
  if (!cpMatch) return null;
  return {
    multipv: idx,
    score: parseInt(cpMatch[1], 10) * sign,
    mate: null,
    move: pvMatch[1],
  };
}

/*
 * One search, up to `multipv` lines. Returns the top score/move plus the second
 * line, which lets the review spot "only move" positions. Scores are always
 * from White's point of view; `mate` is a signed mate distance or null.
 */
export async function searchPosition(
  client,
  fen,
  { depth, nodes, multipv = 3, signal } = {}
) {
  checkAborted(signal);
  const sign = fen.split(" ")[1] === "b" ? -1 : 1;
  const lines = new Map();
  let bestMove = null;

  const result = await client.run(
    {
      until: "bestmove",
      commands: [
        "uci",
        "setoption name UCI_LimitStrength value false",
        `setoption name MultiPV value ${multipv}`,
        `position fen ${fen}`,
        goCommand({ depth, nodes }),
      ],
      onMessage: (msg) => {
        if (msg.startsWith("info ")) {
          const line = parseInfoLine(msg, sign);
          if (line) lines.set(line.multipv, line);
        } else if (msg.startsWith("bestmove")) {
          const token = msg.trim().split(/\s+/)[1];
          if (token) bestMove = token;
        }
      },
    },
    { signal }
  );

  if (result?.aborted || signal?.aborted) throw makeAbortError();

  const list = [...lines.values()].sort((a, b) => a.multipv - b.multipv);
  const top = list.find((line) => line.multipv === 1) ?? list[0] ?? null;
  return {
    bestMove: bestMove ?? result?.bestMove ?? null,
    score: top?.score ?? 0,
    mate: top?.mate ?? null,
    second: list.find((line) => line.multipv === 2) ?? list[1] ?? null,
    lines: list,
  };
}

export async function evaluatePosition(
  client,
  fen,
  { depth, nodes, signal } = {}
) {
  const report = await searchPosition(client, fen, {
    depth,
    nodes,
    multipv: 1,
    signal,
  });
  return { score: report.score, mate: report.mate };
}

function isBookMove(sans, ply) {
  if (ply >= MAX_BOOK_PLIES) return false;
  const played = sans.slice(0, ply + 1);
  return OPENING_LINES.some(
    (line) =>
      played.length <= line.length &&
      played.every((san, i) => line[i] === san)
  );
}

/* Finds a checkmating move in one, if one exists. */
function findMateInOne(fen) {
  const chess = new Chess(fen);
  for (const move of chess.moves({ verbose: true })) {
    const next = new Chess(fen);
    next.move(move.san);
    if (next.isCheckmate()) return move.san;
  }
  return null;
}

/*
 * A practical sacrifice test, in the spirit of Chess.com's "Brilliant":
 * the moved piece lands on a square where the opponent can take it with a
 * cheaper piece. Callers only apply it to a move that was also best.
 */
function isSacrifice(fenAfter, toSquare) {
  const chess = new Chess(fenAfter);
  const moved = chess.get(toSquare);
  if (!moved || moved.type === "k") return false;
  const attackers = chess.attackers(toSquare, chess.turn());
  if (attackers.length === 0) return false;
  const cheapest = Math.min(
    ...attackers.map((sq) => PIECE_VALUE[chess.get(sq)?.type] ?? 1)
  );
  return cheapest < PIECE_VALUE[moved.type];
}

function moverMate(whiteMate, isWhite) {
  if (whiteMate == null) return null;
  return isWhite ? whiteMate : -whiteMate;
}

function moverWinFromWhite(whiteWin, isWhite) {
  return isWhite ? whiteWin : 100 - whiteWin;
}

function bestEquivalent({
  playedBest,
  isWhite,
  before,
  afterEval,
  mateBeforeMover,
  mateAfterMover,
  winLoss,
}) {
  if (playedBest) return true;
  if (
    mateBeforeMover != null &&
    mateBeforeMover > 0 &&
    mateAfterMover != null &&
    mateAfterMover === mateBeforeMover
  ) {
    return true;
  }
  const nonMating = before?.mate == null && afterEval?.mate == null;
  if (nonMating && before?.second) {
    const moverAfterCp = isWhite ? afterEval.score : -afterEval.score;
    const moverSecondCp = isWhite ? before.second.score : -before.second.score;
    if (Math.abs(moverAfterCp - moverSecondCp) <= 10) return true;
  }
  // Legacy tolerance for near-equal win chance.
  if (winLoss >= -0.5 && winLoss <= 0.5) return true;
  return false;
}

function pvGapWinFor({ before, isWhite, moverBefore }) {
  if (!before?.second) return null;
  let whiteWinSecond;
  if (before.second.mate != null) {
    whiteWinSecond = before.second.mate > 0 ? 100 : 0;
  } else {
    whiteWinSecond = winPercent(before.second.score);
  }
  const moverSecond = moverWinFromWhite(whiteWinSecond, isWhite);
  return Math.max(0, moverBefore - moverSecond);
}

function classifyLegacy(
  base,
  {
    forced,
    mateInOne,
    move,
    playedBest,
    givesCheckmate,
    sacrifice,
    moverAfter,
    onlyMoveGap,
    book,
  }
) {
  if (forced) return "Forced";

  if (
    mateInOne &&
    move.san !== mateInOne &&
    (base === "Mistake" || base === "Blunder")
  ) {
    return "Miss";
  }

  if (playedBest && sacrifice && moverAfter >= 50) return "Brilliant";

  if (
    playedBest &&
    (givesCheckmate ||
      move.san === mateInOne ||
      (move.captured &&
        (PIECE_VALUE[move.captured] ?? 0) - (PIECE_VALUE[move.piece] ?? 0) >=
          2) ||
      onlyMoveGap >= 8)
  ) {
    return "Great";
  }

  if (book && (base === "Best" || base === "Excellent" || base === "Good")) {
    return "Book";
  }

  return base;
}

function isSimpleRecapture(move, prevMove) {
  return !!move?.captured && !!prevMove?.captured && move.to === prevMove.to;
}

function isRetreatLike(move, prevMove) {
  return (
    !!prevMove &&
    move?.from === prevMove?.to &&
    move?.to === prevMove?.from &&
    !move?.captured
  );
}

function computeTricky({
  fenBefore,
  fenAfter,
  move,
  prevMove,
  givesCheck,
  givesCheckmate,
  sacrifice,
  playedBest,
  isBestEquivalent,
  expectedLoss,
}) {
  if (playedBest || isBestEquivalent) return false;
  if (isSimpleRecapture(move, prevMove)) return false;
  if (isRetreatLike(move, prevMove)) return false;
  const band =
    expectedLoss < 2
      ? "Excellent"
      : expectedLoss < 5
        ? "Good"
        : expectedLoss < 10
          ? "Inaccuracy"
          : expectedLoss < 20
            ? "Mistake"
            : "Blunder";
  if (band !== "Good" && band !== "Inaccuracy") return false;

  let motifs = [];
  try {
    const uci = `${move.from}${move.to}${move.promotion ?? ""}`;
    motifs = detectMoveMotifs(fenBefore, uci, { fenAfter }) || [];
  } catch {
    motifs = [];
  }
  const tactical =
    motifs.includes("fork") ||
    motifs.includes("pin") ||
    motifs.includes("discoveredAttack") ||
    motifs.includes("skewer");
  const forcingOrMaterial =
    !!move?.captured || sacrifice || givesCheck || givesCheckmate;
  return tactical && forcingOrMaterial;
}

function computeMoveVerdict({
  move,
  before,
  afterEval,
  isWhite,
  playedBest,
  forced,
  book,
  sacrifice,
  givesCheckmate,
  mateInOne,
  legalCount,
  rating,
  plyIndex,
  verified,
  engineNodes,
  tricky = false,
  opponentPrevDrop = false,
}) {
  const whiteWinBefore = cpToWinRate(before.score);
  const whiteWinAfter = cpToWinRate(afterEval.score);
  const moverBefore = moverWinFromWhite(whiteWinBefore, isWhite);
  const moverAfter = moverWinFromWhite(whiteWinAfter, isWhite);
  const winLoss = moverBefore - moverAfter;

  const mateBeforeMover = moverMate(before.mate, isWhite);
  const mateAfterMover = moverMate(afterEval.mate, isWhite);

  const isBestEquivalent = bestEquivalent({
    playedBest,
    isWhite,
    before,
    afterEval,
    mateBeforeMover,
    mateAfterMover,
    winLoss,
  });

  const pvGapWin = pvGapWinFor({
    before,
    isWhite,
    moverBefore,
  });

  const expectedLoss = forced
    ? 0
    : expectedPointsLoss(before.score, afterEval.score, isWhite, rating);

  const missedMateInOne = !!(mateInOne && move.san !== mateInOne && !givesCheckmate);
  const cpLoss = Math.max(0, (isWhite ? before.score : -before.score) - (isWhite ? afterEval.score : -afterEval.score));
  const onlyGoodMove =
    (pvGapWin ?? 0) >= 18 ||
    (before?.second != null && (pvGapWin ?? 0) >= 20);

  const result = classifyMoveV2({
    playedBest,
    isBestEquivalent,
    winBefore: moverBefore,
    winAfter: moverAfter,
    cpBefore: before.score,
    cpAfter: afterEval.score,
    cpLoss,
    expectedLoss,
    rating,
    isWhite,
    plyIndex,
    sacrifice,
    legalMoves: legalCount,
    isBook: book,
    isForced: forced,
    verified,
    pvGapWin,
    secondEvalCp: before.second?.score ?? null,
    mateBefore: mateBeforeMover,
    mateAfter: mateAfterMover,
    missedMateInOne,
    mateInOne: mateInOne ?? null,
    givesCheckmate,
    onlyGoodMove,
    tricky,
    opponentPrevDrop,
  });

  let classification = result.grade;
  let reason = result.reason;

  // Safety net: preserve old Miss when mate-in-one existed and move was bad.
  // classifyMoveV2 already handles missedMateInOne; keep explicit.
  if (forced) {
    classification = "Forced";
    reason = "forced";
  }

  // Book/Forced => 100 accuracy.
  const accuracy =
    forced || classification === "Book"
      ? 100
      : moveAccuracyPercent({
          playedBest: playedBest || isBestEquivalent,
          expectedLoss,
        });

  return {
    whiteWinBefore,
    whiteWinAfter,
    moverBefore,
    moverAfter,
    winRateLoss: winLoss,
    playedBest,
    isBestEquivalent,
    expectedLoss,
    classificationLoss: expectedLoss,
    accuracy,
    reason,
    pvGapWin,
    verified,
    engineNodes,
    classification,
    mateBeforeMover,
    mateAfterMover,
  };
}

function isMandatoryCandidate(entry) {
  if (!entry) return false;
  return entry.mateBefore !== entry.mateAfter || entry.mateInOne != null;
}

function selectVerificationEntries(analysis) {
  const list = Array.isArray(analysis) ? analysis : [];
  const mandatory = [];
  const ordinary = [];
  list.forEach((entry, index) => {
    if (!entry) return;
    if (isMandatoryCandidate(entry)) mandatory.push({ entry, index });
    if (entry.classification in VERIFY_SEVERITY) {
      ordinary.push({ entry, index });
    }
  });

  ordinary.sort((a, b) => {
    const rankA = VERIFY_SEVERITY[a.entry.classification];
    const rankB = VERIFY_SEVERITY[b.entry.classification];
    if (rankA !== rankB) return rankA - rankB;
    const lossA = Number.isFinite(a.entry.winRateLoss) ? a.entry.winRateLoss : 0;
    const lossB = Number.isFinite(b.entry.winRateLoss) ? b.entry.winRateLoss : 0;
    if (lossB !== lossA) return lossB - lossA;
    return a.index - b.index;
  });

  const chosen = new Map();
  for (const item of ordinary.slice(0, MAX_VERIFY_CANDIDATES)) {
    chosen.set(item.index, {
      ...item,
      mandatory: isMandatoryCandidate(item.entry),
    });
  }
  for (const item of mandatory) {
    if (chosen.has(item.index)) {
      chosen.get(item.index).mandatory = true;
    } else {
      chosen.set(item.index, { ...item, mandatory: true });
    }
  }
  return [...chosen.values()];
}

/*
 * Select up to 20 ordinary critical moves (severity order then win-rate loss)
 * plus every mandatory mate candidate (mate distance changed or mate in one),
 * even when that pushes the verify pass over 20. Returned entries are copies
 * carrying a `mandatory` boolean.
 */
export function selectVerificationCandidates(analysis) {
  return selectVerificationEntries(analysis).map(({ entry, mandatory }) => ({
    ...entry,
    mandatory,
  }));
}

function reconstructMove(entry) {
  try {
    const chess = new Chess(entry.fenBefore);
    const move = chess.move(entry.san);
    if (move) return move;
  } catch {
    // Fall through to a minimal move shape.
  }
  return {
    san: entry.san,
    color: entry.color,
    from: entry.from,
    to: entry.to,
    promotion: undefined,
    captured: null,
    piece: "p",
  };
}

function normaliseEvalAfter(evalAfter) {
  if (typeof evalAfter === "number") return { score: evalAfter, mate: null };
  return {
    score: Number.isFinite(evalAfter?.score) ? evalAfter.score : 0,
    mate: evalAfter?.mate ?? null,
  };
}

/*
 * Pure second-pass update helper. Given an entry plus verified search/eval
 * results, recompute evals, mate fields, best move, only-move gap, win-rate
 * loss, and classification. Brilliant/Great survive only when the verified
 * line still satisfies the classifier's conditions.
 */
export function reclassifyAfterVerification(
  entry,
  { searchBefore, evalAfter, sans, ply, book } = {}
) {
  const beforeScore = Number.isFinite(searchBefore?.score)
    ? searchBefore.score
    : 0;
  const beforeMate = searchBefore?.mate ?? null;
  const after = normaliseEvalAfter(evalAfter);
  const afterScore = after.score;
  const afterMate = after.mate;

  const isWhite = entry.color === "w";
  const bestMove = searchBefore?.bestMove ?? null;
  const playedBest =
    !!bestMove && bestMove.slice(0, 4) === `${entry.from}${entry.to}`;

  let sacrifice = false;
  if (playedBest) {
    try {
      sacrifice = isSacrifice(entry.fenAfter, entry.to);
    } catch {
      sacrifice = false;
    }
  }

  let givesCheckmate = false;
  try {
    givesCheckmate = new Chess(entry.fenAfter).isCheckmate();
  } catch {
    givesCheckmate = false;
  }

  let legalCount = Number.isFinite(entry.legalCount) ? entry.legalCount : null;
  if (legalCount == null) {
    try {
      legalCount = new Chess(entry.fenBefore).moves().length;
    } catch {
      legalCount = 0;
    }
  }
  const forced = legalCount === 1;
  const mateInOne = entry.mateInOne ?? null;
  const bookMove =
    typeof book === "boolean"
      ? book
      : Array.isArray(sans) && Number.isFinite(ply)
        ? isBookMove(sans, ply)
        : false;

  const before = {
    score: beforeScore,
    mate: beforeMate,
    second: searchBefore?.second ?? null,
  };
  const afterEval = { score: afterScore, mate: afterMate };
  const move = reconstructMove(entry);

  let givesCheck = false;
  try {
    const afterChess = new Chess(entry.fenAfter);
    givesCheck = !afterChess.isCheckmate() && afterChess.isCheck();
  } catch {
    givesCheck = false;
  }
  const provisionalExpectedLoss = forced
    ? 0
    : expectedPointsLoss(beforeScore, afterScore, isWhite, entry.rating ?? DEFAULT_RATING);
  const tricky = computeTricky({
    fenBefore: entry.fenBefore,
    fenAfter: entry.fenAfter,
    move,
    prevMove: null,
    givesCheck,
    givesCheckmate,
    sacrifice: playedBest && sacrifice,
    playedBest,
    isBestEquivalent: playedBest,
    expectedLoss: provisionalExpectedLoss,
  });

  const verdict = computeMoveVerdict({
    move,
    before,
    afterEval,
    isWhite,
    playedBest,
    forced,
    book: bookMove,
    sacrifice: playedBest && sacrifice,
    givesCheckmate,
    mateInOne,
    legalCount,
    rating: entry.rating ?? DEFAULT_RATING,
    plyIndex: Number.isFinite(ply) ? ply : (entry.moveNumber - 1) * 2 + (isWhite ? 0 : 1),
    verified: true,
    engineNodes: (entry.engineNodes ?? DEFAULT_FIRST_PASS_NODES) + DEFAULT_VERIFY_NODES,
    tricky,
    opponentPrevDrop: false,
  });

  return {
    ...entry,
    evalBefore: beforeScore,
    evalAfter: afterScore,
    mateBefore: beforeMate,
    mateAfter: afterMate,
    bestMove,
    secondMove: searchBefore?.second?.move ?? null,
    winRateLoss: verdict.winRateLoss,
    onlyMoveGap: verdict.pvGapWin ?? 0,
    legalCount,
    classification: verdict.classification,
    playedBest: verdict.playedBest,
    isBestEquivalent: verdict.isBestEquivalent,
    expectedLoss: verdict.expectedLoss,
    classificationLoss: verdict.classificationLoss,
    accuracy: verdict.accuracy,
    reason: verdict.reason,
    pvGapWin: verdict.pvGapWin,
    verified: true,
    engineNodes: verdict.engineNodes,
  };
}

export async function analyzeGame(client, pgn, options = {}, onProgress) {
  const opts = options && typeof options === "object" ? options : {};
  const kind = opts.kind ?? ((opts.depth ?? 0) >= 20 ? "deep" : "quick");
  const depth = opts.depth ?? (kind === "deep" ? 20 : 12);
  const firstPassNodes = opts.firstPassNodes ?? DEFAULT_FIRST_PASS_NODES;
  const verifyNodes = opts.verifyNodes ?? DEFAULT_VERIFY_NODES;
  const rating = opts.rating ?? DEFAULT_RATING;
  const signal = opts.signal;

  const chess = new Chess();
  try {
    chess.loadPgn(pgn);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "unreadable PGN";
    throw new Error(`Could not read PGN (${reason}).`);
  }
  const moves = chess.history({ verbose: true });
  if (moves.length === 0) {
    throw new Error("That PGN has no moves to analyse.");
  }
  const sans = moves.map((m) => m.san);

  const firstPassOptions =
    kind === "verified" ? { nodes: firstPassNodes } : { depth };
  const firstPassEngineNodes = kind === "verified" ? firstPassNodes : null;

  const game = new Chess();
  const analysis = [];
  let prevMove = null;
  let prevExpectedLoss = 0;
  let prevWasBigSwing = false;

  for (let i = 0; i < moves.length; i++) {
    checkAborted(signal);
    const move = moves[i];
    const fenBefore = game.fen();
    const legalCount = new Chess(fenBefore).moves().length;
    const forced = legalCount === 1;
    const mateInOne =
      !forced && legalCount <= 40 ? findMateInOne(fenBefore) : null;

    const report = await searchPosition(client, fenBefore, {
      ...firstPassOptions,
      multipv: 3,
      signal,
    });
    const before = {
      score: report.score,
      mate: report.mate,
      second: report.second ?? null,
    };

    game.move(move.san);
    const fenAfter = game.fen();
    const after = await evaluatePosition(client, fenAfter, {
      ...firstPassOptions,
      signal,
    });
    const afterEval = { score: after.score, mate: after.mate };

    const isWhite = move.color === "w";
    const bestMove = report.bestMove;
    const playedBest =
      !!bestMove && bestMove.slice(0, 4) === `${move.from}${move.to}`;
    const givesCheckmate = game.isCheckmate();
    const givesCheck = !givesCheckmate && game.isCheck();
    const sacrifice = playedBest && isSacrifice(fenAfter, move.to);

    // provisional expectedLoss for tricky heuristic
    const provisionalExpectedLoss = forced
      ? 0
      : expectedPointsLoss(before.score, afterEval.score, isWhite, rating);
    const provisionalBestOrEquiv = playedBest; // conservative; full equiv computed in verdict
    const tricky = computeTricky({
      fenBefore,
      fenAfter,
      move,
      prevMove,
      givesCheck,
      givesCheckmate,
      sacrifice,
      playedBest,
      isBestEquivalent: provisionalBestOrEquiv,
      expectedLoss: provisionalExpectedLoss,
    });
    const opponentPrevDrop = prevWasBigSwing;

    const verdict = computeMoveVerdict({
      move,
      before,
      afterEval,
      isWhite,
      playedBest,
      forced,
      book: isBookMove(sans, i),
      sacrifice,
      givesCheckmate,
      mateInOne,
      legalCount,
      rating,
      plyIndex: i,
      verified: false,
      engineNodes: firstPassEngineNodes,
      tricky,
      opponentPrevDrop,
    });

    analysis.push({
      moveNumber: Math.floor(i / 2) + 1,
      san: move.san,
      color: move.color,
      from: move.from,
      to: move.to,
      fenBefore,
      fenAfter,
      evalBefore: before.score,
      evalAfter: afterEval.score,
      bestMove,
      secondMove: report.second?.move ?? null,
      winRateLoss: verdict.winRateLoss,
      classification: verdict.classification,
      mateBefore: before.mate,
      mateAfter: afterEval.mate,
      mateInOne,
      legalCount,
      onlyMoveGap: verdict.pvGapWin ?? 0,
      // New additive fields
      playedBest: verdict.playedBest,
      isBestEquivalent: verdict.isBestEquivalent,
      expectedLoss: verdict.expectedLoss,
      classificationLoss: verdict.classificationLoss,
      accuracy: verdict.accuracy,
      reason: verdict.reason,
      pvGapWin: verdict.pvGapWin,
      verified: false,
      engineNodes: firstPassEngineNodes,
      rating,
    });

    // Opponent "big swing" for next move: EP loss >=10 or win% drop >=15.
    prevWasBigSwing = verdict.expectedLoss >= 10 || verdict.winRateLoss >= 15;
    prevExpectedLoss = verdict.expectedLoss;
    prevMove = move;
    onProgress?.({ stage: "scan", done: i + 1, total: moves.length });
  }

  checkAborted(signal);

  if (kind === "verified") {
    const candidates = selectVerificationEntries(analysis);
    if (candidates.length > 0) {
      const total = candidates.length * 2;
      let done = 0;
      for (const candidate of candidates) {
        checkAborted(signal);
        const index = candidate.index;
        const entry = analysis[index];

        const searchBefore = await searchPosition(client, entry.fenBefore, {
          nodes: verifyNodes,
          multipv: 3,
          signal,
        });
        done += 1;
        onProgress?.({ stage: "verify", done, total });

        checkAborted(signal);
        const evalAfter = await evaluatePosition(client, entry.fenAfter, {
          nodes: verifyNodes,
          signal,
        });
        done += 1;
        onProgress?.({ stage: "verify", done, total });

        analysis[index] = reclassifyAfterVerification(entry, {
          searchBefore,
          evalAfter,
          sans,
          ply: index,
          // book computed from sans/ply
        });
        // ensure engineNodes reflects first+verify
        analysis[index].engineNodes = firstPassNodes + verifyNodes;
        analysis[index].verified = true;
      }
    }
  }

  return analysis;
}
