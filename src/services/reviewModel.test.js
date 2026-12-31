import { describe, expect, it } from "vitest";
import { explainReason, keyMoments } from "./reviewModel.js";

describe("explainReason", () => {
  it("maps known reason codes to plain English", () => {
    expect(explainReason("missed-mate", {})).toMatch(/mate/i);
    expect(explainReason("missed-win", {})).toMatch(/win/i);
    expect(explainReason("missed-draw", {})).toMatch(/draw/i);
    expect(explainReason("already-lost", {})).toMatch(/lost/i);
    expect(explainReason("lost-forced-mate", {})).toMatch(/mate/i);
    expect(explainReason("missed-tactic", {})).toMatch(/tactic/i);
    expect(explainReason("missed-opportunity", {})).toMatch(/opportun/i);
    expect(explainReason("brilliant", {})).toMatch(/brilliant|sacrifice|strong/i);
    expect(explainReason("great-only-move", {})).toMatch(/only|great/i);
    expect(explainReason("great-punish", {})).toMatch(/punish|mistake|great/i);
    expect(explainReason("best", {})).toMatch(/best/i);
    expect(explainReason("best-equivalent", {})).toMatch(/best|equivalent|equal/i);
    expect(explainReason("book", {})).toMatch(/book|opening/i);
    expect(explainReason("forced", {})).toMatch(/forced|only legal/i);
    expect(explainReason("excellent", {})).toMatch(/excellent|accurate/i);
    expect(explainReason("good", {})).toMatch(/good|solid/i);
    expect(explainReason("tricky", {})).toMatch(/tricky|hard|tactical/i);
    expect(explainReason("inaccuracy", {})).toMatch(/inaccura/i);
    expect(explainReason("mistake", {})).toMatch(/mistake/i);
    expect(explainReason("blunder", {})).toMatch(/blunder/i);
  });

  it("falls back to classification when reason missing", () => {
    expect(explainReason(undefined, { classification: "Blunder" })).toMatch(/blunder/i);
    expect(explainReason("", { classification: "Best" })).toMatch(/best/i);
    expect(explainReason(undefined, { classification: "Tricky" })).toMatch(/tricky/i);
    expect(explainReason(null, { san: "Qh5" })).toMatch(/Qh5|move/i);
  });

  it("returns a non-empty string for unknown input", () => {
    expect(typeof explainReason("unknown-reason", {})).toBe("string");
    expect(explainReason("unknown-reason", {}).length).toBeGreaterThan(0);
  });
});

describe("keyMoments", () => {
  const analysis = [
    { san: "e4", classification: "Book", reason: "book" },
    { san: "e5", classification: "Best", reason: "best" },
    { san: "Qh5", classification: "Miss", reason: "missed-mate" },
    { san: "Nc6", classification: "Blunder", reason: "blunder" },
    { san: "Bc4", classification: "Mistake", reason: "mistake" },
    { san: "Nf6", classification: "Great", reason: "great-only-move" },
    { san: "Qxf7+", classification: "Brilliant", reason: "brilliant" },
    { san: "Kd8", classification: "Good", reason: "good" },
    { san: "Qf8+", classification: "Best", reason: "best" },
    { san: "Kxf8", classification: "Miss", reason: "missed-opportunity" },
  ];

  it("returns notable moments with index/kind/label", () => {
    const moments = keyMoments(analysis);
    expect(Array.isArray(moments)).toBe(true);
    expect(moments.length).toBeGreaterThan(0);
    for (const m of moments) {
      expect(typeof m.index).toBe("number");
      expect(typeof m.kind).toBe("string");
      expect(typeof m.label).toBe("string");
      expect(m.index).toBeGreaterThanOrEqual(0);
      expect(m.index).toBeLessThan(analysis.length);
    }
  });

  it("includes key kinds and is sorted by board order", () => {
    const moments = keyMoments(analysis);
    const kinds = moments.map((m) => m.kind);
    expect(kinds).toContain("missed-mate");
    expect(kinds).toContain("blunder");
    expect(kinds).toContain("brilliant");
    expect(kinds).toContain("great");
    const indices = moments.map((m) => m.index);
    expect(indices).toEqual([...indices].sort((a, b) => a - b));
  });

  it("includes Tricky moments", () => {
    const moments = keyMoments([
      { san: "e4", classification: "Book", reason: "book" },
      { san: "Nc7+", classification: "Tricky", reason: "tricky" },
      { san: "Kf8", classification: "Best", reason: "best" },
    ]);
    expect(moments.some((m) => m.kind === "tricky" && m.index === 1)).toBe(true);
  });

  it("keeps list small (max 8)", () => {
    const many = Array.from({ length: 40 }, (_, i) => ({
      san: `m${i}`,
      classification: i % 2 === 0 ? "Blunder" : "Mistake",
      reason: i % 2 === 0 ? "blunder" : "mistake",
    }));
    const moments = keyMoments(many);
    expect(moments.length).toBeLessThanOrEqual(8);
  });

  it("handles empty/missing input", () => {
    expect(keyMoments([])).toEqual([]);
    expect(keyMoments(null)).toEqual([]);
    expect(keyMoments(undefined)).toEqual([]);
  });
});
