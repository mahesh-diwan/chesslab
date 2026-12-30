import { describe, it, expect } from "vitest";
import {
  normalisePgn,
  hashString,
  gameIdForPgn,
  parsePgnDate,
  buildArchiveRecord,
  sortArchive,
} from "./archive.js";
import { makeAnalysis, makeGameRecord } from "./test-utils.js";

describe("normalisePgn", () => {
  it("trims, converts CRLF to LF, collapses blank runs, and ends with one newline", () => {
    const raw = "  1. e4 e5\r\n\r\n\r\n\r\n2. Nf3 d6  \r\n";
    expect(normalisePgn(raw)).toBe("1. e4 e5\n\n2. Nf3 d6\n");
  });

  it("leaves already normal input unchanged", () => {
    const pgn = "1. e4 e5\n2. Nf3 d6\n";
    expect(normalisePgn(pgn)).toBe(pgn);
  });
});

describe("hashString / gameIdForPgn", () => {
  it("uses deterministic FNV-1a 32-bit hex", () => {
    expect(hashString("")).toBe("811c9dc5");
    expect(hashString("a")).toBe("e40c292c");
    expect(hashString("chess")).toBe(hashString("chess"));
  });

  it("produces the same game id across CRLF and trailing whitespace variants", () => {
    const a = "1. e4 e5\n\n2. Nf3 d6\n";
    const b = "  1. e4 e5\r\n\r\n\r\n2. Nf3 d6\r\n\r\n";
    expect(gameIdForPgn(a)).toBe(gameIdForPgn(b));
    expect(gameIdForPgn(a)).toBe(`g-${hashString(normalisePgn(a))}`);
  });
});

describe("parsePgnDate", () => {
  it("parses YYYY.MM.DD at local noon", () => {
    expect(parsePgnDate("2024.01.15")).toBe(
      new Date(2024, 0, 15, 12, 0, 0).getTime(),
    );
    expect(parsePgnDate("2024.12.31")).toBe(
      new Date(2024, 11, 31, 12, 0, 0).getTime(),
    );
  });

  it("returns null for invalid or out-of-range dates", () => {
    expect(parsePgnDate("2024.02.30")).toBeNull();
    expect(parsePgnDate("2024.13.01")).toBeNull();
    expect(parsePgnDate("0999.01.01")).toBeNull();
    expect(parsePgnDate("not-a-date")).toBeNull();
    expect(parsePgnDate(null)).toBeNull();
    expect(parsePgnDate("")).toBeNull();
  });
});

describe("buildArchiveRecord", () => {
  it("normalises PGN, preserves meta extras, parses playedAt, and computes opening", () => {
    const pgn = "  1. e4 e5 2. Nf3 d6 3. d4 Bg4  \r\n";
    const meta = {
      white: "Alice",
      black: "Bob",
      result: "1-0",
      date: "2024.03.04",
      time: "12:34:56",
      you: "w",
      event: "Local Club",
    };
    const analysis = makeAnalysis(6);
    const now = 999999;
    const record = buildArchiveRecord({
      pgn,
      meta,
      analysis,
      mode: { kind: "quick", depth: 12 },
      lastRun: { ms: 42, label: "Quick d12" },
      now,
    });

    expect(record.id).toBe(gameIdForPgn(pgn));
    expect(record.pgn).toBe(normalisePgn(pgn));
    expect(record.meta).toEqual(meta);
    expect(record.analysis).toEqual(analysis);
    expect(record.mode).toEqual({ kind: "quick", depth: 12 });
    expect(record.lastRun).toEqual({ ms: 42, label: "Quick d12" });
    expect(record.opening).toBe("King's Pawn Opening");
    expect(record.playedAt).toBe(
      new Date(2024, 2, 4, 12, 0, 0).getTime(),
    );
    expect(record.createdAt).toBe(now);
    expect(record.updatedAt).toBe(now);
  });

  it("uses passed opening and existing createdAt/id while updating updatedAt", () => {
    const existing = {
      id: "existing-id",
      createdAt: 1000,
      playedAt: 2000,
    };
    const record = buildArchiveRecord({
      pgn: "1. e4 e5 2. Nf3 d6",
      meta: {
        white: "W",
        black: "B",
        result: "*",
        date: null,
        time: null,
        you: "b",
      },
      analysis: makeAnalysis(4),
      mode: { kind: "quick" },
      lastRun: { ms: 1 },
      opening: "Italian Game",
      now: 5000,
      existing,
    });

    expect(record.id).toBe("existing-id");
    expect(record.opening).toBe("Italian Game");
    expect(record.createdAt).toBe(1000);
    expect(record.playedAt).toBe(2000);
    expect(record.updatedAt).toBe(5000);
  });

  it("fills missing meta keys and preserves extra fields", () => {
    const record = buildArchiveRecord({
      pgn: "1. e4 e5",
      meta: { white: "W", extra: true },
      analysis: makeAnalysis(1),
      mode: null,
      lastRun: null,
      now: 10,
    });
    expect(record.meta).toMatchObject({
      white: "W",
      black: "",
      result: "*",
      date: null,
      time: null,
      you: "w",
      extra: true,
    });
  });
});

describe("sortArchive", () => {
  it("sorts by playedAt fallback createdAt desc, then createdAt desc, then id asc", () => {
    const records = [
      makeGameRecord({ id: "old", playedAt: 1000, createdAt: 5000 }),
      makeGameRecord({ id: "new", playedAt: 3000, createdAt: 1000 }),
      makeGameRecord({ id: "tie-b", playedAt: 2000, createdAt: 100 }),
      makeGameRecord({ id: "tie-a", playedAt: 2000, createdAt: 100 }),
      makeGameRecord({ id: "tie-old", playedAt: 2000, createdAt: 900 }),
      makeGameRecord({ id: "fallback", playedAt: null, createdAt: 2500 }),
    ];
    expect(sortArchive(records).map((r) => r.id)).toEqual([
      "new",
      "fallback",
      "tie-old",
      "tie-a",
      "tie-b",
      "old",
    ]);
  });
});
