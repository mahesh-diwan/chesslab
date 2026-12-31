/*
 * Game-review analysis pipeline.
 *
 * Quick Review: Lite engine, every position, time-based MultiPV 1, no deep pass.
 * Full Review: Full engine, time-based initial pass + deep re-analysis of
 * selected critical positions (MultiPV 2 for alternatives on critical moves).
 * Every stored evaluation is White-perspective; mate stays separate from cp.
 */
import { Chess } from "chess.js";
import { searchPosition } from "./search.js";
import { classifyMove } from "./moveClassifier.js";
import {
  canonicalFenKey,
  expectedPointsFromEval,
  normalizeEvalShape,
  sideToMove,
  terminalEval,
} from "./evaluation.js";
import { OPENING_LINES } from "../services/openings.js";

export const REVIEW_CONFIGS = {
  quick: {
    mode: "quick",
    engine: "quick",
    initialMovetimeMs: 180,
    criticalMovetimeMs: 0,
    criticalMultiPV: 0,
    maxCritical: 0,
    totalBudgetMs: 120000,
    minMovetimeMs: 60,
    multiPV: 1,
  },
  full: {
    mode: "full",
    engine: "full",
    initialMovetimeMs: 250,
    criticalMovetimeMs: 900,
    criticalMultiPV: 2,
    maxCritical: 16,
    totalBudgetMs: 180000,
    minMovetimeMs: 60,
    multiPV: 1,
  },
};

const MAX_BOOK_PLIES = 24;
const PIECE_VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };

function makeAbortError() {
  const error = new Error("Analysis aborted.");
  error.name = "AbortError";
  return error;
}

function checkAborted(signal) {
  if (signal?.aborted) throw makeAbortError();
}

