import { describe, it, expect } from "vitest";
import { Chess } from "chess.js";
import { detectMoveMotifs, describeMoveMotifs } from "./motifs.js";
import { START_FEN } from "./test-utils.js";

const FOOLS_MATE_FEN =
  "rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2";
const MISSED_MATE_FEN =
  "r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5Q2/PPPP1PPP/RNB1K1NR w KQkq - 4 4";
const FORK_FEN = "k2q3r/8/8/4N3/8/8/8/K7 w - - 0 1";
const KING_FORK_FEN = "3q3k/8/8/4N3/8/8/8/K7 w - - 0 1";
const PROMOTION_FEN = "7k/4P3/8/8/8/8/8/K7 w - - 0 1";
const HANGING_FEN = "7k/8/6p1/8/8/8/8/K2Q4 w - - 0 1";
const PIN_FEN = "4k3/8/2n5/8/2B5/8/8/4K3 w - - 0 1";
const CAPTURE_KNIGHT_FEN = "k7/8/3n4/4P3/8/8/8/K7 w - - 0 1";
const PAWN_TRADE_FEN = "k7/8/8/3p4/4P3/8/8/K7 w - - 0 1";
const UNDEFENDED_ROOK_FEN = "r6k/1P6/8/8/8/8/6b1/4K3 w - - 0 1";

function entryFrom(fenBefore, uci, overrides = {}) {
  const chess = new Chess(fenBefore);
  const before = chess.fen();
  const move = chess.move(uci);
  return {
    san: move.san,
    color: move.color,
    from: move.from,
    to: move.to,
    fenBefore: before,
    fenAfter: chess.fen(),
    classification: "Good",
    ...overrides,
  };
}

describe("detectMoveMotifs", () => {
  it("detects checkmate", () => {
    const motifs = detectMoveMotifs(FOOLS_MATE_FEN, "d8h4");
    expect(motifs).toEqual(["checkmate"]);
  });

  it("detects promotion", () => {
    const motifs = detectMoveMotifs(PROMOTION_FEN, "e7e8q");
    expect(motifs).toContain("promotion");
    expect(motifs).not.toContain("checkmate");
    expect(motifs).not.toContain("fork");
  });

  it("detects a knight fork on queen and rook", () => {
    const motifs = detectMoveMotifs(FORK_FEN, "e5f7");
    expect(motifs).toContain("fork");
    expect(motifs).not.toContain("checkmate");
  });

  it("counts a check plus a piece as a fork", () => {
    const motifs = detectMoveMotifs(KING_FORK_FEN, "e5f7");
    expect(motifs).toContain("fork");
  });

  it("detects a pin by a slider", () => {
    const motifs = detectMoveMotifs(PIN_FEN, "c4b5");
    expect(motifs).toContain("pin");
    expect(motifs).not.toContain("fork");
    expect(motifs).not.toContain("hangingPiece");
  });

  it("detects a hanging moved piece after a blunder", () => {
    const motifs = detectMoveMotifs(HANGING_FEN, "d1h5");
    expect(motifs).toContain("hangingPiece");
    expect(motifs).not.toContain("fork");
  });

  it("detects won material on a favourable capture", () => {
    const motifs = detectMoveMotifs(CAPTURE_KNIGHT_FEN, "e5d6");
    expect(motifs).toContain("wonMaterial");
  });

  it("does not mark an equal pawn trade as wonMaterial", () => {
    const motifs = detectMoveMotifs(PAWN_TRADE_FEN, "e4d5");
    expect(motifs).not.toContain("wonMaterial");
  });

  it("marks an undefended equal-value capture of 3+ points as wonMaterial", () => {
    const motifs = detectMoveMotifs(UNDEFENDED_ROOK_FEN, "b7a8q");
    expect(motifs).toContain("wonMaterial");
    expect(motifs).toContain("promotion");
    expect(motifs).toContain("fork");
  });

  it("flags onlyMove from onlyMoveGap >= 8", () => {
    expect(
      detectMoveMotifs(START_FEN, "e2e4", { onlyMoveGap: 8 }),
    ).toContain("onlyMove");
    expect(
      detectMoveMotifs(START_FEN, "e2e4", { onlyMoveGap: 7 }),
    ).not.toContain("onlyMove");
  });

  it("returns no motifs for a quiet move and for invalid input", () => {
    expect(detectMoveMotifs(START_FEN, "e2e4")).toEqual([]);
    expect(detectMoveMotifs(START_FEN, "e2e5")).toEqual([]);
    expect(detectMoveMotifs("not a fen", "e2e4")).toEqual([]);
  });

  it("accepts descriptive options and tolerates missing options", () => {
    expect(detectMoveMotifs(START_FEN, "e2e4", null)).toEqual([]);
    expect(
      detectMoveMotifs(START_FEN, "e2e4", {
        classification: "Forced",
        mateInOne: null,
        legalCount: 1,
      }),
    ).not.toContain("onlyMove");
    expect(
      detectMoveMotifs(START_FEN, "e2e4", {
        classification: "Best",
        mateInOne: "Qh5#",
        legalCount: 1,
        onlyMoveGap: 8,
      }),
    ).toContain("onlyMove");
  });
});

