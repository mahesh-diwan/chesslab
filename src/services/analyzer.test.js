import { describe, it, expect } from "vitest";
import { Chess } from "chess.js";
import {
  analyzeGame,
  searchPosition,
  evaluatePosition,
  selectVerificationCandidates,
  reclassifyAfterVerification,
} from "./analyzer.js";
import { makeAnalysis } from "./test-utils.js";

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const BLACK_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1";

function infoLine(multipv, { cp = 0, mate = null, move = "e2e4" }, sideSign) {
  if (mate != null) {
    return `info depth 10 multipv ${multipv} score mate ${mate * sideSign} pv ${move}`;
  }
  return `info depth 10 multipv ${multipv} score cp ${cp * sideSign} pv ${move}`;
}

/*
 * Fake engine client. `respond` gets call metadata and returns a White-perspective
 * eval: { bestMove, cp, mate, second: { cp, mate, move } }.
 */
function makeFakeClient(respond) {
  const calls = [];
  return {
    calls,
    async run(job, opts = {}) {
      const commands = job.commands ?? [];
      calls.push({ commands, signal: opts.signal });
      if (opts.signal?.aborted) {
        return { aborted: true, bestMove: null };
      }
      const fen =
        commands
          .find((c) => c.startsWith("position fen "))
          ?.slice("position fen ".length) ?? "";
      const go = commands.find((c) => c.startsWith("go ")) ?? "";
      const multi = commands.find((c) =>
        c.startsWith("setoption name MultiPV value ")
      );
      const multipv = multi ? Number(multi.split(" ").pop()) : 1;
      const sideSign = (fen.split(" ")[1] ?? "w") === "b" ? -1 : 1;
      const reply =
        respond?.({
          fen,
          go,
          multipv,
          commands,
          index: calls.length - 1,
        }) ?? {};
      const {
        bestMove = "e2e4",
        cp = 0,
        mate = null,
        second = null,
        aborted = false,
      } = reply;

      job.onMessage?.(infoLine(1, { cp, mate, move: bestMove }, sideSign));
      if (multipv >= 2 && second) {
        job.onMessage?.(infoLine(2, second, sideSign));
      }
      job.onMessage?.(`bestmove ${bestMove}`);
      return { aborted, bestMove: aborted ? null : bestMove };
    },
  };
}

function positionsFor(pgn) {
  const chess = new Chess();
  chess.loadPgn(pgn);
  const moves = chess.history({ verbose: true });
  const game = new Chess();
  return moves.map((move) => {
    const fenBefore = game.fen();
    game.move(move.san);
    return { move, fenBefore, fenAfter: game.fen() };
  });
}

function uciOf(move) {
  return `${move.from}${move.to}${move.promotion ?? ""}`;
}

/*
 * Build a responder keyed by `${fen}|${multipv}|${pass}`. Per-move config:
 * { before, after, verifyBefore, verifyAfter }. Verify falls back to first pass.
 */
function makePositionResponder(positions, configs, { verifyNodes = 900000 } = {}) {
  const map = new Map();
  positions.forEach((position, i) => {
    const config = configs[i] ?? {};
    const before = {
      bestMove: uciOf(position.move),
      cp: 0,
      mate: null,
      second: null,
      ...(config.before ?? {}),
    };
    const after = { cp: 0, mate: null, ...(config.after ?? {}) };
    const verifyBefore = {
      ...before,
      cp: 0,
      mate: null,
      second: null,
      ...(config.verifyBefore ?? {}),
    };
    const verifyAfter = {
      cp: 0,
      mate: null,
      ...(config.verifyAfter ?? {}),
    };
    map.set(`${position.fenBefore}|3|first`, before);
    map.set(`${position.fenAfter}|1|first`, after);
    map.set(`${position.fenBefore}|3|verify`, verifyBefore);
    map.set(`${position.fenAfter}|1|verify`, verifyAfter);
  });
  return ({ fen, go, multipv }) => {
    const pass = go === `go nodes ${verifyNodes}` ? "verify" : "first";
    return map.get(`${fen}|${multipv}|${pass}`) ?? { cp: 0, bestMove: "e2e4" };
  };
}