function nowMs() {
  return typeof performance !== "undefined" && performance.now
    ? performance.now()
    : Date.now();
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

function findMateInOne(fen) {
  try {
    const chess = new Chess(fen);
    for (const move of chess.moves({ verbose: true })) {
      const next = new Chess(fen);
      next.move(move.san);
      if (next.isCheckmate()) return move.san;
    }
  } catch {
    // Invalid or terminal position.
  }
  return null;
}

function looksLikeSacrifice(fenAfter, move) {
  if (!move || move.piece === "k") return false;
  try {
    const chess = new Chess(fenAfter);
    const moved = chess.get(move.to);
    if (!moved) return false;
    const attackers = chess.attackers(move.to, chess.turn());
    if (!attackers.length) return false;
    const cheapest = Math.min(
      ...attackers.map((sq) => PIECE_VALUE[chess.get(sq)?.type] ?? 1)
    );
    return cheapest < (PIECE_VALUE[moved.type] ?? 1);
  } catch {
    return false;
  }
}

function terminalFor(fen) {
  try {
    const chess = new Chess(fen);
    if (chess.isCheckmate()) {
      return {
        terminal: true,
        eval: terminalEval({ isCheckmate: true, turn: chess.turn() }),
      };
    }
    if (
      chess.isStalemate() ||
      chess.isInsufficientMaterial() ||
      chess.isThreefoldRepetition()
    ) {
      return {
        terminal: true,
        eval: terminalEval({ isStalemate: true, turn: chess.turn() }),
      };
    }
  } catch {
    // Fall through to normal search.
  }
  return { terminal: false, eval: null };
}

function buildPositions(pgn) {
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
  const game = new Chess();
  const positions = [
    { ply: 0, fen: game.fen(), sideToMove: sideToMove(game.fen()) },
  ];
  for (let i = 0; i < moves.length; i++) {
    game.move(moves[i].san);
    const fen = game.fen();
    positions.push({ ply: i + 1, fen, sideToMove: sideToMove(fen) });
  }
  return { moves, positions, sans: moves.map((m) => m.san) };
}

function pvGapForPosition(fen, report) {
  const second = report?.second;
  if (!second) return 0;
  const side = sideToMove(fen);
  const top = normalizeEvalShape({ cp: report.score, mate: report.mate });
  const alt = normalizeEvalShape({ cp: second.score, mate: second.mate });
  const topWhite = expectedPointsFromEval(top);
  const altWhite = expectedPointsFromEval(alt);
  const topMover = side === "w" ? topWhite : 100 - topWhite;
  const altMover = side === "w" ? altWhite : 100 - altWhite;
  return Math.max(0, topMover - altMover);
}

function serializePosition(position) {
  return {
    fen: position.fen,
    ply: position.ply,
    sideToMove: position.sideToMove,
    eval: { cp: position.eval.cp, mate: position.eval.mate },
    evalCp: position.eval.cp,
    mate: position.eval.mate,
    available: position.available !== false,
    incomplete: Boolean(position.incomplete),
    bestMove: position.bestMove,
    pv: position.pv,
    pvTokens: position.pvTokens ? [...position.pvTokens] : [],
    second: position.second ? { ...position.second } : null,
    secondMove: position.secondMove ?? null,
    pvGapWin: position.pvGapWin ?? 0,
    depth: position.depth,
    seldepth: position.seldepth,
    nodes: position.nodes,
    nps: position.nps,
    durationMs: position.durationMs,
    engineType: position.engineType,
    provisional: position.provisional,
    cached: position.cached,
    terminal: position.terminal,
  };
}

function positionFromReport(base, report, { engineType, provisional = false } = {}) {
  const ev = normalizeEvalShape({ cp: report?.score, mate: report?.mate });
  const incomplete = Boolean(report?.incomplete || report?.available === false);
  // Only trust `second` from this report. Reusing base.second would leak a
  // stale alternative line into a freshly re-analysed position.
  const second = report?.second ?? null;
  const pvTokens = report?.pvTokens ?? (report?.pv ? String(report.pv).trim().split(/\s+/) : []);
  return {
    ...base,
    eval: ev,
    available: !incomplete,
    incomplete,
    bestMove: report?.bestMove ?? null,
    pv: report?.pv ?? report?.pvString ?? "",
    pvTokens,
    second: second ? { ...second } : null,
    secondMove: second?.move ?? null,
    pvGapWin: pvGapForPosition(base.fen, {
      score: ev.cp,
      mate: ev.mate,
      second,
    }),
    depth: report?.depth ?? null,
    seldepth: report?.seldepth ?? null,
    nodes: report?.nodes ?? null,
    nps: report?.nps ?? null,
    durationMs: Number.isFinite(report?.searchDurationMs)
      ? report.searchDurationMs
      : Number.isFinite(report?.timeMs)
        ? report.timeMs
        : 0,
    engineType: report?.engineType ?? engineType,
    provisional: Boolean(provisional || report?.provisional || incomplete),
    cached: Boolean(report?.fromCache),
    terminal: false,
  };
}

function moveMetadata(moves, sans, positions) {
  return moves.map((move, index) => {
    const fenBefore = positions[index].fen;
    const fenAfter = positions[index + 1].fen;
    let legalCount = 0;
    try {
      legalCount = new Chess(fenBefore).moves().length;
    } catch {
      legalCount = 0;
    }
    let givesCheck = false;
    let givesCheckmate = false;
    try {
      const after = new Chess(fenAfter);
      givesCheckmate = after.isCheckmate();
      givesCheck = !givesCheckmate && after.isCheck();
    } catch {
      // Keep defaults.
    }
    const forced = legalCount === 1;
    return {
      move,
      legalCount,
      forced,
      isBook: isBookMove(sans, index),
      mateInOne: forced || legalCount > 40 ? null : findMateInOne(fenBefore),
      givesCheck,
      givesCheckmate,
      sacrifice: looksLikeSacrifice(fenAfter, move),
    };
  });
}

function buildEntry(index, meta, positions, options = {}) {
  const beforePos = positions[index];
  const afterPos = positions[index + 1];
  const before = beforePos.eval;
  const after = afterPos.eval;
  const { move } = meta;
  const secondMove =
    options.secondMove ?? beforePos.secondMove ?? beforePos.second?.move ?? null;
  const pvGap =
    options.pvGapWin ?? beforePos.pvGapWin ?? 0;
  const provisional =
    Boolean(beforePos.provisional || afterPos.provisional) ||
    options.provisional === true;
  const verdict = classifyMove({
    before,
    after,
    isWhite: move.color === "w",
    playedMove: move,
    bestMove: beforePos.bestMove,
    legalCount: meta.legalCount,
    isBook: meta.isBook,
    isForced: meta.forced,
    verified: options.verified === true,
    provisional,
    engineDepth:
      Number.isFinite(beforePos.depth) && Number.isFinite(afterPos.depth)
        ? Math.min(beforePos.depth, afterPos.depth)
        : beforePos.depth ?? afterPos.depth,
    opponentPrevDrop: options.opponentPrevDrop === true,
  });

  return {
    moveNumber: Math.floor(index / 2) + 1,
    san: move.san,
    color: move.color,
    from: move.from,
    to: move.to,
    promotion: move.promotion,
    captured: move.captured ?? null,
    fenBefore: beforePos.fen,
    fenAfter: afterPos.fen,
    evalBefore: before.cp,
    evalAfter: after.cp,
    mateBefore: before.mate,
    mateAfter: after.mate,
    bestMove: beforePos.bestMove,
    secondMove,
    pv: beforePos.pv,
    pvTokens: beforePos.pvTokens ? [...beforePos.pvTokens] : [],
    depth: beforePos.depth,
    seldepth: beforePos.seldepth,
    nodes: beforePos.nodes,
    nps: beforePos.nps,
    durationMs: beforePos.durationMs,
    engineType: beforePos.engineType,
    engineNodes: beforePos.nodes,
    positionBefore: serializePosition(beforePos),
    positionAfter: serializePosition(afterPos),
    winRateLoss: verdict.winRateLoss,
    classification: verdict.classification,
    label: verdict.label,
    mateBeforeMover: verdict.mateBeforeMover,
    mateAfterMover: verdict.mateAfterMover,
    mateInOne: meta.mateInOne,
    legalCount: meta.legalCount,
    onlyMoveGap: pvGap,
    playedBest: verdict.playedBest,
    isBestEquivalent: verdict.isBestEquivalent,
    expectedLoss: verdict.expectedLoss,
    classificationLoss: verdict.expectedLoss,
    cpLoss: verdict.cpLoss,
    cpLossSecondary: verdict.cpLoss,
    classificationBasis: verdict.classificationBasis,
    accuracy: verdict.accuracy,
    reason: verdict.reason,
    pvGapWin: pvGap,
    verified: Boolean(options.verified),
    provisional: Boolean(verdict.provisional),
    critical: Boolean(options.critical),
    criticalReasons: options.criticalReasons ? [...options.criticalReasons] : [],
    alreadyLost: verdict.alreadyLost,
    rating: options.rating ?? 1500,
  };
}

function criticalReasonsFor(entry, meta) {
  const reasons = [];
  const evalSwing = Math.abs((entry.evalAfter ?? 0) - (entry.evalBefore ?? 0));
  if (entry.classification === "Blunder") reasons.push("potential-blunder");
  if (entry.classification === "Mistake") reasons.push("potential-mistake");
  if (entry.classification === "Miss") reasons.push("missed-win");
  if (entry.mateBefore !== null || entry.mateAfter !== null) reasons.push("mate-change");
  if (entry.mateBefore !== null && entry.mateAfter === null) reasons.push("forced-mate-lost");
  if (entry.expectedLoss >= 5) reasons.push("expected-points-loss");
  if (evalSwing >= 120) reasons.push("evaluation-swing");
  if (meta.move.captured || meta.move.promotion) reasons.push("tactical-capture-or-promotion");
  if (meta.sacrifice) reasons.push("sacrifice");
  if (meta.givesCheck || meta.givesCheckmate) reasons.push("checking-move");
  if (entry.provisional || entry.positionBefore?.incomplete) {
    reasons.push("insufficient-confidence");
  }
  if (!entry.playedBest && entry.bestMove && entry.classification === "Inaccuracy") {
    reasons.push("inaccuracy");
  }
  return reasons;
}

function criticalPriority(entry, reasons) {
  let score = 0;
  if (entry.classification === "Blunder") score += 100;
  if (entry.classification === "Miss") score += 90;
  if (entry.classification === "Mistake") score += 70;
  if (entry.classification === "Inaccuracy") score += 30;
  if (reasons.includes("forced-mate-lost") || reasons.includes("mate-change")) score += 80;
  if (reasons.includes("sacrifice")) score += 25;
  if (reasons.includes("tactical-capture-or-promotion")) score += 15;
  if (reasons.includes("insufficient-confidence")) score += 20;
  score += Math.min(50, Number(entry.expectedLoss) || 0);
  return score;
}

function selectCritical(entries, metas, maxCritical) {
  if (maxCritical <= 0) return [];
  const candidates = [];
  entries.forEach((entry, index) => {
    const reasons = criticalReasonsFor(entry, metas[index]);
    if (reasons.length === 0) return;
    candidates.push({
      index,
      reasons,
      priority: criticalPriority(entry, reasons),
    });
  });
  candidates.sort((a, b) => b.priority - a.priority || a.index - b.index);
  return candidates.slice(0, maxCritical);
}

async function acquireEngine(engineManager, requestedKind, opts) {
  if (
    engineManager &&
    typeof engineManager.ensureWithFallback === "function" &&
    typeof engineManager.clientFor === "function"
  ) {
    const result = await engineManager.ensureWithFallback(requestedKind, {
      onProgress: opts.onProgress,
      signal: opts.signal,
      allowFallback: requestedKind === "full",
    });
    return {
      client: engineManager.clientFor(result.kind),
      actualKind: result.kind,
      requestedKind,
      fallback: Boolean(result.fallback),
      warning: result.warning ?? null,
      info: result.info ?? null,
    };
  }
  return {
    client: engineManager,
    actualKind: requestedKind,
    requestedKind,
    fallback: false,
    warning: null,
    info: null,
  };
}

function reportKey(engineType, fen, { movetime, multipv, qualityType = "movetime" }) {
  return `${engineType}|${multipv}|${qualityType}:${movetime}|${canonicalFenKey(fen)}`;
}

function cloneReport(report) {
  if (!report) return report;
  return {
    ...report,
    pvTokens: Array.isArray(report.pvTokens) ? [...report.pvTokens] : [],
    lines: Array.isArray(report.lines)
      ? report.lines.map((line) => ({
          ...line,
          pv: Array.isArray(line.pv) ? [...line.pv] : [],
        }))
      : [],
    second: report.second ? { ...report.second } : null,
  };
}

export async function analyzeReviewGame(
  engineManager,
  pgn,
  options = {},
  onProgress
) {
  const opts = options && typeof options === "object" ? options : {};
  const requestedKind =
    opts.kind === "full" || opts.mode === "full" ? "full" : "quick";
  const signal = opts.signal;
  checkAborted(signal);
  const startedAt = nowMs();

  const { moves, positions: rawPositions, sans } = buildPositions(pgn);
  const metas = moveMetadata(moves, sans, rawPositions);

  let fallbackWarning = null;
  const progress = (event) => {
    if (!onProgress) return;
    if (event?.stage === "fallback") fallbackWarning = event.message ?? null;
    onProgress(event);
  };

  const acquired = await acquireEngine(engineManager, requestedKind, {
    onProgress: progress,
    signal,
  });
  checkAborted(signal);
  const actualKind = acquired.actualKind;
  const baseConfig = actualKind === "full" ? REVIEW_CONFIGS.full : REVIEW_CONFIGS.quick;
  const config = {
    ...baseConfig,
    ...(opts.config ?? {}),
    ...(opts.initialMovetimeMs != null
      ? { initialMovetimeMs: opts.initialMovetimeMs }
      : {}),
    ...(opts.criticalMovetimeMs != null
      ? { criticalMovetimeMs: opts.criticalMovetimeMs }
      : {}),
    ...(opts.criticalMultiPV != null
      ? { criticalMultiPV: opts.criticalMultiPV }
      : {}),
    ...(opts.maxCritical != null ? { maxCritical: opts.maxCritical } : {}),
    ...(opts.totalBudgetMs != null
      ? { totalBudgetMs: opts.totalBudgetMs }
      : {}),
    ...(opts.minMovetimeMs != null
      ? { minMovetimeMs: opts.minMovetimeMs }
      : {}),
  };

  const { client } = acquired;
  const cache = opts.cache ?? client?.cache ?? null;
  const localCache = new Map();
  const positions = [];
  let cacheHits = 0;
  let searchedInitial = 0;
  let criticalCacheHits = 0;
  let provisionalInitial = 0;

  async function runSearch(fen, { movetime, multipv }) {
    const key = reportKey(actualKind, fen, { movetime, multipv });
    const local = localCache.get(key);
    if (local) return { ...cloneReport(local), fromCache: true };
    const report = await searchPosition(client, fen, {
      movetime,
      multipv,
      signal,
      cache,
      engineType: actualKind,
    });
    if (!report.incomplete) localCache.set(key, cloneReport(report));
    return report;
  }

  for (let i = 0; i < rawPositions.length; i++) {
    checkAborted(signal);
    const base = rawPositions[i];
    const terminal = terminalFor(base.fen);
    if (terminal.terminal) {
      positions.push({
        ...base,
        eval: terminal.eval,
        available: true,
        incomplete: false,
        bestMove: null,
        pv: "",
        pvTokens: [],
        second: null,
        secondMove: null,
        pvGapWin: 0,
        depth: 0,
        seldepth: 0,
        nodes: 0,
        nps: 0,
        durationMs: 0,
        engineType: actualKind,
        provisional: false,
        cached: false,
        terminal: true,
      });
    } else {
      const elapsed = nowMs() - startedAt;
      const remainingBudget = config.totalBudgetMs - elapsed;
      const initialMovetime = Math.max(1, Number(config.initialMovetimeMs) || 1);
      const minSearchMs = Math.max(
        1,
        Math.min(initialMovetime, Number(config.minMovetimeMs) || initialMovetime)
      );
      if (remainingBudget < minSearchMs) {
        provisionalInitial += 1;
        positions.push({
          ...base,
          eval: { cp: 0, mate: null },
          available: false,
          incomplete: true,
          bestMove: null,
          pv: "",
          pvTokens: [],
          second: null,
          secondMove: null,
          pvGapWin: 0,
          depth: null,
          seldepth: null,
          nodes: null,
          nps: null,
          durationMs: 0,
          engineType: actualKind,
          provisional: true,
          cached: false,
          terminal: false,
        });
      } else {
        let movetime = initialMovetime;
        let provisional = false;
        if (remainingBudget < initialMovetime) {
          movetime = Math.max(minSearchMs, Math.floor(remainingBudget));
          provisional = true;
        }
        checkAborted(signal);
        const report = await runSearch(base.fen, {
          movetime,
          multipv: config.multiPV ?? 1,
        });
        searchedInitial += 1;
        if (report.fromCache) cacheHits += 1;
        if (provisional) provisionalInitial += 1;
        positions.push(
          positionFromReport(base, report, {
            engineType: actualKind,
            provisional,
          })
        );
      }
    }
    progress({
      stage: "scan",
      done: i + 1,
      total: rawPositions.length,
      engine: actualKind,
    });
  }

  const entries = [];
  for (let i = 0; i < moves.length; i++) {
    const prevDrop = i > 0 ? entries[i - 1].expectedLoss >= 10 : false;
    entries.push(
      buildEntry(i, metas[i], positions, {
        rating: opts.rating ?? 1500,
        opponentPrevDrop: prevDrop,
      })
    );
  }

  let criticalSelected = 0;
  let criticalAnalyzed = 0;
  let criticalSkippedForBudget = 0;
  const deepPositions = new Set();

  if (
    actualKind === "full" &&
    config.maxCritical > 0 &&
    config.criticalMovetimeMs > 0
  ) {
    const candidates = selectCritical(entries, metas, config.maxCritical);
    criticalSelected = candidates.length;
    const totalCriticalSearches = candidates.length * 2;
    let done = 0;

    for (const candidate of candidates) {
      checkAborted(signal);
      const elapsed = nowMs() - startedAt;
      if (elapsed + config.criticalMovetimeMs * 2 > config.totalBudgetMs) {
        criticalSkippedForBudget = candidates.length - criticalAnalyzed;
        break;
      }
      const index = candidate.index;
      const beforeReport = await runSearch(positions[index].fen, {
        movetime: config.criticalMovetimeMs,
        multipv: Math.max(1, config.criticalMultiPV ?? 2),
      });
      if (beforeReport.fromCache) criticalCacheHits += 1;
      done += 1;
      progress({
        stage: "critical",
        done,
        total: totalCriticalSearches,
        engine: actualKind,
      });

      checkAborted(signal);
      let afterReport = null;
      if (!positions[index + 1].terminal) {
        afterReport = await runSearch(positions[index + 1].fen, {
          movetime: config.criticalMovetimeMs,
          multipv: 1,
        });
        if (afterReport.fromCache) criticalCacheHits += 1;
      }
      done += 1;
      progress({
        stage: "critical",
        done,
        total: totalCriticalSearches,
        engine: actualKind,
      });

      positions[index] = positionFromReport(
        positions[index],
        beforeReport,
        { engineType: actualKind, provisional: false }
      );
      if (afterReport) {
        positions[index + 1] = positionFromReport(
          positions[index + 1],
          afterReport,
          { engineType: actualKind, provisional: false }
        );
      }
      deepPositions.add(index);
      deepPositions.add(index + 1);
      criticalAnalyzed += 1;
    }

    // Recompute all entries from final positions; deep analysis of an
    // overlapping position also improves the adjacent move comparison.
    const candidateByIndex = new Map(candidates.map((item) => [item.index, item]));
    for (let i = 0; i < moves.length; i++) {
      const selected = candidateByIndex.get(i) ?? null;
      const updated = buildEntry(i, metas[i], positions, {
        rating: opts.rating ?? 1500,
        verified: Boolean(selected && deepPositions.has(i)),
        critical: Boolean(selected),
        criticalReasons: selected?.reasons ?? [],
        opponentPrevDrop: i > 0 ? entries[i - 1].expectedLoss >= 10 : false,
      });
      // Verified deep passes clear provisional; skipped/unsearched positions
      // stay provisional through buildEntry().
      if (selected && deepPositions.has(i)) updated.provisional = false;
      entries[i] = updated;
    }

    if (criticalSkippedForBudget > 0) {
      const verifiedIndices = new Set(
        candidates
          .slice(0, criticalAnalyzed)
          .map((item) => item.index)
      );
      for (const candidate of candidates) {
        if (verifiedIndices.has(candidate.index)) continue;
        const entry = entries[candidate.index];
        entries[candidate.index] = {
          ...entry,
          provisional: true,
          critical: true,
          criticalReasons: [
            ...(entry.criticalReasons ?? []),
            "budget-limited",
          ],
        };
      }
    }
  } else if (provisionalInitial > 0) {
    // Entries whose source position was budget-trimmed already carry
    // provisional from buildEntry().
  }

  const totalMs = nowMs() - startedAt;
  const provisionalCount = entries.filter((entry) => entry.provisional).length;
  const criticalCount = entries.filter((entry) => entry.critical).length;
  const depths = entries
    .map((entry) => entry.depth)
    .filter((depth) => Number.isFinite(depth));
  const averageDepth = depths.length
    ? depths.reduce((sum, depth) => sum + depth, 0) / depths.length
    : null;
  const maxDepth = depths.length ? Math.max(...depths) : null;
  const cacheStats =
    cache && typeof cache.stats === "function" ? cache.stats() : null;

  const runMeta = {
    mode: requestedKind,
    requestedKind,
    engineType: actualKind,
    fallback: acquired.fallback,
    warning: fallbackWarning ?? acquired.warning ?? null,
    engineInfo: acquired.info,
    config: {
      initialMovetimeMs: config.initialMovetimeMs,
      criticalMovetimeMs: config.criticalMovetimeMs,
      criticalMultiPV: config.criticalMultiPV,
      maxCritical: config.maxCritical,
      totalBudgetMs: config.totalBudgetMs,
      minMovetimeMs: config.minMovetimeMs,
    },
    positions: rawPositions.length,
    moves: moves.length,
    searchedInitial,
    cacheHits,
    cacheHitRate: searchedInitial ? cacheHits / searchedInitial : 0,
    criticalCacheHits,
    cacheStats,
    criticalSelected,
    criticalAnalyzed,
    criticalCount,
    criticalSkippedForBudget,
    provisionalCount,
    averageDepth,
    maxDepth,
    totalMs,
    requestedEngineLabel:
      requestedKind === "full" ? "Stockfish 19 Full" : "Stockfish 19 Lite",
    actualEngineLabel:
      actualKind === "full" ? "Stockfish 19 Full" : "Stockfish 19 Lite",
  };

  Object.defineProperty(entries, "meta", {
    value: runMeta,
    enumerable: false,
    configurable: true,
  });
  Object.defineProperty(entries, "positions", {
    value: positions.map(serializePosition),
    enumerable: false,
    configurable: true,
  });

  progress({
    stage: "done",
    done: rawPositions.length,
    total: rawPositions.length,
    engine: actualKind,
    meta: runMeta,
  });

  return entries;
}

export { REASON_TEXT } from "../services/reviewModel.js";
