import { describe, it, expect } from "vitest";
import {
  buildEvalGraphPoints,
  graphCursorPoint,
  graphPlyFromRatio,
} from "./reviewGraph.js";

function move(overrides = {}) {
  return {
    classification: "Good",
    critical: false,
    evalBefore: 0,
    mateBefore: null,
    evalAfter: 0,
    mateAfter: null,
    ...overrides,
  };
}

describe("review eval graph", () => {
  it("builds one point per analyzed position and keeps White-positive orientation", () => {
    const analysis = [
      move({ evalBefore: 0, evalAfter: 300, classification: "Best" }),
      move({ evalBefore: 300, evalAfter: -300, classification: "Blunder" }),
    ];
    analysis.positions = [
      { ply: 0, eval: { cp: 0, mate: null } },
      { ply: 1, eval: { cp: 300, mate: null } },
      { ply: 2, eval: { cp: -300, mate: null } },
    ];

    const points = buildEvalGraphPoints(analysis);
    expect(points).toHaveLength(3);
    expect(points.map((p) => p.ply)).toEqual([0, 1, 2]);
    expect(points[0].value).toBe(50);
    expect(points[1].value).toBeGreaterThan(50);
    expect(points[2].value).toBeLessThan(50);
    expect(points.map((p) => p.cls)).toEqual([null, "Best", "Blunder"]);
    expect(points[0].critical).toBe(false);
  });

  it("marks critical moves on the resulting position and handles mate extremes", () => {
    const analysis = [
      move({ evalAfter: 0, mateAfter: null, classification: "Best" }),
      move({
        evalAfter: 100000,
        mateAfter: 1,
        classification: "Miss",
        critical: true,
      }),
    ];
    analysis.positions = [
      { ply: 0, eval: { cp: 0, mate: null } },
      { ply: 1, eval: { cp: 0, mate: null } },
      { ply: 2, eval: { cp: 100000, mate: 1 } },
    ];

    const points = buildEvalGraphPoints(analysis);
    expect(points[1].critical).toBe(false);
    expect(points[2]).toMatchObject({
      ply: 2,
      value: 100,
      cls: "Miss",
      critical: true,
      mate: 1,
    });
  });

  it("falls back to evalBefore/evalAfter when serialized positions metadata is gone", () => {
    const analysis = [
      move({
        evalBefore: -250,
        mateBefore: null,
        evalAfter: -100000,
        mateAfter: -2,
        classification: "Blunder",
        critical: true,
      }),
    ];
    // Simulates an archived record after structured clone/IndexedDB.
    const clone = JSON.parse(JSON.stringify(analysis));
    expect(clone.positions).toBeUndefined();

    const points = buildEvalGraphPoints(clone);
    expect(points).toHaveLength(2);
    expect(points[0].value).toBeLessThan(50);
    expect(points[1]).toMatchObject({
      ply: 1,
      value: 0,
      cls: "Blunder",
      critical: true,
      mate: -2,
    });
  });

  it("syncs cursor points and click mapping to analyzed plies", () => {
    const points = [
      { ply: 0, value: 50 },
      { ply: 1, value: 70 },
      { ply: 2, value: 20 },
    ];
    expect(graphCursorPoint(points, 2)).toEqual({ ply: 2, value: 20 });
    expect(graphCursorPoint(points, 99)).toEqual({ ply: 0, value: 50 });
    expect(graphPlyFromRatio(0, 2)).toBe(0);
    expect(graphPlyFromRatio(0.24, 2)).toBe(0);
    expect(graphPlyFromRatio(0.26, 2)).toBe(1);
    expect(graphPlyFromRatio(0.75, 2)).toBe(2);
    expect(graphPlyFromRatio(1.5, 2)).toBe(2);
    expect(graphPlyFromRatio(0.5, 0)).toBe(0);
  });
});