describe("describeMoveMotifs", () => {
  it("explains a missed mate in one", () => {
    const entry = entryFrom(MISSED_MATE_FEN, "b1c3", {
      classification: "Miss",
      bestMove: "f3f7",
      mateInOne: "Qxf7#",
    });
    const result = describeMoveMotifs({ entry, index: 0, analysis: [entry] });
    expect(result.sentence).toBe("Best was Qxf7#: mate in one.");
    expect(result.chips).toContain("missedMate");
    expect(result.chips.length).toBeLessThanOrEqual(2);
  });

  it("explains a best-move fork after a blunder", () => {
    const entry = entryFrom(FORK_FEN, "a1b1", {
      classification: "Blunder",
      bestMove: "e5f7",
    });
    const result = describeMoveMotifs({ entry, index: 0, analysis: [entry] });
    expect(result.sentence).toBe("Best was Nf7: forks queen and rook.");
    expect(result.chips).toEqual(["fork"]);
  });

  it("explains a best-move promotion", () => {
    const entry = entryFrom(PROMOTION_FEN, "a1b1", {
      classification: "Mistake",
      bestMove: "e7e8q",
    });
    const result = describeMoveMotifs({ entry, index: 0, analysis: [entry] });
    expect(result.sentence).toBe("Best was e8=Q+: promotes.");
    expect(result.chips).toEqual(["promotion"]);
  });

  it("explains a best-move checkmate", () => {
    const entry = entryFrom(FOOLS_MATE_FEN, "a7a6", {
      classification: "Mistake",
      bestMove: "d8h4",
    });
    const result = describeMoveMotifs({ entry, index: 0, analysis: [entry] });
    expect(result.sentence).toBe("Best was Qh4#: checkmate.");
    expect(result.chips).toEqual(["checkmate"]);
  });

  it("falls back to Best was <san>. for a quiet best move", () => {
    const entry = entryFrom(START_FEN, "a2a3", {
      classification: "Mistake",
      bestMove: "e2e4",
    });
    const result = describeMoveMotifs({ entry, index: 0, analysis: [entry] });
    expect(result.sentence).toBe("Best was e4.");
    expect(result.chips).toEqual([]);
  });

  it("handles a bad move without a usable bestMove", () => {
    const entry = entryFrom(START_FEN, "a2a3", {
      classification: "Blunder",
      bestMove: null,
    });
    expect(describeMoveMotifs({ entry, index: 0 })).toEqual({
      chips: [],
      sentence: "A better move was available.",
    });
    const none = entryFrom(START_FEN, "a2a3", {
      classification: "Mistake",
      bestMove: "(none)",
    });
    expect(describeMoveMotifs({ entry: none, index: 0 })).toEqual({
      chips: [],
      sentence: "A better move was available.",
    });
  });

  it("falls back when fenBefore is invalid or the best move is illegal", () => {
    const invalidFen = {
      san: "e4",
      from: "e2",
      to: "e4",
      fenBefore: "not a fen",
      classification: "Mistake",
      bestMove: "e2e4",
    };
    expect(
      describeMoveMotifs({ entry: invalidFen, index: 0, analysis: [invalidFen] }),
    ).toEqual({
      chips: [],
      sentence: "A better move was available.",
    });

    const illegalBest = entryFrom(START_FEN, "a2a3", {
      classification: "Mistake",
      bestMove: "e2e5",
    });
    expect(
      describeMoveMotifs({ entry: illegalBest, index: 0, analysis: [illegalBest] }),
    ).toEqual({
      chips: [],
      sentence: "A better move was available.",
    });
  });

  it("explains a good played fork", () => {
    const entry = entryFrom(FORK_FEN, "e5f7", {
      classification: "Best",
      bestMove: "e5f7",
    });
    const result = describeMoveMotifs({ entry, index: 0, analysis: [entry] });
    expect(result.sentence).toBe("Nf7: forks queen and rook.");
    expect(result.chips).toEqual(["fork"]);
  });

  it("explains a good played checkmate", () => {
    const entry = entryFrom(FOOLS_MATE_FEN, "d8h4", {
      classification: "Great",
      bestMove: "d8h4",
    });
    const result = describeMoveMotifs({ entry, index: 0, analysis: [entry] });
    expect(result.sentence).toBe("Qh4#: checkmate.");
    expect(result.chips).toEqual(["checkmate"]);
  });

  it("uses Quiet improvement. for a good quiet move", () => {
    const entry = entryFrom(START_FEN, "e2e4", {
      classification: "Good",
      bestMove: "e2e4",
    });
    const result = describeMoveMotifs({ entry, index: 0, analysis: [entry] });
    expect(result.sentence).toBe("Quiet improvement.");
    expect(result.chips).toEqual([]);
  });

  it("works for old entries without fenAfter", () => {
    const full = entryFrom(FORK_FEN, "e5f7", { classification: "Best" });
    const { fenAfter: _ignored, ...entry } = full;
    const result = describeMoveMotifs({ entry, index: 0, analysis: [entry] });
    expect(result.sentence).toBe("Nf7: forks queen and rook.");
    expect(result.chips).toEqual(["fork"]);
  });

  it("caps chips at two even when the best move has more motifs", () => {
    const entry = entryFrom(UNDEFENDED_ROOK_FEN, "e1d1", {
      classification: "Mistake",
      bestMove: "b7a8q",
    });
    const result = describeMoveMotifs({ entry, index: 0, analysis: [entry] });
    expect(result.chips).toHaveLength(2);
    expect(result.chips).toEqual(["fork", "promotion"]);
    expect(result.sentence).toBe(
      "Best was bxa8=Q+: forks king and bishop.",
    );
  });

  it("does not flag missedMate on a good move", () => {
    const entry = entryFrom(MISSED_MATE_FEN, "b1c3", {
      classification: "Good",
      bestMove: "f3f7",
      mateInOne: "Qxf7#",
    });
    const result = describeMoveMotifs({ entry, index: 0, analysis: [entry] });
    expect(result.chips).not.toContain("missedMate");
  });
});
