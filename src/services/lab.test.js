import { describe, it, expect } from "vitest";
import {
  isValidFen,
  parseEditorFen,
  setPieceOnFen,
  setSideToMove,
  applyEditorDrop,
  clearBoardFen,
  startFen,
  parseShareHash,
  buildShareUrl,
} from "./lab.js";
import { START_FEN } from "./test-utils.js";

const CLEAR_W = "4k3/8/8/8/8/8/8/4K3 w - - 0 1";
const CLEAR_B = "4k3/8/8/8/8/8/8/4K3 b - - 0 1";

describe("start and clear FEN", () => {
  it("returns the standard start position", () => {
    expect(startFen()).toBe(START_FEN);
    expect(isValidFen(startFen())).toBe(true);
  });

  it("clears to only the two kings and keeps the chosen turn", () => {
    expect(clearBoardFen()).toBe(CLEAR_W);
    expect(clearBoardFen("w")).toBe(CLEAR_W);
    expect(clearBoardFen("b")).toBe(CLEAR_B);
    expect(isValidFen(clearBoardFen())).toBe(true);
    expect(isValidFen(clearBoardFen("b"))).toBe(true);
    expect(clearBoardFen("x")).toBe(CLEAR_W);
  });
});

describe("isValidFen", () => {
  it("accepts standard and edited positions with both kings", () => {
    expect(isValidFen(START_FEN)).toBe(true);
    expect(isValidFen(CLEAR_W)).toBe(true);
    expect(isValidFen("4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1")).toBe(true);
  });

  it("rejects malformed or illegal FEN strings", () => {
    expect(isValidFen(null)).toBe(false);
    expect(isValidFen("")).toBe(false);
    expect(isValidFen("not a fen")).toBe(false);
    expect(isValidFen("4k3/8/8/8/8/8/8/8 w - - 0 1")).toBe(false);
    expect(isValidFen("8/8/8/8/8/8/8/4K3 w - - 0 1")).toBe(false);
    expect(isValidFen("4k3/8/8/8/8/8/8/4K3")).toBe(false);
    expect(isValidFen("4k3/8/8/8/8/8/8/4K3 w - - 0 1 extra")).toBe(false);
    expect(isValidFen("4k3/8/8/8/8/8/8/4K3 x - - 0 1")).toBe(false);
    expect(isValidFen("4k3/8/8/8/8/8/8/4K3 w J - 0 1")).toBe(false);
    expect(isValidFen("4k3/8/8/8/8/8/8/4K3 w KQkqK - 0 1")).toBe(false);
    expect(isValidFen("4k3/8/8/8/8/8/8/4K3 w - e3 0 1")).toBe(false);
    expect(isValidFen("4k3/8/8/8/8/8/8/4K3 w - - x 1")).toBe(false);
    expect(isValidFen("4k3/8/8/8/8/8/8/4KK2 w - - 0 1")).toBe(false);
    expect(isValidFen("4k3/9/8/8/8/8/8/4K3 w - - 0 1")).toBe(false);
    expect(isValidFen("4k3/7/8/8/8/8/8/4K3 w - - 0 1")).toBe(false);
    expect(isValidFen("4k3/8/8/8/8/8/8/4K3 w - - 0 1")).toBe(true);
  });
});

