import { barPercent, normalizeEvalShape } from "./evaluation.js";

/*
 * Build the review eval graph from analyzed positions.
 *
 * Every point is a White-relative bar value (White advantage above 50, Black
 * below, mate pinned to 0/100). A move's classification/critical marker is
 * attached to the resulting position at the same ply.
 *
 * Non-enumerable `analysis.positions` metadata is lost when a record is
 * serialized to IndexedDB, so archived games fall back to the first entry's
 * evalBefore plus each entry's evalAfter.
 */
export function buildEvalGraphPoints(analysis) {
  if (!Array.isArray(analysis) || analysis.length === 0) return [];
  const positions = Array.isArray(analysis.positions) ? analysis.positions : null;
  if (positions && positions.length > 0) {
    return positions.map((position, index) => {
      const ev = normalizeEvalShape(
        position?.eval ?? { cp: position?.evalCp, mate: position?.mate }
      );
      return {
        ply: Number.isFinite(position?.ply) ? position.ply : index,
        value: barPercent(ev),
        cls: index > 0 ? analysis[index - 1]?.classification ?? null : null,
        critical: index > 0 ? Boolean(analysis[index - 1]?.critical) : false,
        mate: ev.mate,
      };
    });
  }

  const first = analysis[0];
  const start = normalizeEvalShape({
    cp: first?.evalBefore ?? 0,
    mate: first?.mateBefore ?? null,
  });
  const points = [
    {
      ply: 0,
      value: barPercent(start),
      cls: null,
      critical: false,
      mate: start.mate,
    },
  ];
  analysis.forEach((move, index) => {
    const ev = normalizeEvalShape({
      cp: move?.evalAfter ?? 0,
      mate: move?.mateAfter ?? null,
    });
    points.push({
      ply: index + 1,
      value: barPercent(ev),
      cls: move?.classification ?? null,
      critical: Boolean(move?.critical),
      mate: ev.mate,
    });
  });
  return points;
}

export function graphCursorPoint(points, ply) {
  if (!Array.isArray(points) || points.length === 0) return null;
  const target = Number.isFinite(Number(ply)) ? Number(ply) : 0;
  return points.find((point) => point.ply === target) ?? points[0];
}

export function graphPlyFromRatio(ratio, total) {
  const max = Number.isFinite(Number(total)) ? Math.max(0, Math.round(Number(total))) : 0;
  if (max <= 0) return 0;
  const clamped = Math.min(1, Math.max(0, Number.isFinite(Number(ratio)) ? Number(ratio) : 0));
  return Math.round(clamped * max);
}