describe("searchPosition / evaluatePosition", () => {
  it("sends UCI setup and go depth commands, parses cp and second line", async () => {
    const client = makeFakeClient(({ multipv }) => ({
      bestMove: "e7e5",
      cp: 150,
      second: multipv >= 2 ? { cp: 40, move: "c7c5" } : null,
    }));

    const report = await searchPosition(client, BLACK_FEN, { depth: 12 });

    expect(client.calls[0].commands).toEqual([
      "uci",
      "setoption name UCI_LimitStrength value false",
      "setoption name MultiPV value 3",
      `position fen ${BLACK_FEN}`,
      "go depth 12",
    ]);
    expect(report.bestMove).toBe("e7e5");
    expect(report.score).toBe(150);
    expect(report.mate).toBeNull();
    expect(report.second).toEqual({
      multipv: 2,
      score: 40,
      mate: null,
      move: "c7c5",
    });
    expect(report.lines).toHaveLength(2);
  });

  it("parses signed mate for Black to move and White to move", async () => {
    const blackMate = makeFakeClient(() => ({ bestMove: "e7e5", mate: -2 }));
    const blackReport = await searchPosition(blackMate, BLACK_FEN, { depth: 12 });
    expect(blackReport.mate).toBe(-2);
    expect(blackReport.score).toBe(-100000);

    const whiteMate = makeFakeClient(() => ({ bestMove: "e2e4", mate: 3 }));
    const whiteReport = await searchPosition(whiteMate, START_FEN, { depth: 12 });
    expect(whiteReport.mate).toBe(3);
    expect(whiteReport.score).toBe(100000);
  });

  it("supports go nodes for searchPosition and evaluatePosition", async () => {
    const client = makeFakeClient(() => ({ bestMove: "e2e4", cp: 25 }));
    const search = await searchPosition(client, START_FEN, { nodes: 100000 });
    expect(client.calls[0].commands.at(-1)).toBe("go nodes 100000");
    expect(search.score).toBe(25);

    const evalClient = makeFakeClient(() => ({ bestMove: "e2e4", cp: 25 }));
    const result = await evaluatePosition(evalClient, BLACK_FEN, { depth: 12 });
    expect(result).toEqual({ score: 25, mate: null });
    expect(evalClient.calls[0].commands).toContain(
      "setoption name MultiPV value 1"
    );
    expect(evalClient.calls[0].commands.at(-1)).toBe("go depth 12");
  });
});

describe("analyzeGame quick/deep", () => {
  it("quick uses go depth 12, stores new fields, and emits scan progress", async () => {
    const pgn = "1. e4 e5 2. Nf3";
    const positions = positionsFor(pgn);
    const responder = makePositionResponder(positions, [
      {
        before: { cp: 30, bestMove: "e2e4", second: { cp: -200, move: "d2d4" } },
        after: { cp: 30 },
      },
      {},
      {},
    ]);
    const client = makeFakeClient(responder);
    const progress = [];

    const analysis = await analyzeGame(
      client,
      pgn,
      { kind: "quick", depth: 12 },
      (p) => progress.push(p)
    );

    expect(analysis).toHaveLength(3);
    expect(client.calls).toHaveLength(6);
    for (const call of client.calls) {
      expect(call.commands.at(-1)).toBe("go depth 12");
    }
    expect(client.calls[0].commands).toContain("uci");
    expect(client.calls[0].commands).toContain(
      "setoption name UCI_LimitStrength value false"
    );
    expect(client.calls[0].commands).toContain(
      "setoption name MultiPV value 3"
    );
    expect(client.calls[1].commands).toContain(
      "setoption name MultiPV value 1"
    );

    expect(analysis[0]).toMatchObject({
      san: "e4",
      evalBefore: 30,
      evalAfter: 30,
      bestMove: "e2e4",
      secondMove: "d2d4",
      mateBefore: null,
      mateAfter: null,
      mateInOne: null,
      legalCount: 20,
    });
    expect(analysis[0].onlyMoveGap).toBeGreaterThan(0);

    expect(progress).toEqual([
      { stage: "scan", done: 1, total: 3 },
      { stage: "scan", done: 2, total: 3 },
      { stage: "scan", done: 3, total: 3 },
    ]);
  });

  it("deep uses go depth 16", async () => {
    const pgn = "1. e4 e5";
    const positions = positionsFor(pgn);
    const client = makeFakeClient(makePositionResponder(positions, [{}, {}]));

    await analyzeGame(client, pgn, { kind: "deep", depth: 16 });

    for (const call of client.calls) {
      expect(call.commands.at(-1)).toBe("go depth 16");
    }
  });
});

