import type { Kline } from "../../store";
import type { Pt } from "./tools";

/** Market time (epoch ms) ⇄ fractional bar index. Drawings store time, so they survive pagination (prepended candles shift
 *  indices), gaps in the series, and extend naturally into the future beyond the last candle. */
export function idxOf(k: readonly Kline[], t: number, ms: number): number {
  const n = k.length;
  if (!n) return 0;
  if (t <= k[0][0]) return (t - k[0][0]) / ms;
  if (t >= k[n - 1][0]) return n - 1 + (t - k[n - 1][0]) / ms;
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (k[mid][0] <= t) lo = mid; else hi = mid; }
  return lo + (t - k[lo][0]) / (k[hi][0] - k[lo][0]);
}

export function timeAt(k: readonly Kline[], i: number, ms: number): number {
  const n = k.length;
  if (!n) return 0;
  if (i <= 0) return k[0][0] + i * ms;
  if (i >= n - 1) return k[n - 1][0] + (i - (n - 1)) * ms;
  const lo = Math.floor(i);
  return k[lo][0] + (i - lo) * (k[lo + 1][0] - k[lo][0]);
}

export type Magnet = "off" | "weak" | "strong";
export const WEAK_PX = 12;

/** Snap a point to the nearest OHLC value of the candle under it. `yPx` converts price → pixel so "weak" can use a pixel threshold. */
export function snap(k: readonly Kline[], ms: number, pt: Pt, cursorY: number, yPx: (p: number) => number, mode: Magnet): Pt {
  if (mode === "off" || !k.length) return pt;
  const i = Math.round(idxOf(k, pt.t, ms));
  if (i < 0 || i >= k.length) return pt;
  const c = k[i];
  let best = c[1], bd = Infinity;
  for (const p of [c[1], c[2], c[3], c[4]]) { const d = Math.abs(yPx(p) - cursorY); if (d < bd) { bd = d; best = p; } }
  return mode === "strong" || bd <= WEAK_PX ? { t: c[0], p: best } : pt;
}
