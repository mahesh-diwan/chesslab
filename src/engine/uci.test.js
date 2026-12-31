import { describe, it, expect } from "vitest";
import { parseUciInfo, parseUciBestMove, parseUciIdName } from "./uci.js";
import { MATE_CP } from "./evaluation.js";

const WHITE_FEN =
  "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const BLACK_FEN =
  "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1";

describe("UCI info parsing", () => {
  it("parses depth, seldepth, nodes, nps, time, multipv, pv and cp", () => {
    const parsed = parseUciInfo(
      "info depth 18 seldepth 25 multipv 2 score cp 145 nodes 123456 nps 456789 time 270 pv e2e4 e7e5 g1f3",
      WHITE_FEN
    );
    expect(parsed).toMatchObject({
      depth: 18,
      seldepth: 25,
      multipv: 2,
      nodes: 123456,
      nps: 456789,
      time: 270,
      score: { cp: 145, mate: null },
      bound: null,
      pv: ["e2e4", "e7e5", "g1f3"],
      pvString: "e2e4 e7e5 g1f3",
      move: "e2e4",
    });
  });

  it("normalizes Black-to-move cp and mate scores", () => {
    expect(
      parseUciInfo("info depth 12 score cp 70 pv e7e5", BLACK_FEN).score
    ).toEqual({ cp: -70, mate: null });
    expect(
      parseUciInfo("info depth 12 score mate 3 pv e7e5", BLACK_FEN).score
    ).toEqual({ cp: -MATE_CP, mate: -3 });
    expect(
      parseUciInfo("info depth 12 score mate -2 pv e7e5", BLACK_FEN).score
    ).toEqual({ cp: MATE_CP, mate: 2 });
  });

  it("handles bound flags and info lines without scores", () => {
    expect(
      parseUciInfo("info depth 9 score cp 30 lowerbound pv d2d4", WHITE_FEN)
        .bound
    ).toBe("lower");
    expect(
      parseUciInfo("info depth 9 score cp 30 upperbound pv d2d4", WHITE_FEN)
        .bound
    ).toBe("upper");
    const noScore = parseUciInfo("info depth 4 nodes 120", WHITE_FEN);
    expect(noScore.score).toBeNull();
    expect(noScore.pv).toEqual([]);
  });

  it("returns null for non-info messages", () => {
    expect(parseUciInfo("bestmove e2e4", WHITE_FEN)).toBeNull();
    expect(parseUciInfo("", WHITE_FEN)).toBeNull();
  });
});

describe("UCI bestmove and id parsing", () => {
  it("parses bestmove and ponder", () => {
    expect(parseUciBestMove("bestmove e2e4 ponder e7e5")).toEqual({
      bestMove: "e2e4",
      ponder: "e7e5",
    });
    expect(parseUciBestMove("bestmove (none)")).toEqual({
      bestMove: null,
      ponder: null,
    });
    expect(parseUciBestMove("info depth 1")).toBeNull();
  });

  it("parses engine id name", () => {
    expect(parseUciIdName("id name Stockfish 19 Full WASM")).toBe(
      "Stockfish 19 Full WASM"
    );
    expect(parseUciIdName("id author Stockfish team")).toBeNull();
  });
});