describe("analyzeGame verified", () => {
  it("uses 200000-node first pass, 900000-node verify, and verify progress", async () => {
    const pgn = "1. e4 e5 2. Nf3";
    const positions = positionsFor(pgn);
    const responder = makePositionResponder(positions, [
      {
        before: { cp: 100, bestMove: "d2d4" },
        after: { cp: -300 },
        verifyBefore: { cp: 20, bestMove: "e2e4" },
        verifyAfter: { cp: 20 },
      },
      {},
      {},
    ]);
    const client = makeFakeClient(responder);
    const progress = [];

    const analysis = await analyzeGame(
      client,
      pgn,
      { kind: "verified" },
      (p) => progress.push(p)
    );

    expect(client.calls).toHaveLength(8);
    const firstPass = client.calls.slice(0, 6);
    const verifyPass = client.calls.slice(6);
    expect(firstPass.every((c) => c.commands.at(-1) === "go nodes 200000")).toBe(
      true
    );
    expect(verifyPass.every((c) => c.commands.at(-1) === "go nodes 900000")).toBe(
      true
    );
    expect(verifyPass[0].commands).toContain(
      `position fen ${positions[0].fenBefore}`
    );
    expect(verifyPass[1].commands).toContain(
      `position fen ${positions[0].fenAfter}`
    );

    expect(analysis[0]).toMatchObject({
      classification: "Book",
      bestMove: "e2e4",
      evalBefore: 20,
      evalAfter: 20,
      mateBefore: null,
      mateAfter: null,
    });

    expect(progress).toEqual([
      { stage: "scan", done: 1, total: 3 },
      { stage: "scan", done: 2, total: 3 },
      { stage: "scan", done: 3, total: 3 },
      { stage: "verify", done: 1, total: 2 },
      { stage: "verify", done: 2, total: 2 },
    ]);
  });

  it("caps ordinary candidates at 20 but still verifies mandatory mate entries", async () => {
    const chess = new Chess();
    const samplePgn =
      "1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5 6. Bc4 Nf6 " +
      "7. Qb3 Qe7 8. Nc3 c6 9. Bg5 b5 10. Nxb5 cxb5 11. Bxb5+ Nbd7 " +
      "12. O-O-O Rd8 13. Rxd7 Rxd7 14. Rd1 Qe6 15. Bxd7+ Nxd7 16. Qb8+ " +
      "Nxb8 17. Rd8#";
    chess.loadPgn(samplePgn);
    const positions = positionsFor(samplePgn);
    expect(positions.length).toBe(33);

    const configs = positions.map((position, i) => {
      const isWhiteMove = position.move.color === "w";
      const blunderAfter = isWhiteMove ? -1000 : 1000;
      if (i === 32) {
        // Low-loss move with a mate-distance change: mandatory, not ordinary.
        return {
          before: { cp: 0, mate: 2, bestMove: "a2a3" },
          after: { cp: 0, mate: 3 },
        };
      }
      return {
        before: { cp: 0, bestMove: "a2a3" },
        after: { cp: blunderAfter },
      };
    });
    const client = makeFakeClient(makePositionResponder(positions, configs));
    const verifyProgress = [];

    const analysis = await analyzeGame(
      client,
      samplePgn,
      { kind: "verified", firstPassNodes: 100000, verifyNodes: 600000 },
      (p) => {
        if (p.stage === "verify") verifyProgress.push(p);
      }
    );

    const verifyCalls = client.calls.filter(
      (c) => c.commands.at(-1) === "go nodes 600000"
    );
    expect(verifyCalls).toHaveLength(42); // 21 candidates * 2 calls
    const verifiedSearchFens = verifyCalls
      .filter((c) => c.commands.includes("setoption name MultiPV value 3"))
      .map((c) => c.commands.find((x) => x.startsWith("position fen ")));
    expect(verifiedSearchFens).toContain(
      `position fen ${positions[32].fenBefore}`
    );
    expect(verifiedSearchFens).toHaveLength(21);
    expect(verifyProgress[0]).toEqual({
      stage: "verify",
      done: 1,
      total: 42,
    });
    expect(verifyProgress.at(-1)).toEqual({
      stage: "verify",
      done: 42,
      total: 42,
    });
    expect(analysis).toHaveLength(33);
  });
});