describe("parseEditorFen", () => {
  it("parses pieces, turn, castling and en passant", () => {
    const parsed = parseEditorFen(START_FEN);
    expect(parsed.turn).toBe("w");
    expect(parsed.castling).toBe("KQkq");
    expect(parsed.ep).toBe("-");
    expect(Object.keys(parsed.board)).toHaveLength(32);
    expect(parsed.board.a1).toEqual({ type: "r", color: "w" });
    expect(parsed.board.e1).toEqual({ type: "k", color: "w" });
    expect(parsed.board.d8).toEqual({ type: "q", color: "b" });
    expect(parsed.board.e8).toEqual({ type: "k", color: "b" });
    expect(parsed.board.e4).toBeUndefined();
  });

  it("parses custom ranks", () => {
    const parsed = parseEditorFen("4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1");
    expect(Object.keys(parsed.board).sort()).toEqual(["a1", "e1", "e8", "h1"]);
    expect(parsed.board.a1).toEqual({ type: "r", color: "w" });
    expect(parsed.board.e1).toEqual({ type: "k", color: "w" });
    expect(parsed.board.h1).toEqual({ type: "r", color: "w" });
    expect(parsed.board.e8).toEqual({ type: "k", color: "b" });
    expect(parsed.castling).toBe("KQ");
  });

  it("returns null for invalid FEN", () => {
    expect(parseEditorFen("bad")).toBeNull();
    expect(parseEditorFen("8/8/8/8/8/8/8/8 w - - 0 1")).toBeNull();
  });
});

describe("setPieceOnFen", () => {
  it("places a piece, preserves turn, and clears castling and ep", () => {
    const result = setPieceOnFen(START_FEN, "d5", { type: "n", color: "w" });
    expect(result).toBe(
      "rnbqkbnr/pppppppp/8/3N4/8/8/PPPPPPPP/RNBQKBNR w - - 0 1",
    );
    expect(isValidFen(result)).toBe(true);
    const parsed = parseEditorFen(result);
    expect(parsed.board.d5).toEqual({ type: "n", color: "w" });
    expect(parsed.turn).toBe("w");
    expect(parsed.castling).toBe("-");
    expect(parsed.ep).toBe("-");
  });

  it("preserves black turn when editing", () => {
    const result = setPieceOnFen(clearBoardFen("b"), "a1", {
      type: "r",
      color: "w",
    });
    expect(result).toBe("4k3/8/8/8/8/8/8/R3K3 b - - 0 1");
    expect(isValidFen(result)).toBe(true);
  });

  it("removes a piece and clears castling and ep", () => {
    const result = setPieceOnFen(START_FEN, "d8", null);
    expect(result).toBe(
      "rnb1kbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w - - 0 1",
    );
    const parsed = parseEditorFen(result);
    expect(parsed.board.d8).toBeUndefined();
    expect(parsed.castling).toBe("-");
    expect(parsed.ep).toBe("-");
  });

  it("rejects removing or replacing a king and adding a second king", () => {
    expect(setPieceOnFen(START_FEN, "e1", null)).toBeNull();
    expect(
      setPieceOnFen(START_FEN, "e8", { type: "q", color: "w" }),
    ).toBeNull();
    expect(
      setPieceOnFen(START_FEN, "e2", { type: "k", color: "w" }),
    ).toBeNull();
    expect(
      setPieceOnFen(clearBoardFen(), "e8", { type: "k", color: "w" }),
    ).toBeNull();
  });

  it("rejects invalid squares, pieces and FEN", () => {
    expect(setPieceOnFen(START_FEN, "z9", { type: "n", color: "w" })).toBeNull();
    expect(setPieceOnFen(START_FEN, "d5", { type: "x", color: "w" })).toBeNull();
    expect(setPieceOnFen(START_FEN, "d5", { type: "n", color: "x" })).toBeNull();
    expect(setPieceOnFen("bad", "d5", { type: "n", color: "w" })).toBeNull();
    expect(setPieceOnFen(START_FEN, "d5", { type: "n", color: "w" })).not.toBeNull();
  });
});

describe("setSideToMove", () => {
  it("changes the side to move and keeps the rest", () => {
    expect(setSideToMove(START_FEN, "b")).toBe(
      "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1",
    );
    expect(setSideToMove(clearBoardFen(), "b")).toBe(CLEAR_B);
    expect(setSideToMove(clearBoardFen("b"), "w")).toBe(CLEAR_W);
  });

  it("rejects invalid turns and FEN", () => {
    expect(setSideToMove(START_FEN, "x")).toBeNull();
    expect(setSideToMove(START_FEN, null)).toBeNull();
    expect(setSideToMove("bad", "b")).toBeNull();
  });
});

