/*
 * BlunderFix's own move classifier. Not claimed to reproduce Chess.com's
 * proprietary CAPS methodology, and it never fabricates Brilliant/Great
 * labels from a piece-sacrifice heuristic.
 *
 * Primary basis: expected-points (EP) loss from normalized White-perspective
 * evaluations, converted into the moving player's perspective. Centipawn loss
 * is kept as a secondary diagnostic. Forced mate, missed mate, lost win,
 * missed draw and already-lost positions are handled explicitly.
 */
import {
  normalizeEvalShape,
  moverEval,
  expectedPointsFromEval,
  expectedPointsLossFromEval,
  cpLossForMover,
} from "./evaluation.js";
import { moveAccuracyPercent } from "../services/grading.js";

export const MOVE_CLASSES = [
  "Best",
  "Excellent",
  "Good",
  "Inaccuracy",
  "Mistake",
  "Blunder",
  "Miss",
  "Forced",
  "Book",
];

export function uciOfMove(move) {
  if (!move) return "";
  const from = typeof move === "string" ? move.slice(0, 2) : move.from;
  const to = typeof move === "string" ? move.slice(2, 4) : move.to;
  const promotion = typeof move === "string" ? move.slice(4, 5) : move.promotion;
  return `${from ?? ""}${to ?? ""}${promotion ?? ""}`.toLowerCase();
}

export function sameUciMove(a, b) {
  const left = uciOfMove(a);
  const right = uciOfMove(b);
  return Boolean(left && right && left === right);
}

function gradeOrdinary(expectedLoss) {
  if (expectedLoss < 2) return ["Excellent", "excellent"];
  if (expectedLoss < 5) return ["Good", "good"];
  if (expectedLoss < 10) return ["Inaccuracy", "inaccuracy"];
  if (expectedLoss < 20) return ["Mistake", "mistake"];
  return ["Blunder", "blunder"];
}

function labelFor(classification, reason) {
  if (classification !== "Miss") return classification;
  if (reason === "missed-draw") return "Missed draw";
  if (reason === "missed-mate") return "Missed mate";
  if (reason === "missed-tactic" || reason === "missed-opportunity") {
    return "Missed chance";
  }
  return "Missed win";
}

/*
 * Classify one played move.
 *
 * Inputs:
 *   before, after  White-perspective evaluations ({ cp, mate })
 *   isWhite        whether the moving side is White
 *   playedMove     chess.js move or UCI string
 *   bestMove       engine bestmove in UCI (may be null)
 *   legalCount     number of legal moves in the position before the move
 *   isBook         opening-book flag
 *   isForced       optional explicit forced flag
 *   provisional    true when a search was budget-limited/incomplete
 *   opponentPrevDrop, missedTactic, engineDepth
 */