describe("selectVerificationCandidates", () => {
  it("prioritizes severity then win-rate loss", () => {
    const classes = ["Great", "Brilliant", "Mistake", "Miss", "Blunder"];
    const analysis = makeAnalysis(5, {
      classification: (i) => classes[i],
      winRateLoss: (i) => 10 - i,
      mateBefore: null,
      mateAfter: null,
      mateInOne: null,
    });
    const selected = selectVerificationCandidates(analysis);
    expect(selected.map((e) => e.classification)).toEqual([
      "Blunder",
      "Miss",
      "Mistake",
      "Brilliant",
      "Great",
    ]);
  });

  it("caps ordinary candidates at 20 while keeping mandatory mate entries", () => {
    const analysis = makeAnalysis(33, {
      classification: (i) =>
        i === 29 || i === 30 || i === 31 ? "Best" : "Blunder",
      winRateLoss: (i) => (i === 32 ? 0.5 : i + 1),
      mateBefore: (i) => (i === 30 ? 2 : i === 29 ? 3 : null),
      mateAfter: (i) => (i === 30 ? -2 : i === 29 ? 3 : null),
      mateInOne: (i) => (i === 31 || i === 32 ? "Qxf7#" : null),
    });

    const selected = selectVerificationCandidates(analysis);
    expect(selected).toHaveLength(23);

    const mandatory = selected.filter((entry) => entry.mandatory);
    expect(mandatory).toHaveLength(3);
    const mandatoryFens = mandatory.map((entry) => entry.fenBefore);
    expect(mandatoryFens).toContain(analysis[30].fenBefore);
    expect(mandatoryFens).toContain(analysis[31].fenBefore);
    expect(mandatoryFens).toContain(analysis[32].fenBefore);

    const selectedFens = selected.map((entry) => entry.fenBefore);
    expect(selectedFens).toContain(analysis[28].fenBefore);
    expect(selectedFens).toContain(analysis[9].fenBefore);
    expect(selectedFens).not.toContain(analysis[8].fenBefore);
    expect(selectedFens).not.toContain(analysis[29].fenBefore);
    expect(selected.every((entry) => typeof entry.mandatory === "boolean")).toBe(
      true
    );
  });
});

describe("reclassifyAfterVerification", () => {
  it("downgrades Brilliant to base classification when second pass says not best", () => {
    const entry = {
      ...makeAnalysis(1)[0],
      classification: "Brilliant",
      evalBefore: 0,
      evalAfter: 0,
      bestMove: "e2e4",
      winRateLoss: 0,
      mateBefore: null,
      mateAfter: null,
      mateInOne: null,
      legalCount: 20,
      onlyMoveGap: 0,
    };

    const updated = reclassifyAfterVerification(entry, {
      searchBefore: { bestMove: "d2d4", score: 0, mate: null, second: null },
      evalAfter: { score: -1000, mate: null },
      sans: ["e4"],
      ply: 0,
    });

    expect(updated.classification).toBe("Blunder");
    expect(updated.bestMove).toBe("d2d4");
    expect(updated.evalBefore).toBe(0);
    expect(updated.evalAfter).toBe(-1000);
    expect(updated.winRateLoss).toBeGreaterThan(18);
    expect(updated.san).toBe(entry.san);
    expect(entry.classification).toBe("Brilliant");
  });

  it("keeps Brilliant when the verified line still qualifies", () => {
    const fenBefore = "rnbqkbnr/pppp1ppp/8/4p3/8/8/PPP1PPPP/RNBQKBNR w KQkq - 0 1";
    const chess = new Chess(fenBefore);
    const move = chess.move({ from: "d1", to: "d4" });
    const fenAfter = chess.fen();
    const entry = {
      moveNumber: 1,
      san: move.san,
      color: "w",
      from: move.from,
      to: move.to,
      fenBefore,
      fenAfter,
      evalBefore: 0,
      evalAfter: 0,
      bestMove: "d1d4",
      secondMove: null,
      winRateLoss: 0,
      classification: "Best",
      mateBefore: null,
      mateAfter: null,
      mateInOne: null,
      legalCount: new Chess(fenBefore).moves().length,
      onlyMoveGap: 0,
    };

    const kept = reclassifyAfterVerification(entry, {
      searchBefore: { bestMove: "d1d4", score: 100, mate: null, second: null },
      evalAfter: { score: 0, mate: null },
      sans: ["Qd4"],
      ply: 0,
    });
    expect(kept.classification).toBe("Brilliant");

    const downgraded = reclassifyAfterVerification(entry, {
      searchBefore: { bestMove: "d1d3", score: 100, mate: null, second: null },
      evalAfter: { score: 0, mate: null },
      sans: ["Qd4"],
      ply: 0,
    });
    expect(downgraded.classification).not.toBe("Brilliant");
    expect(downgraded.bestMove).toBe("d1d3");
  });

  it("classifies a tactical non-best Good/Inaccuracy as Tricky (approx)", () => {
    const fenBefore = "r3k3/8/8/3N4/8/8/8/4K3 w - - 0 1";
    const chess = new Chess(fenBefore);
    const move = chess.move({ from: "d5", to: "c7" }); // Nc7+ fork
    const fenAfter = chess.fen();
    const entry = {
      moveNumber: 1,
      san: move.san,
      color: "w",
      from: move.from,
      to: move.to,
      fenBefore,
      fenAfter,
      evalBefore: 100,
      evalAfter: 0,
      bestMove: "d5e3",
      secondMove: null,
      winRateLoss: 0,
      classification: "Inaccuracy",
      mateBefore: null,
      mateAfter: null,
      mateInOne: null,
      legalCount: new Chess(fenBefore).moves().length,
      onlyMoveGap: 0,
    };

    const updated = reclassifyAfterVerification(entry, {
      searchBefore: { bestMove: "d5e3", score: 100, mate: null, second: null },
      evalAfter: { score: 0, mate: null }, // ~9 EP loss => Inaccuracy band
      sans: [move.san],
      ply: 0,
    });

    expect(updated.classification).toBe("Tricky");
    expect(updated.reason).toBe("tricky");
  });
});

