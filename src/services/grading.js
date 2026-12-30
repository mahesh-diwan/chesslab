/**
 * Approximation of Chess.com/CAPS2-style signals; not exact parity.
 * Pure grading helpers: expected-points (EP) loss + accuracy curve.
 */

const K = 0.00368208;
const EP_CLAMP_CP = 1500;
const MATE_SENTINEL_CP = 90000;
const DEFAULT_RATING = 1500;

function clamp(x, min, max) {
  return Math.min(max, Math.max(min, x));
}

function normalizeRating(rating) {
  return Number.isFinite(rating) && rating > 0 ? rating : DEFAULT_RATING;
}

function normalizeCpForEp(cp) {
  if (Number.isNaN(cp)) return { cp: 0, mate: null };
  if (cp === Infinity || cp >= MATE_SENTINEL_CP) return { cp: EP_CLAMP_CP, mate: 1 };
  if (cp === -Infinity || cp <= -MATE_SENTINEL_CP) return { cp: -EP_CLAMP_CP, mate: -1 };
  if (!Number.isFinite(cp)) return { cp: 0, mate: null };
  return { cp: clamp(cp, -EP_CLAMP_CP, EP_CLAMP_CP), mate: null };
}

/* White-perspective win/expected-points percent (0..100). */
export function winPercent(cp) {
  const norm = normalizeCpForEp(cp);
  if (norm.mate === 1) return 100;
  if (norm.mate === -1) return 0;
  return 50 + 50 * (2 / (1 + Math.exp(-K * norm.cp)) - 1);
}

function epK(rating) {
  // Mild approximation: lower rated => flatter curve (bigger eval swing needed for same EP).
  // Not Chess.com exact.
  const r = normalizeRating(rating);
  return K * clamp(r / 1500, 0.75, 1.25);
}

/*
 * White-perspective expected points (0..100).
 * (Caller converts to mover perspective: black = 100 - whiteEP.)
 * Rating-aware mild K scaling; default 1500 matches base curve.
 */
export function expectedPoints(cp, rating = DEFAULT_RATING) {
  const norm = normalizeCpForEp(cp);
  if (norm.mate === 1) return 100;
  if (norm.mate === -1) return 0;
  const k = epK(rating);
  return 50 + 50 * (2 / (1 + Math.exp(-k * norm.cp)) - 1);
}

function moverExpectedPoints(cp, isWhite, rating) {
  const whiteEp = expectedPoints(cp, rating);
  return isWhite ? whiteEp : 100 - whiteEp;
}

/* Mover-perspective expected-points loss (>=0). */
export function expectedPointsLoss(
  evalBeforeCp,
  evalAfterCp,
  isWhite,
  rating = DEFAULT_RATING,
) {
  const safeRating = normalizeRating(rating);
  const before = moverExpectedPoints(evalBeforeCp, isWhite, safeRating);
  const after = moverExpectedPoints(evalAfterCp, isWhite, safeRating);
  return Math.max(0, before - after);
}

/* ChessGrader-style accuracy from expected-points loss. */
export function accuracyFromLoss(loss) {
  if (!Number.isFinite(loss) || loss <= 0) return 100;
  return clamp(100 - 7.2 * (loss ** 1.75), 0, 100);
}

/*
 * Per-move accuracy percent (0..100).
 * Book/Forced handled by caller. playedBest => 100.
 */
export function moveAccuracyPercent({
  playedBest = false,
  expectedLoss,
} = {}) {
  if (playedBest) return 100;
  if (!Number.isFinite(expectedLoss)) return 0;
  return accuracyFromLoss(expectedLoss);
}

function finite(n) {
  return Number.isFinite(n);
}

function ordinaryGrade(expectedLoss) {
  if (expectedLoss < 2) return "Excellent";
  if (expectedLoss < 5) return "Good";
  if (expectedLoss < 10) return "Inaccuracy";
  if (expectedLoss < 20) return "Mistake";
  return "Blunder";
}

