// Pure per-game metrics: accuracy, ACPL, phase split, and rough rating.
// Evaluations are White-perspective centipawns from analyzer.js.
import { accuracyFromLoss } from "./grading.js";

export function clamp(x, min, max) {
  return Math.min(max, Math.max(min, x));
}

export function roundTo10(x) {
  const rounded = Math.round(x / 10) * 10;
  return rounded === 0 ? 0 : rounded;
}

/*
 * Exponential accuracy curve. Zero loss is effectively 100%; large losses
 * approach 0 and are clamped.
 */
export function moveAccuracy(loss) {
  if (loss <= 0) return 100;
  return clamp(103.1668 * Math.exp(-0.04354 * loss) - 3.1669, 0, 100);
}

/* White-perspective centipawn eval to White win-rate percentage. */
export function cpToWinRate(cp) {
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
}

export function classifyMove(winRateLoss, isBest = false) {
  if (isBest) return "Best";
  if (winRateLoss <= 1.5) return "Excellent";
  if (winRateLoss <= 4) return "Good";
  if (winRateLoss <= 9) return "Inaccuracy";
  if (winRateLoss <= 18) return "Mistake";
  return "Blunder";
}

/*
 * Rough single-game rating estimate. This is a heuristic only, not a real
 * rating calculation: 400 + 18*accuracy - 7*acpl, clamped to 300..2800 and
 * rounded to the nearest 10.
 */
export function estimateRating(accuracy, acpl, playerRating = null) {
  if (accuracy == null || acpl == null) return null;
  const base = 400 + 18 * accuracy - 7 * acpl;
  if (Number.isFinite(Number(playerRating)) && Number(playerRating) > 0) {
    const anchor = Number(playerRating);
    const adj = clamp(base - anchor, -600, 600);
    return roundTo10(clamp(anchor + adj, 300, 2800));
  }
  return roundTo10(clamp(base, 300, 2800));
}

const MATERIAL_VALUE = { n: 3, b: 3, r: 5, q: 9 };

/* Total non-king, non-pawn material points for both sides: n/b=3, r=5, q=9. */
export function materialPoints(fen) {
  if (typeof fen !== "string") return 0;
  const board = fen.split(" ")[0];
  let total = 0;
  for (const ch of board) {
    const value = MATERIAL_VALUE[ch.toLowerCase()];
    if (value) total += value;
  }
  return total;
}

/*
 * Opening takes precedence for plies 0..19 (moves 1-20). After that, the
 * endgame starts from the first position with <= 13 material points; the
 * remaining plies are middlegame.
 */
export function classifyPhase(analysis, plyIndex) {
  if (plyIndex < 20) return "opening";
  const fenBefore = analysis?.[plyIndex]?.fenBefore;
  return materialPoints(fenBefore) <= 13 ? "endgame" : "middlegame";
}

const PHASES = ["opening", "middlegame", "endgame"];
const EVAL_CP_CLAMP = 1000;
const MAX_CP_LOSS = 1000;

function emptySideAccumulator() {
  return {
    moves: 0,
    accuracySum: 0,
    cpLossSum: 0,
    phases: Object.fromEntries(
      PHASES.map((phase) => [
        phase,
        { moves: 0, accuracySum: 0, cpLossSum: 0 },
      ]),
    ),
  };
}

function finalisePhase(phaseAcc) {
  if (phaseAcc.moves === 0) {
    return { moves: 0, accuracy: null, acpl: null };
  }
  return {
    moves: phaseAcc.moves,
    accuracy: phaseAcc.accuracySum / phaseAcc.moves,
    acpl: phaseAcc.cpLossSum / phaseAcc.moves,
  };
}

function finaliseSide(acc) {
  const moves = acc.moves;
  const accuracy = moves > 0 ? acc.accuracySum / moves : null;
  const acpl = moves > 0 ? acc.cpLossSum / moves : null;
  const phases = Object.fromEntries(
    PHASES.map((phase) => [phase, finalisePhase(acc.phases[phase])]),
  );
  return {
    moves,
    accuracy,
    acpl,
    phases,
    estRating: moves >= 6 ? estimateRating(accuracy, acpl) : null,
  };
}

function moveAccuracyFallback(move, side, evalBeforeCp, evalAfterCp) {
  const whiteBefore = cpToWinRate(evalBeforeCp);
  const whiteAfter = cpToWinRate(evalAfterCp);
  const moverBefore = side === "w" ? whiteBefore : 100 - whiteBefore;
  const moverAfter = side === "w" ? whiteAfter : 100 - whiteAfter;
  return moveAccuracy(Math.max(0, moverBefore - moverAfter));
}

export function computeGameMetrics(analysis) {
  const entries = Array.isArray(analysis) ? analysis : [];
  const sides = { w: emptySideAccumulator(), b: emptySideAccumulator() };

  entries.forEach((move, plyIndex) => {
    if (!move || (move.color !== "w" && move.color !== "b")) return;
    if (move.classification === "Forced") return; // exclude forced from accuracy/ACPL
    const side = move.color;

    const evalBeforeCp = clamp(
      Number.isFinite(move.evalBefore) ? move.evalBefore : 0,
      -EVAL_CP_CLAMP,
      EVAL_CP_CLAMP,
    );
    const evalAfterCp = clamp(
      Number.isFinite(move.evalAfter) ? move.evalAfter : 0,
      -EVAL_CP_CLAMP,
      EVAL_CP_CLAMP,
    );
    const moverBefore = side === "w" ? evalBeforeCp : -evalBeforeCp;
    const moverAfter = side === "w" ? evalAfterCp : -evalAfterCp;
    const cpLoss = Math.min(
      MAX_CP_LOSS,
      Math.max(0, moverBefore - moverAfter),
    );

    let accuracy = null;
    if (Number.isFinite(move.accuracy)) {
      accuracy = clamp(move.accuracy, 0, 100);
    } else {
      const epLoss = Number.isFinite(move.expectedLoss)
        ? move.expectedLoss
        : Number.isFinite(move.classificationLoss)
          ? move.classificationLoss
          : null;
      if (epLoss != null) {
        accuracy = accuracyFromLoss(epLoss);
      } else if (Number.isFinite(move.winRateLoss)) {
        // Legacy fallback (win% loss -> old curve).
        accuracy = moveAccuracy(Math.max(0, move.winRateLoss));
      } else {
        accuracy = moveAccuracyFallback(move, side, evalBeforeCp, evalAfterCp);
      }
    }

    const phase = classifyPhase(entries, plyIndex);
    const sideAcc = sides[side];
    const phaseAcc = sideAcc.phases[phase];

    sideAcc.moves += 1;
    sideAcc.accuracySum += accuracy;
    sideAcc.cpLossSum += cpLoss;
    phaseAcc.moves += 1;
    phaseAcc.accuracySum += accuracy;
    phaseAcc.cpLossSum += cpLoss;
  });

  return {
    bySide: {
      w: finaliseSide(sides.w),
      b: finaliseSide(sides.b),
    },
  };
}