export function classifyMove(input = {}) {
  const before = normalizeEvalShape(input.before);
  const after = normalizeEvalShape(input.after);
  const isWhite = input.isWhite !== false;
  const playedUci = uciOfMove(input.playedMove);
  const bestUci =
    input.bestMove && input.bestMove !== "(none)" ? uciOfMove(input.bestMove) : "";
  const legalCount = Number.isFinite(Number(input.legalCount))
    ? Number(input.legalCount)
    : null;
  const forced =
    input.isForced === true || (legalCount !== null && legalCount === 1);
  const exactBest = Boolean(bestUci && playedUci && playedUci === bestUci);

  const beforeEpWhite = expectedPointsFromEval(before);
  const afterEpWhite = expectedPointsFromEval(after);
  const moverBeforeEp = isWhite ? beforeEpWhite : 100 - beforeEpWhite;
  const moverAfterEp = isWhite ? afterEpWhite : 100 - afterEpWhite;

  const beforeMover = moverEval(before, isWhite);
  const afterMover = moverEval(after, isWhite);
  const mateBeforeMover = beforeMover.mate;
  const mateAfterMover = afterMover.mate;

  const expectedLoss = forced
    ? 0
    : expectedPointsLossFromEval(before, after, isWhite);
  const winRateLoss = forced ? 0 : Math.max(0, moverBeforeEp - moverAfterEp);
  const cpLoss = forced ? 0 : cpLossForMover(before, after, isWhite);
  const alreadyLost = !forced && moverBeforeEp <= 15;

  const keptForcedMate =
    mateBeforeMover !== null &&
    mateBeforeMover > 0 &&
    mateAfterMover !== null &&
    mateAfterMover > 0;
  const sameMateDistanceKept =
    keptForcedMate && mateAfterMover <= mateBeforeMover;
  const nonMatingTie =
    before.mate === null &&
    after.mate === null &&
    Math.abs(afterMover.cp - beforeMover.cp) <= 10;
  const bestEquivalent =
    exactBest || sameMateDistanceKept || nonMatingTie;

  let classification;
  let reason;

  if (forced) {
    classification = "Forced";
    reason = "forced";
  } else if (mateBeforeMover !== null && mateBeforeMover > 0) {
    if (keptForcedMate) {
      if (exactBest || mateAfterMover <= mateBeforeMover) {
        classification = "Best";
        reason = exactBest ? "best" : "best-equivalent";
      } else {
        classification = "Excellent";
        reason = "excellent";
      }
    } else {
      classification = "Miss";
      reason = moverAfterEp >= 85 ? "lost-forced-mate" : "missed-mate";
    }
  } else if (mateAfterMover !== null && mateAfterMover > 0) {
    // Found a forced mate where none was seen before.
    classification = "Best";
    reason = exactBest ? "best" : "best-equivalent";
  } else if (bestEquivalent) {
    if (input.isBook === true && expectedLoss < 5) {
      classification = "Book";
      reason = "book";
    } else {
      classification = "Best";
      reason = exactBest ? "best" : "best-equivalent";
    }
  } else if (input.isBook === true && expectedLoss < 5) {
    classification = "Book";
    reason = "book";
  } else if (
    input.opponentPrevDrop === true &&
    expectedLoss >= 10 &&
    moverBeforeEp >= 70 &&
    moverAfterEp <= 55
  ) {
    classification = "Miss";
    reason = "missed-opportunity";
  } else if (
    expectedLoss >= 10 &&
    moverBeforeEp >= 80 &&
    moverAfterEp < 60
  ) {
    classification = "Miss";
    reason = "missed-win";
  } else if (
    // A roughly equal/drawn position is thrown into a lost one. Keep this
    // narrow: a slightly worse position collapsing is an ordinary blunder,
    // not a missed drawing chance. Allowing a forced mate is always a blunder.
    expectedLoss >= 20 &&
    moverBeforeEp >= 45 &&
    moverBeforeEp <= 55 &&
    moverAfterEp <= 15 &&
    (mateAfterMover === null || mateAfterMover >= 0)
  ) {
    classification = "Miss";
    reason = "missed-draw";
  } else if (input.missedTactic === true && expectedLoss >= 10) {
    classification = "Miss";
    reason = "missed-tactic";
  } else {
    [classification, reason] = gradeOrdinary(expectedLoss);
  }

  /*
   * Already-lost positions are evaluated against hopeless expectations: EP
   * loss saturates, so a continuation error must not be inflated into a fresh
   * game-losing Blunder/Mistake. Exact best moves still read Best.
   */
  if (alreadyLost && (classification === "Blunder" || classification === "Mistake")) {
    classification = "Inaccuracy";
    reason = "already-lost";
  }

  /*
   * Confidence guard: a shallow/provisional or incomplete search must not
   * turn a moderate swing into a definitive blunder. Deep critical passes
   * clear provisional and can promote the verdict.
   */
  const shallow =
    input.provisional === true ||
    (Number.isFinite(Number(input.engineDepth)) &&
      Number(input.engineDepth) > 0 &&
      Number(input.engineDepth) < 6);
  if (shallow && classification === "Blunder" && expectedLoss < 35) {
    classification = expectedLoss < 18 ? "Inaccuracy" : "Mistake";
    reason = classification === "Mistake" ? "mistake" : "inaccuracy";
  }

  const accuracy =
    forced || classification === "Book"
      ? 100
      : moveAccuracyPercent({
          playedBest: exactBest || bestEquivalent,
          expectedLoss,
        });

  return {
    classification,
    label: labelFor(classification, reason),
    reason,
    expectedLoss,
    accuracyLoss: expectedLoss,
    winRateLoss,
    cpLoss,
    cpLossSecondary: cpLoss,
    classificationBasis: "expectedPoints",
    accuracy,
    playedBest: exactBest,
    isBestEquivalent: bestEquivalent && !exactBest,
    isBestOrEquivalent: bestEquivalent,
    mateBefore: before.mate,
    mateAfter: after.mate,
    mateBeforeMover,
    mateAfterMover,
    moverBeforeEp,
    moverAfterEp,
    alreadyLost,
    provisional: Boolean(input.provisional),
    verified: input.verified === true,
  };
}
