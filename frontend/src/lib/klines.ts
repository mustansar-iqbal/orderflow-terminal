import type { Kline } from "../store";

/** Same OHLCV rules the backend enforces; rows failing them are dropped, never repaired. */
export const validKline = (k: Kline, stepMs: number): boolean =>
  k.length === 7 && k.every(Number.isFinite) && k[0] % stepMs === 0 && Math.min(k[1], k[2], k[3], k[4]) > 0 &&
  k[2] >= Math.max(k[1], k[3], k[4]) && k[3] <= Math.min(k[1], k[2], k[4]) && k[5] >= 0 && k[6] >= 0 && k[6] <= k[5] * (1 + 1e-9);

/** Prepend an older batch: valid rows only, strictly older than what we hold, chronological, no duplicate timestamps. */
export function prependOlder(cur: Kline[], older: Kline[], stepMs: number): Kline[] {
  const first = cur.length ? cur[0][0] : Infinity;
  const seen = new Set<number>();
  const add = older.filter((k) => k[0] < first && validKline(k, stepMs) && !seen.has(k[0]) && !!seen.add(k[0])).sort((a, b) => a[0] - b[0]);
  return add.length ? [...add, ...cur] : cur;
}
