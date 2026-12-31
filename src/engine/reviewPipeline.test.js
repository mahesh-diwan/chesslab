import { describe, it, expect } from "vitest";
import { Chess } from "chess.js";
import { analyzeReviewGame } from "./reviewPipeline.js";
import { createPositionCache } from "./positionCache.js";

function positionsFor(pgn) {
  const chess = new Chess();
  chess.loadPgn(pgn);
  const moves = chess.history({ verbose: true });
  const game = new Chess();
  const positions = [game.fen()];
  for (const move of moves) {
    game.move(move.san);
    positions.push(game.fen());
  }
  return positions;
}

function makeFakeManager({
  actualKind = "quick",
  fallback = false,
  warning = null,
  delayMs = 0,
  failFull = false,
  responses = new Map(),
} = {}) {
  const calls = [];
  const ensureCalls = [];
  const cache = createPositionCache();
  const clients = new Map();

  function makeClient(engineKind) {
    return {
      engineType: engineKind,
      cache,
      async run(job, opts = {}) {
        const commands = Array.isArray(job.commands) ? job.commands : [];
        const fen =
          commands
            .find((command) => command.startsWith("position fen "))
            ?.slice("position fen ".length) ?? "";
        const go = commands.find((command) => command.startsWith("go ")) ?? "";
        const multi = commands.find((command) =>
          command.startsWith("setoption name MultiPV value ")
        );
        const multipv = multi ? Number(multi.split(" ").pop()) : 1;
        calls.push({ engine: engineKind, fen, multipv, go, commands });
        if (delayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
        if (opts.signal?.aborted) {
          return { aborted: true, bestMove: null };
        }
        const spec = responses.get(fen) ?? {};
        const side = (fen.split(" ")[1] ?? "w") === "b" ? "b" : "w";
        const sign = side === "b" ? -1 : 1;
        const emitLine = (lineMultipv, line) => {
          const score =
            line.mate != null
              ? `score mate ${line.mate * sign}`
              : `score cp ${Math.round((line.cp ?? 0) * sign)}`;
          job.onMessage?.(
            `info depth 14 seldepth 20 multipv ${lineMultipv} ${score} nodes 5000 nps 25000 time 180 pv ${line.move ?? "e2e4"}`
          );
        };
        if (spec.bestMove) {
          emitLine(1, {
            cp: spec.cp ?? 0,
            mate: spec.mate ?? null,
            move: spec.bestMove,
          });
          if (multipv >= 2 && spec.second) {
            emitLine(2, spec.second);
          }
        }
        const bestMove = spec.bestMove ?? null;
        job.onMessage?.(`bestmove ${bestMove ?? "(none)"}`);
        return { aborted: false, bestMove };
      },
    };
  }

  function clientFor(kind) {
    if (!clients.has(kind)) clients.set(kind, makeClient(kind));
    return clients.get(kind);
  }

  const manager = {
    cache,
    async ensureWithFallback(requestedKind, opts = {}) {
      ensureCalls.push({ requestedKind, opts });
      if (failFull && requestedKind === "full") {
        opts.onProgress?.({
          stage: "fallback",
          from: "full",
          to: "quick",
          message: "Full failed to load",
        });
        return {
          kind: "quick",
          requestedKind: "full",
          fallback: true,
          warning: "Full failed to load",
          info: { kind: "quick" },
        };
      }
      return {
        kind: actualKind,
        requestedKind,
        fallback,
        warning,
        info: { kind: actualKind },
      };
    },
    clientFor,
  };

  return { manager, calls, ensureCalls, cache };
}

describe("analyzeReviewGame quick pass", () => {
  it("reconstructs N+1 positions, searches each, and stores White-positive evals", async () => {
    const pgn = "1. e4 e5 2. Nf3";
    const fens = positionsFor(pgn);
    const responses = new Map([
      [fens[0], { cp: 10, bestMove: "e2e4" }],
      [fens[1], { cp: 30, bestMove: "e7e5" }],
      [fens[2], { cp: -20, bestMove: "g1f3" }],
      [fens[3], { cp: 15, bestMove: "b8c6" }],
    ]);
    const { manager, calls, ensureCalls } = makeFakeManager({ responses });

    const entries = await analyzeReviewGame(manager, pgn, { kind: "quick" });

    expect(calls).toHaveLength(4);
    expect(calls.every((call) => call.multipv === 1)).toBe(true);
    expect(calls.every((call) => call.go === "go movetime 180")).toBe(true);
    expect(ensureCalls[0].requestedKind).toBe("quick");

    expect(entries).toHaveLength(3);
    expect(entries[0]).toMatchObject({
      san: "e4",
      evalBefore: 10,
      evalAfter: 30,
      classification: "Book",
      bestMove: "e2e4",
    });
    expect(entries[1]).toMatchObject({ san: "e5", evalBefore: 30, evalAfter: -20 });
    expect(entries[2]).toMatchObject({ san: "Nf3", evalBefore: -20, evalAfter: 15 });

    expect(entries.meta).toMatchObject({
      mode: "quick",
      engineType: "quick",
      positions: 4,
      moves: 3,
      criticalSelected: 0,
      criticalAnalyzed: 0,
      criticalCount: 0,
      fallback: false,
    });
    expect(entries.meta.positions).toBe(4);
    expect(entries.meta.moves).toBe(3);
    expect(entries.positions).toHaveLength(4);
    expect(entries.positions.map((position) => position.eval.cp)).toEqual([
      10, 30, -20, 15,
    ]);
    expect(entries.positions.every((position) => position.available)).toBe(true);
  });

  it("dedupes identical canonical positions within one review and reports cache hits", async () => {
    const pgn = "1. Nf3 Nf6 2. Ng1 Ng8";
    const fens = positionsFor(pgn);
    const responses = new Map(
      fens.map((fen, index) => [fen, { cp: index * 10, bestMove: "e2e4" }])
    );
    const { manager, calls } = makeFakeManager({ responses });

    const entries = await analyzeReviewGame(manager, pgn, { kind: "quick" });

    expect(fens).toHaveLength(5);
    expect(calls).toHaveLength(4);
    expect(entries).toHaveLength(4);
    expect(entries.meta.searchedInitial).toBe(5);
    expect(entries.meta.cacheHits).toBe(1);
    expect(entries.meta.cacheHitRate).toBeCloseTo(1 / 5);
    expect(entries[3].evalAfter).toBe(entries[0].evalBefore);
  });

  it("aborts between searches when the signal is aborted from progress", async () => {
    const pgn = "1. e4 e5 2. Nf3";
    const fens = positionsFor(pgn);
    const responses = new Map(
      fens.map((fen) => [fen, { cp: 0, bestMove: "e2e4" }])
    );
    const { manager, calls } = makeFakeManager({ responses });
    const controller = new AbortController();

    await expect(
      analyzeReviewGame(
        manager,
        pgn,
        { kind: "quick", signal: controller.signal },
        (event) => {
          if (event.stage === "scan" && event.done === 1) {
            controller.abort();
          }
        }
      )
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(calls).toHaveLength(1);
  });
});

describe("analyzeReviewGame budget handling", () => {
  it("skips positions when remaining budget is below the minimum search time", async () => {
    const pgn = "1. e4 e5 2. Nf3";
    const fens = positionsFor(pgn);
    const responses = new Map(
      fens.map((fen) => [fen, { cp: 20, bestMove: "e2e4" }])
    );
    const { manager, calls } = makeFakeManager({ responses, delayMs: 200 });

    const entries = await analyzeReviewGame(manager, pgn, {
      kind: "quick",
      initialMovetimeMs: 100,
      minMovetimeMs: 80,
      totalBudgetMs: 260,
    });

    expect(calls).toHaveLength(1);
    expect(entries).toHaveLength(3);
    expect(entries.every((entry) => entry.provisional)).toBe(true);
    expect(entries.meta.provisionalCount).toBe(3);
    expect(entries.positions).toHaveLength(4);
    expect(entries.positions[0].provisional).toBe(false);
    expect(entries.positions.slice(1).every((position) => position.provisional)).toBe(
      true
    );
    expect(entries.positions[0].available).toBe(true);
    expect(entries.positions.slice(1).every((position) => position.available === false)).toBe(
      true
    );
  });

  it("stops initial scanning once elapsed time consumes the total budget", async () => {
    const pgn = "1. e4 e5 2. Nf3";
    const fens = positionsFor(pgn);
    const responses = new Map(
      fens.map((fen) => [fen, { cp: 20, bestMove: "e2e4" }])
    );
    const { manager, calls } = makeFakeManager({ responses, delayMs: 20 });

    const entries = await analyzeReviewGame(manager, pgn, {
      kind: "quick",
      initialMovetimeMs: 100,
      minMovetimeMs: 5,
      totalBudgetMs: 25,
    });

    expect(calls.length).toBeGreaterThanOrEqual(1);
    expect(calls.length).toBeLessThan(4);
    expect(entries.meta.totalMs).toBeGreaterThanOrEqual(20);
    expect(entries.meta.provisionalCount).toBeGreaterThan(0);
    expect(entries.positions.some((position) => position.available === false)).toBe(
      true
    );
  });
});

describe("analyzeReviewGame full critical pass", () => {
  const scholarPgn = "1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7#";

  function scholarResponses() {
    const fens = positionsFor(scholarPgn);
    const byIndex = new Map([
      [0, { cp: 20, bestMove: "e2e4" }],
      [1, { cp: 20, bestMove: "e7e5" }],
      [2, { cp: 30, bestMove: "d1h5" }],
      [3, { cp: 10, bestMove: "b8c6" }],
      [4, { cp: 20, bestMove: "f1c4" }],
      [
        5,
        {
          cp: -230,
          bestMove: "d7d6",
          second: { cp: -190, mate: null, move: "g8f6" },
        },
      ],
      [6, { mate: 1, cp: null, bestMove: "h5f7" }],
    ]);
    return {
      fens,
      responses: new Map(
        [...byIndex.entries()].map(([index, spec]) => [fens[index], spec])
      ),
    };
  }

  it("runs Full engine critical pass with MultiPV 2 and preserves second move/pv gap", async () => {
    const { responses } = scholarResponses();
    const { manager, calls } = makeFakeManager({
      actualKind: "full",
      responses,
    });
    const progress = [];

    const entries = await analyzeReviewGame(
      manager,
      scholarPgn,
      { kind: "full", maxCritical: 1 },
      (event) => progress.push(event)
    );

    expect(entries).toHaveLength(7);
    expect(entries.meta.requestedKind).toBe("full");
    expect(entries.meta.engineType).toBe("full");
    const blunder = entries[5];
    expect(blunder.san).toBe("Nf6");
    expect(blunder.classification).toBe("Blunder");
    expect(blunder.critical).toBe(true);
    expect(blunder.verified).toBe(true);
    expect(blunder.provisional).toBe(false);
    expect(blunder.secondMove).toBe("g8f6");
    expect(blunder.pvGapWin).toBeGreaterThan(0);
    expect(blunder.positionBefore.second.move).toBe("g8f6");
    expect(blunder.positionAfter.second).toBeNull();

    expect(entries.meta.criticalSelected).toBe(1);
    expect(entries.meta.criticalAnalyzed).toBe(1);
    expect(entries.meta.criticalCount).toBe(1);
    expect(entries.meta.criticalSkippedForBudget).toBe(0);
    expect(entries.at(-1)).toMatchObject({
      san: "Qxf7#",
      mateAfter: 1,
      classification: "Best",
      reason: "best",
    });
    expect(entries.at(-2)).toMatchObject({
      san: "Nf6",
      mateAfter: 1,
      classification: "Blunder",
      reason: "blunder",
    });

    const criticalCalls = calls.filter(
      (call) => call.engine === "full" && call.go === "go movetime 900"
    );
    expect(criticalCalls).toHaveLength(2);
    expect(criticalCalls[0].multipv).toBe(2);
    expect(criticalCalls[1].multipv).toBe(1);
    expect(progress.some((event) => event.stage === "critical")).toBe(true);
    expect(progress.at(-1)).toMatchObject({ stage: "done", engine: "full" });
  });

  it("marks skipped critical positions provisional with budget-limited reason", async () => {
    const { responses } = scholarResponses();
    const { manager, calls } = makeFakeManager({
      actualKind: "full",
      responses,
    });

    const entries = await analyzeReviewGame(manager, scholarPgn, {
      kind: "full",
      totalBudgetMs: 500,
      criticalMovetimeMs: 900,
      maxCritical: 1,
    });

    expect(entries.meta.criticalSelected).toBe(1);
    expect(entries.meta.criticalAnalyzed).toBe(0);
    expect(entries.meta.criticalSkippedForBudget).toBe(1);
    expect(entries.meta.criticalCount).toBe(1);
    const critical = entries.find((entry) => entry.critical);
    expect(critical).toBeTruthy();
    expect(critical.verified).toBe(false);
    expect(critical.provisional).toBe(true);
    expect(critical.criticalReasons).toContain("budget-limited");
    expect(
      calls.filter((call) => call.go === "go movetime 900")
    ).toHaveLength(0);
  });

  it("falls back to Quick Review when Full engine loading fails", async () => {
    const pgn = "1. e4 e5";
    const fens = positionsFor(pgn);
    const responses = new Map(
      fens.map((fen) => [fen, { cp: 10, bestMove: "e2e4" }])
    );
    const { manager, ensureCalls } = makeFakeManager({
      responses,
      failFull: true,
    });
    const progress = [];

    const entries = await analyzeReviewGame(
      manager,
      pgn,
      { kind: "full", totalBudgetMs: 10000 },
      (event) => progress.push(event)
    );

    expect(ensureCalls[0].requestedKind).toBe("full");
    expect(entries.meta).toMatchObject({
      requestedKind: "full",
      engineType: "quick",
      fallback: true,
      warning: "Full failed to load",
      criticalSelected: 0,
      criticalCount: 0,
    });
    expect(progress.some((event) => event.stage === "fallback")).toBe(true);
  });
});


describe("analyzeReviewGame real tactical PGNs", () => {
  it("keeps checkmate as a terminal mate evaluation without searching the final position", async () => {
    const scholarPgn = "1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7#";
    const fens = positionsFor(scholarPgn);
    const responses = new Map([
      [fens[0], { cp: 20, bestMove: "e2e4" }],
      [fens[1], { cp: 20, bestMove: "e7e5" }],
      [fens[2], { cp: 30, bestMove: "d1h5" }],
      [fens[3], { cp: 10, bestMove: "b8c6" }],
      [fens[4], { cp: 20, bestMove: "f1c4" }],
      [fens[5], { cp: -230, bestMove: "d7d6" }],
      [fens[6], { mate: 1, cp: null, bestMove: "h5f7" }],
    ]);
    const { manager, calls } = makeFakeManager({ responses });

    const entries = await analyzeReviewGame(manager, scholarPgn, { kind: "quick" });

    expect(entries).toHaveLength(7);
    expect(entries.positions).toHaveLength(8);
    expect(calls.some((call) => call.fen === fens[7])).toBe(false);
    expect(entries.positions[7]).toMatchObject({
      terminal: true,
      mate: 1,
      eval: { mate: 1 },
    });
    expect(entries.at(-1)).toMatchObject({
      san: "Qxf7#",
      mateBefore: 1,
      mateAfter: 1,
      classification: "Best",
      reason: "best",
    });
  });

  it("labels a missed forced mate in a real opening trap", async () => {
    // 1. f3 e5 2. g4 allows 2...Qh4#; 2...Qe7 misses the mate.
    const pgn = "1. f3 e5 2. g4 Qe7";
    const fens = positionsFor(pgn);
    const responses = new Map([
      [fens[0], { cp: 20, bestMove: "e2e4" }],
      [fens[1], { cp: -100, bestMove: "e7e5" }],
      [fens[2], { cp: -80, bestMove: "e2e4" }],
      [fens[3], { cp: -100000, mate: -1, bestMove: "d8h4" }],
      [fens[4], { cp: -120, bestMove: "g1f3" }],
    ]);
    const { manager } = makeFakeManager({ responses });

    const entries = await analyzeReviewGame(manager, pgn, { kind: "quick" });

    const missedMate = entries.at(-1);
    expect(missedMate).toMatchObject({
      san: "Qe7",
      color: "b",
      classification: "Miss",
      label: "Missed mate",
      reason: "missed-mate",
      mateBefore: -1,
      mateAfter: null,
      bestMove: "d8h4",
    });
    expect(missedMate.expectedLoss).toBeGreaterThan(20);
    expect(missedMate.cpLoss).toBeGreaterThan(0);
  });
});
