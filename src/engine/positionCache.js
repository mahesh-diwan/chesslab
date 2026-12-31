import { canonicalFenKey } from "./evaluation.js";

/*
 * Small LRU position-evaluation cache keyed by the canonical position
 * (placement, side, castling, en-passant), engine flavor, MultiPV and search
 * budget type. A cached result is reused only when its budget is at least as
 * strong as the requested budget.
 */
export function createPositionCache({ maxEntries = 600 } = {}) {
  const entries = new Map();
  let hits = 0;
  let misses = 0;

  function keyFor(fen, { engineType = "quick", multipv = 1, qualityType = "movetime" } = {}) {
    return `${engineType}|${multipv}|${qualityType}|${canonicalFenKey(fen)}`;
  }

  function get(fen, options = {}) {
    const key = keyFor(fen, options);
    const entry = entries.get(key);
    const requested = Number(options.quality);
    if (
      !entry ||
      !Number.isFinite(entry.quality) ||
      (Number.isFinite(requested) && requested > 0 && entry.quality < requested)
    ) {
      misses += 1;
      return null;
    }
    hits += 1;
    entries.delete(key);
    entries.set(key, entry);
    // Clone nested arrays/objects so callers cannot mutate cached values.
    const value = entry.value;
    return {
      ...value,
      pvTokens: Array.isArray(value.pvTokens) ? [...value.pvTokens] : value.pvTokens,
      second: value.second ? { ...value.second } : value.second,
      lines: Array.isArray(value.lines)
        ? value.lines.map((line) => ({
            ...line,
            pv: Array.isArray(line.pv) ? [...line.pv] : line.pv,
          }))
        : value.lines,
      fromCache: true,
    };
  }

  function set(fen, options = {}, value) {
    if (maxEntries <= 0 || !value) return;
    const key = keyFor(fen, options);
    const quality = Number(options.quality);
    if (!Number.isFinite(quality) || quality <= 0) return;
    const existing = entries.get(key);
    if (existing && existing.quality >= quality) {
      // Keep a stronger result; touch it for LRU order.
      entries.delete(key);
      entries.set(key, existing);
      return;
    }
    entries.delete(key);
    entries.set(key, { quality, value });
    while (entries.size > maxEntries) {
      const oldest = entries.keys().next().value;
      entries.delete(oldest);
    }
  }

  function stats() {
    return { hits, misses, size: entries.size, maxEntries };
  }

  function clear() {
    entries.clear();
    hits = 0;
    misses = 0;
  }

  return { get, set, stats, clear, keyFor };
}