describe("applyEditorDrop", () => {
  it("moves a piece from to to, clears castling and ep, and keeps turn", () => {
    const result = applyEditorDrop(START_FEN, "e2", "e4");
    expect(result).toBe(
      "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR w - - 0 1",
    );
    const parsed = parseEditorFen(result);
    expect(parsed.board.e4).toEqual({ type: "p", color: "w" });
    expect(parsed.board.e2).toBeUndefined();
    expect(parsed.castling).toBe("-");
    expect(parsed.ep).toBe("-");
  });

  it("replaces the occupant of the destination square", () => {
    const fen = "4k3/8/8/8/8/8/4r3/4K3 w - - 0 1";
    const result = applyEditorDrop(fen, "e1", "e2");
    expect(result).toBe("4k3/8/8/8/8/8/4K3/8 w - - 0 1");
    const parsed = parseEditorFen(result);
    expect(parsed.board.e2).toEqual({ type: "k", color: "w" });
    expect(parsed.board.e1).toBeUndefined();
  });

  it("drops a rook onto an occupied enemy square and clears castling", () => {
    const result = applyEditorDrop(START_FEN, "a1", "a8");
    const parsed = parseEditorFen(result);
    expect(parsed.board.a8).toEqual({ type: "r", color: "w" });
    expect(parsed.board.a1).toBeUndefined();
    expect(parsed.castling).toBe("-");
    expect(parsed.turn).toBe("w");
    expect(isValidFen(result)).toBe(true);
  });

  it("rejects empty sources, bad squares, king removal and invalid FEN", () => {
    expect(applyEditorDrop(CLEAR_W, "a2", "a4")).toBeNull();
    expect(applyEditorDrop(START_FEN, "z9", "e4")).toBeNull();
    expect(applyEditorDrop(START_FEN, "e2", "z9")).toBeNull();
    expect(applyEditorDrop(START_FEN, "d1", "e8")).toBeNull();
    expect(applyEditorDrop("bad", "e2", "e4")).toBeNull();
  });
});

describe("share hash helpers", () => {
  it("parses an encoded FEN hash and ignores other params", () => {
    const hash = `#fen=${encodeURIComponent(START_FEN)}`;
    expect(parseShareHash(hash)).toEqual({ fen: START_FEN, mode: "analyse" });
    expect(parseShareHash(`#foo=1&fen=${encodeURIComponent(START_FEN)}&mode=edit`))
      .toEqual({ fen: START_FEN, mode: "analyse" });
  });

  it("returns nulls for missing, invalid or malformed hashes", () => {
    expect(parseShareHash("")).toEqual({ fen: null, mode: null });
    expect(parseShareHash("#other=1")).toEqual({ fen: null, mode: null });
    expect(parseShareHash("#fen=not-a-fen")).toEqual({
      fen: null,
      mode: null,
    });
    expect(parseShareHash("#fen=%E0%A4%A")).toEqual({
      fen: null,
      mode: null,
    });
    expect(parseShareHash(null)).toEqual({ fen: null, mode: null });
  });

  it("builds a share URL on the path and replaces existing query/hash", () => {
    expect(buildShareUrl("https://example.test/lab", START_FEN)).toBe(
      `https://example.test/lab#fen=${encodeURIComponent(START_FEN)}`,
    );
    expect(
      buildShareUrl("https://example.test/lab?x=1#fen=old", START_FEN),
    ).toBe(`https://example.test/lab#fen=${encodeURIComponent(START_FEN)}`);
  });

  it("round-trips through buildShareUrl and parseShareHash", () => {
    const url = buildShareUrl("https://example.test/lab", clearBoardFen("b"));
    const hash = new URL(url).hash;
    expect(parseShareHash(hash)).toEqual({
      fen: CLEAR_B,
      mode: "analyse",
    });
  });
});
