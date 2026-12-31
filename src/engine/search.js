import { parseUciInfo } from "./uci.js";

function makeAbortError() {
  const error = new Error("Analysis aborted.");
  error.name = "AbortError";
  return error;
}

function checkAborted(signal) {
  if (signal?.aborted) throw makeAbortError();
}

export function goCommand({ depth, nodes, movetime }) {
  if (movetime != null && Number.isFinite(Number(movetime))) {
    return `go movetime ${Math.max(1, Math.round(Number(movetime)))}`;
  }
  if (nodes != null && Number.isFinite(Number(nodes))) {
    return `go nodes ${Math.max(1, Math.round(Number(nodes)))}`;
  }
  const useDepth =
    depth != null && Number.isFinite(Number(depth)) ? Number(depth) : 12;
  return `go depth ${useDepth}`;
}

function budgetForCache(options = {}) {
  if (Number.isFinite(Number(options.movetime)) && Number(options.movetime) > 0) {
    return { qualityType: "movetime", quality: Number(options.movetime) };
  }
  if (Number.isFinite(Number(options.nodes)) && Number(options.nodes) > 0) {
    return { qualityType: "nodes", quality: Number(options.nodes) };
  }
  return {
    qualityType: "depth",
    quality: Number.isFinite(Number(options.depth)) ? Number(options.depth) : 12,
  };
}

function lineForCache(line) {
  if (!line) return null;
  return {
    multipv: line.multipv,
    depth: line.depth,
    seldepth: line.seldepth,
    nodes: line.nodes,
    nps: line.nps,
    time: line.time,
    score: line.score,
    mate: line.mate,
    bound: line.bound,
    pv: Array.isArray(line.pv) ? [...line.pv] : [],
    pvString: line.pvString,
    move: line.move,
  };
}

/*
 * One UCI search, up to `multipv` lines. Scores are always White-perspective
 * centipawns plus a separate signed mate distance. Uses the final completed
 * search info associated with the `bestmove` reply.
 *
 * Missing scores/best lines are returned safely as 0 cp with
 * `incomplete: true`; incomplete results are never stored in the cache and
 * callers must treat them as provisional.
 */
export async function searchPosition(client, fen, options = {}) {
  const {
    depth,
    nodes,
    movetime,
    multipv = 3,
    signal,
    cache,
    engineType,
    timeoutMs,
  } = options;
  checkAborted(signal);
  if (!client || typeof client.run !== "function") {
    throw new Error("Engine client is not ready.");
  }

  const resolvedEngineType = engineType ?? client.engineType ?? "quick";
  const activeCache = cache === null ? null : (cache ?? client.cache ?? null);
  const cacheMeta = budgetForCache(options);
  const cacheOptions = {
    engineType: resolvedEngineType,
    multipv,
    ...cacheMeta,
  };
  if (activeCache) {
    const cached = activeCache.get(fen, cacheOptions);
    if (cached) return { ...cached, fromCache: true, incomplete: false, available: true };
  }

  const lines = new Map();
  let bestMove = null;
  let meta = {
    depth: null,
    seldepth: null,
    nodes: null,
    nps: null,
    time: null,
  };
  const startedAt =
    typeof performance !== "undefined" && performance.now
      ? performance.now()
      : Date.now();

  const job = {
    until: "bestmove",
    commands: [
      "uci",
      "setoption name UCI_LimitStrength value false",
      `setoption name MultiPV value ${multipv}`,
      `position fen ${fen}`,
      goCommand({ depth, nodes, movetime }),
    ],
    onMessage: (msg) => {
      if (typeof msg !== "string") return;
      if (msg.startsWith("info ")) {
        const parsed = parseUciInfo(msg, fen);
        if (!parsed) return;
        if (parsed.seldepth != null) meta.seldepth = parsed.seldepth;
        if (parsed.nodes != null) meta.nodes = parsed.nodes;
        if (parsed.nps != null) meta.nps = parsed.nps;
        if (parsed.time != null) meta.time = parsed.time;
        if (parsed.score && parsed.pv.length > 0) {
          // When a mate is found under a time limit, Stockfish may keep
          // incrementing `depth` every few nodes while repeating the same
          // mate line. Keep the depth where that mate was first reported.
          const previous = lines.get(parsed.multipv);
          const repeatedMate =
            previous &&
            previous.mate !== null &&
            parsed.score.mate !== null &&
            previous.mate === parsed.score.mate &&
            previous.move === parsed.move;
          const lineDepth = repeatedMate
            ? previous.depth ?? parsed.depth
            : parsed.depth;
          const lineSeldepth = repeatedMate
            ? previous.seldepth ?? parsed.seldepth
            : parsed.seldepth;
          if (lineDepth != null) {
            meta.depth =
              meta.depth == null ? lineDepth : Math.max(meta.depth, lineDepth);
          }
          lines.set(parsed.multipv, {
            multipv: parsed.multipv,
            depth: lineDepth,
            seldepth: lineSeldepth,
            nodes: parsed.nodes,
            nps: parsed.nps,
            time: parsed.time,
            score: parsed.score.cp,
            mate: parsed.score.mate,
            bound: parsed.bound,
            pv: parsed.pv,
            pvString: parsed.pvString,
            move: parsed.move,
          });
        }
      } else if (msg.startsWith("bestmove")) {
        const tokens = msg.trim().split(/\s+/);
        bestMove = tokens[1] && tokens[1] !== "(none)" ? tokens[1] : null;
      }
    },
  };

  const runOptions = { signal };
  if (Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0) {
    runOptions.timeoutMs = Number(timeoutMs);
  }
  const result = await client.run(job, runOptions);

  if (result?.aborted || signal?.aborted) throw makeAbortError();

  const endingAt =
    typeof performance !== "undefined" && performance.now
      ? performance.now()
      : Date.now();
  const list = [...lines.values()].sort((a, b) => a.multipv - b.multipv);
  const top = list.find((line) => line.multipv === 1) ?? list[0] ?? null;
  const secondLine = list.find((line) => line.multipv === 2) ?? list[1] ?? null;
  const finalBest = bestMove ?? result?.bestMove ?? null;
  const incomplete = !top || !Number.isFinite(top.score);

  const report = {
    bestMove: finalBest,
    score: top && Number.isFinite(top.score) ? top.score : 0,
    mate: top?.mate ?? null,
    pv: top?.pvString ?? "",
    pvTokens: top?.pv ?? [],
    depth: top?.depth ?? meta.depth,
    seldepth: top?.seldepth ?? meta.seldepth,
    nodes: top?.nodes ?? meta.nodes,
    nps: top?.nps ?? meta.nps,
    timeMs: top?.time ?? meta.time,
    searchDurationMs: Math.max(0, endingAt - startedAt),
    engineType: resolvedEngineType,
    multipv,
    second: secondLine
      ? {
          multipv: secondLine.multipv,
          score: secondLine.score,
          mate: secondLine.mate,
          move: secondLine.move,
        }
      : null,
    lines: list,
    fromCache: false,
    incomplete,
    available: !incomplete,
  };

  if (activeCache && !incomplete) {
    // Store a clean copy without the transient fromCache flag.
    activeCache.set(fen, cacheOptions, {
      ...report,
      lines: report.lines.map(lineForCache),
      incomplete: false,
      available: true,
    });
  }
  return report;
}

export async function evaluatePosition(client, fen, options = {}) {
  const report = await searchPosition(client, fen, {
    ...options,
    multipv: 1,
  });
  return { score: report.score, mate: report.mate };
}
