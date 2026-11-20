/** Pure viewport maths for the main chart. Chart wiring lives in PriceChart.tsx. */

/** Logical range spanning `bars` logical units, ending `off` bars of future space right of the newest candle (index len-1).
 *  `from` is clamped so a short history is not squeezed into the right-hand corner. */
export function viewRange(len: number, bars: number, off: number): { from: number; to: number } {
  const to = len - 1 + off;
  return { from: Math.max(to - bars, -0.5), to };
}

/** scrollPosition() = bars between the newest candle and the right edge; negative = newest candle scrolled off-screen. */
export const isAway = (scrollPos: number | null): boolean => scrollPos !== null && scrollPos < 0;

/** True while the user is dragging/wheeling/pinching any chart. Follower charts (CVD, indicator panes) may push their range back to the
 *  main chart only then. Their range events can also arrive a frame late, and re-applying a stale range to the main chart cancels its
 *  scroll animation (Go to Live) and fights live follow. */
export const input = { gesture: false };

/** Index of the candle whose open time is nearest `ms` (times ascending). -1 when empty. */
export function indexAtTime(times: ArrayLike<number>, ms: number): number {
  let lo = 0, hi = times.length - 1;
  if (hi < 0) return -1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (times[mid] < ms) lo = mid + 1; else hi = mid; }
  return lo > 0 && ms - times[lo - 1] < times[lo] - ms ? lo - 1 : lo;
}

/** Remembered view in time terms, so it survives a data reset (reconnect snapshot) or a timeframe change. */
export interface Anchor { symbol: string; step: number; centerMs: number; bars: number; away: boolean }

/** Time of a (possibly fractional / out-of-range) logical index; extrapolates past the ends by `step`. `at(i)` = open time of candle i. */
export function timeAtIndex(len: number, at: (i: number) => number, idx: number, step: number): number {
  const last = len - 1, i = Math.round(idx);
  return i > last ? at(last) + (i - last) * step : i < 0 ? at(0) + i * step : at(i);
}

export function makeAnchor(r: { from: number; to: number }, len: number, at: (i: number) => number, step: number, symbol: string, away: boolean): Anchor | null {
  return len ? { symbol, step, centerMs: timeAtIndex(len, at, (r.from + r.to) / 2, step), bars: r.to - r.from, away } : null;
}

/** Range to apply after the data was replaced. Away from live => same centre time (and same zoom if the timeframe is unchanged);
 *  following live => the latest candle with the same zoom (default zoom when the timeframe changed). */
export function restoreRange(a: Anchor | null, symbol: string, times: ArrayLike<number>, step: number, defBars: number, off: number): { from: number; to: number } {
  if (!a || a.symbol !== symbol || !times.length) return viewRange(times.length, defBars, off);
  const bars = a.step === step ? a.bars : defBars;
  if (!a.away) return viewRange(times.length, bars, off);
  const c = indexAtTime(times, a.centerMs) + (a.centerMs > times[times.length - 1] ? (a.centerMs - times[times.length - 1]) / step : 0);
  return { from: c - bars / 2, to: c + bars / 2 };
}
