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

/**
 * Chart catch-up for the append path. The chart paints on rAF, which browsers pause in background tabs, so several candles can be
 * pushed between two paints. Re-send everything from the last candle the chart already holds (it may have received its final close
 * meanwhile) to the end, chronologically; `series.update` replaces the same time and appends a newer one, so no duplicates.
 * `cvdBase` = cumulative delta *before* the chart's last candle; returns the base to keep for the new last candle.
 */
export function tailSync(k: Kline[], chartLen: number, cvdBase: number, delta: (x: Kline) => number): { rows: Kline[]; cvd: number[]; cvdBase: number } {
  let acc = cvdBase;
  const rows = k.slice(Math.max(0, Math.min(chartLen, k.length) - 1)), cvd = rows.map((x) => (acc += delta(x)));
  return { rows, cvd, cvdBase: acc - delta(k[k.length - 1]) };
}