function computeExpectedLoss(input) {
  if (finite(input.expectedLoss)) return Math.max(0, input.expectedLoss);
  if (finite(input.winBefore) && finite(input.winAfter)) {
    // Fallback: win% delta (mover perspective), same 0..100 scale as EP.
    return Math.max(0, input.winBefore - input.winAfter);
  }
  return 0;
}

function moverCpBefore(input) {
  if (finite(input.moverCpBefore)) return input.moverCpBefore;
  if (finite(input.cpBefore) && typeof input.isWhite === "boolean") {
    return input.isWhite ? input.cpBefore : -input.cpBefore;
  }
  return finite(input.cpBefore) ? input.cpBefore : null;
}

function moverCpAfter(input) {
  if (finite(input.moverCpAfter)) return input.moverCpAfter;
  if (finite(input.cpAfter) && typeof input.isWhite === "boolean") {
    return input.isWhite ? input.cpAfter : -input.cpAfter;
  }
  return finite(input.cpAfter) ? input.cpAfter : null;
}

function sameMateDistanceKept(input) {
  return (
    finite(input.mateBefore) &&
    input.mateBefore > 0 &&
    finite(input.mateAfter) &&
    input.mateAfter === input.mateBefore
  );
}

function nonMatingTieWithin10cp(input) {
  if (input.mateBefore != null || input.mateAfter != null) return false;
  const cpAfter = moverCpAfter(input);
  const second = finite(input.secondEvalCp)
    ? (typeof input.isWhite === "boolean" && !finite(input.moverSecondEvalCp)
        ? (input.isWhite ? input.secondEvalCp : -input.secondEvalCp)
        : input.secondEvalCp)
    : (finite(input.moverSecondEvalCp) ? input.moverSecondEvalCp : null);
  // Prefer explicit mover-perspective second eval when provided.
  const secondMover = finite(input.moverSecondEvalCp) ? input.moverSecondEvalCp : second;
  if (!finite(cpAfter) || !finite(secondMover)) return false;
  return Math.abs(cpAfter - secondMover) <= 10;
}

function isBestEquivalent(input) {
  if (input.isBestEquivalent === true) return true;
  return sameMateDistanceKept(input) || nonMatingTieWithin10cp(input);
}

function missedMateInOne(input) {
  if (input.givesCheckmate === true) return false;
  if (input.missedMateInOne === true) return true;
  if (input.mateInOnePlayed === false) return true;
  if (input.mateInOne != null && input.playedBest === false && input.isBestEquivalent !== true) return true;
  return false;
}

function lostForcedMateButStillWinning(input) {
  const hadMate = finite(input.mateBefore) && input.mateBefore > 0;
  // undefined means unknown; only explicit null means "known no mate now".
  const noMateNow = input.mateAfter === null;
  const stillWinning =
    (finite(input.winAfter) && input.winAfter >= 90) ||
    (finite(moverCpAfter(input)) && moverCpAfter(input) >= 500);
  return hadMate && noMateNow && stillWinning;
}

function isBrilliant(input, bestOrEquiv) {
  if (!bestOrEquiv) return false;
  if (input.verified !== true) return false; // keep safe; no rating<1200 bypass
  if (input.sacrifice !== true) return false;
  const cpB = moverCpBefore(input);
  const notAlreadyWinning =
    (finite(input.winBefore) ? input.winBefore <= 90 : true) &&
    (finite(cpB) ? cpB < 700 : true);
  if (!notAlreadyWinning) return false;
  // "Not completely winning even if hadn't found move" covered by winBefore guard above.
  const sound =
    (finite(input.winAfter) && input.winAfter >= 50) ||
    (finite(input.mateAfter) ? input.mateAfter >= 0 : input.mateAfter === 0);
  return sound;
}