describe("abort handling", () => {
  it("throws AbortError when signal is already aborted", async () => {
    const client = makeFakeClient(() => ({}));
    const controller = new AbortController();
    controller.abort();

    await expect(
      searchPosition(client, START_FEN, { depth: 12, signal: controller.signal })
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(client.calls).toHaveLength(0);
  });

  it("throws AbortError when client reports a run was aborted", async () => {
    const client = {
      async run() {
        return { aborted: true, bestMove: null };
      },
    };

    await expect(analyzeGame(client, "1. e4 e5")).rejects.toMatchObject({
      name: "AbortError",
    });
  });

  it("stops analyzeGame between moves with AbortError", async () => {
    const pgn = "1. e4 e5 2. Nf3";
    const positions = positionsFor(pgn);
    const client = makeFakeClient(makePositionResponder(positions, [{}, {}, {}]));
    const controller = new AbortController();

    await expect(
      analyzeGame(
        client,
        pgn,
        { kind: "quick", depth: 12, signal: controller.signal },
        (progress) => {
          if (progress.stage === "scan" && progress.done === 1) {
            controller.abort();
          }
        }
      )
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(client.calls).toHaveLength(2);
  });

  it("stops verify pass with AbortError after a progress update", async () => {
    const pgn = "1. e4 e5 2. Nf3";
    const positions = positionsFor(pgn);
    const responder = makePositionResponder(positions, [
      {
        before: { cp: 100, bestMove: "d2d4" },
        after: { cp: -300 },
      },
      {},
      {},
    ]);
    const client = makeFakeClient(responder);
    const controller = new AbortController();

    await expect(
      analyzeGame(
        client,
        pgn,
        { kind: "verified", signal: controller.signal },
        (progress) => {
          if (progress.stage === "verify" && progress.done === 1) {
            controller.abort();
          }
        }
      )
    ).rejects.toMatchObject({ name: "AbortError" });
    const verifyCalls = client.calls.filter(
      (c) => c.commands.at(-1) === "go nodes 900000"
    );
    expect(verifyCalls).toHaveLength(1);
  });
});

describe("grading v2 fields", () => {
  it("move record includes reason, expectedLoss, accuracy, pvGapWin, playedBest, isBestEquivalent, verified, engineNodes", async () => {
    const pgn = "1. e4";
    const positions = positionsFor(pgn);
    const client = makeFakeClient(
      makePositionResponder(positions, [
        {
          before: { cp: 30, bestMove: "e2e4", second: { cp: -120, move: "d2d4" } },
          after: { cp: 20 },
        },
      ])
    );

    const analysis = await analyzeGame(client, pgn, { kind: "quick", depth: 12 });
    const move = analysis[0];
    expect(move).toMatchObject({
      playedBest: true,
      isBestEquivalent: true,
      verified: false,
      classification: "Book",
      reason: "book",
    });
    expect(typeof move.expectedLoss).toBe("number");
    expect(move.expectedLoss).toBeGreaterThanOrEqual(0);
    expect(typeof move.accuracy).toBe("number");
    expect(move.accuracy).toBeGreaterThanOrEqual(0);
    expect(move.accuracy).toBeLessThanOrEqual(100);
    expect(move.pvGapWin === null || typeof move.pvGapWin === "number").toBe(true);
    expect(move.engineNodes).toBeNull();
  });

  it("forced move gets accuracy 100 and classification Forced", async () => {
    // Position where white has only one legal move: Kh1, Pg2 vs Kh3, Qg3 - actually construct.
    // Simple forced: 7k/8/8/8/8/8/6q1/7K w - - 0 1 has moves? maybe K moves limited. Easier use a known forced line.
    // Use a FEN where only king move exists: 7k/8/8/8/8/8/5q2/7K w - - 0 1 => Kg1 only? Qg2+ covers g1? Let's compute mentally: K h1, Q f2 attacks g1,g2,g3,h2 etc; king can go? h1 squares: g1 attacked by q? Qf2 attacks g1 diagonal? no, f2-g1 is diagonal yes (g1 is one step down-right from f2? f2 to g1 is SE) so Q attacks g1. g2 attacked (queen on f2). h2 attacked. So only? maybe none -> checkmate. Need forced not mate.
    // Easier: use real game but mock legalCount by using position with one legal move via PGN is hard.
    // Instead construct by calling analyzeGame on a PGN that leads to forced move is tricky.
    // Use direct FEN-like approach via custom pgn? No.
    // Simpler: use a position with one legal move: "8/8/8/8/8/1k6/8/K1r5 w - - 0 1" (white Ka1, black Kb3 Rc1) white moves: Ka1-b? no, b1 attacked by c1 rook? c1 attacks b1 yes, a2 attacked by b3. So no moves - stalemate/checkmate. 
    // Another: "8/8/8/8/8/8/1r6/K6k w - - 0 1" white Ka1, black Rb2 Kh1 - Ka1 has no moves (a2 attacked by b2, b1 attacked by b2, b2 occupied). mate.
    // Use "8/8/8/8/8/8/K1r5/7k b - - 0 1"? not easy. 
    // Practical: make a mini game where a move is forced. Example: "1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7#" includes forced? No.
    // Easier to test via reclassifyAfterVerification with legalCount 1.
    const fenBefore = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    const chess = new Chess(fenBefore);
    const move = chess.move("e4");
    const fenAfter = chess.fen();
    const entry = {
      moveNumber: 1, san: "e4", color: "w", from: "e2", to: "e4",
      fenBefore, fenAfter, evalBefore: 0, evalAfter: 0, bestMove: "e2e4",
      secondMove: null, winRateLoss: 0, classification: "Best",
      mateBefore: null, mateAfter: null, mateInOne: null, legalCount: 1, onlyMoveGap: 0,
      rating: 1500, engineNodes: 100000,
    };
    const updated = reclassifyAfterVerification(entry, {
      searchBefore: { bestMove: "e2e4", score: 20, mate: null, second: null },
      evalAfter: { score: 20, mate: null },
      sans: ["e4"],
      ply: 0,
    });
    expect(updated.classification).toBe("Forced");
    expect(updated.accuracy).toBe(100);
    expect(updated.reason).toBe("forced");
  });

  it("missed mate in one becomes Miss reason missed-mate", async () => {
    const fenBefore = "6k1/5ppp/8/8/8/8/5PPP/6KQ w - - 0 1"; // Qh1 can mate? Qxh7# not from h1; but there is mate in one: Qa8? no. Let's use a clear one.
    // Simple: 6k1/5ppp/8/8/8/8/8/4R1K1 w - - 0 1 => Re8#
    const mateFen = "6k1/5ppp/8/8/8/8/8/4R1K1 w - - 0 1";
    const chess = new Chess(mateFen);
    const bad = chess.move("Kf1"); // misses Re8#
    const fenAfter = chess.fen();
    const entry = {
      moveNumber: 1, san: "Kf1", color: "w", from: "g1", to: "f1",
      fenBefore: mateFen, fenAfter,
      evalBefore: 100000, evalAfter: 0, bestMove: "e1e8",
      secondMove: null, winRateLoss: 50, classification: "Blunder",
      mateBefore: 1, mateAfter: null, mateInOne: "Re8#", legalCount: 10, onlyMoveGap: 0,
      rating: 1500, engineNodes: 100000,
    };
    const updated = reclassifyAfterVerification(entry, {
      searchBefore: { bestMove: "e1e8", score: 100000, mate: 1, second: { score: 200, mate: null, move: "g1f1" } },
      evalAfter: { score: 200, mate: null },
      sans: ["Kf1"],
      ply: 0,
    });
    expect(updated.classification).toBe("Miss");
    expect(updated.reason).toBe("missed-mate");
  });
});