function isGreat(input, bestOrEquiv) {
  if (!bestOrEquiv) return false;
  if (
    finite(input.pvGapWin) &&
    input.pvGapWin >= 18 &&
    (finite(input.winBefore) ? input.winBefore < 90 : true)
  ) {
    return { great: true, reason: "great-only-move" };
  }
  if (input.punish === true) return { great: true, reason: "great-punish" };
  if (
    input.opponentPrevDrop === true &&
    (finite(input.winBefore) ? input.winBefore < 60 : true) &&
    (finite(input.winAfter) ? input.winAfter >= 75 : false)
  ) {
    return { great: true, reason: "great-punish" };
  }
  // Outcome-swing Great: losing->equal or equal->winning (played best/equivalent).
  if (finite(input.winBefore) && finite(input.winAfter)) {
    const losingToEqual = input.winBefore <= 35 && input.winAfter >= 45 && input.winAfter < 70;
    const equalToWinning = input.winBefore >= 45 && input.winBefore <= 55 && input.winAfter >= 70;
    if (losingToEqual || equalToWinning) {
      return { great: true, reason: "great-swing" };
    }
  }
  if (
    input.onlyGoodMove === true &&
    (finite(input.winBefore) ? input.winBefore < 95 : true)
  ) {
    return { great: true, reason: "great-only-move" };
  }
  return { great: false, reason: null };
}

/*
 * Chess.com/ChessGrader-style move classification with reason codes.
 * Approximation; not exact Chess.com parity. Deterministic pure function.
 */
export function classifyMoveV2(input = {}) {
  const expectedLoss = computeExpectedLoss(input);
  const best = input.playedBest === true;
  const bestOrEquiv = best || isBestEquivalent(input);

  const out = (grade, reason) => ({
    grade,
    reason,
    expectedLoss,
    accuracyLoss: expectedLoss,
  });

  // Forced first.
  if (input.isForced === true || input.legalMoves === 1) {
    return out("Forced", "forced");
  }

  // Missed mate / lost forced mate (safety-critical).
  if (missedMateInOne(input)) {
    return out("Miss", "missed-mate");
  }
  if (lostForcedMateButStillWinning(input)) {
    return out("Miss", "lost-forced-mate");
  }

  // Book before ordinary bad labels (only low-loss).
  if (input.isBook === true && expectedLoss < 5) {
    return out("Book", "book");
  }

  // Brilliant / Great (best or best-equivalent only).
  if (isBrilliant(input, bestOrEquiv)) {
    return out("Brilliant", "brilliant");
  }
  const great = isGreat(input, bestOrEquiv);
  if (great.great) {
    return out("Great", great.reason);
  }

  if (bestOrEquiv) {
    return out("Best", best ? "best" : "best-equivalent");
  }

  // Meaningful-miss cases.
  if (input.missedTactic === true && expectedLoss >= 10) {
    return out("Miss", "missed-tactic");
  }
  if (input.opponentPrevDrop === true && expectedLoss >= 10) {
    return out("Miss", "missed-opportunity");
  }
  // Gave back winning position after opponent blunder.
  if (
    input.opponentPrevDrop === true &&
    finite(input.winBefore) &&
    finite(input.winAfter) &&
    input.winBefore >= 70 &&
    input.winAfter <= 55
  ) {
    return out("Miss", "missed-opportunity");
  }

  // Tricky (approx): Good/Inaccuracy that sets a hard tactical problem.
  if (input.tricky === true) {
    const band = ordinaryGrade(expectedLoss);
    if (band === "Good" || band === "Inaccuracy") {
      return out("Tricky", "tricky");
    }
  }

  // Ordinary EP bands.
  const grade = ordinaryGrade(expectedLoss);
  const reasonMap = {
    Excellent: "excellent",
    Good: "good",
    Inaccuracy: "inaccuracy",
    Mistake: "mistake",
    Blunder: "blunder",
  };
  return out(grade, reasonMap[grade]);
}
