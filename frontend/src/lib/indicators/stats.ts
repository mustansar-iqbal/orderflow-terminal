import { ema, sma } from "./ma";

export const nan = (n: number) => new Array<number>(n).fill(NaN);

/** Wilder's smoothing (RMA): seeded with the SMA of the first n values (NaN-prefixed input supported). */
export const rma = (v: number[], n: number): number[] => {
  const out = nan(v.length);
  let first = v.findIndex((x) => !Number.isNaN(x));
  if (first < 0 || first + n > v.length) return out;
  let prev = 0;
  for (let i = first; i < first + n; i++) prev += v[i];
  prev /= n;
  out[first + n - 1] = prev;
  for (let i = first + n; i < v.length; i++) { prev = (prev * (n - 1) + v[i]) / n; out[i] = prev; }
  return out;
};

/** Population standard deviation over a rolling window (same convention as TradingView's ta.stdev). */
export const stdev = (v: number[], n: number): number[] => {
  const out = nan(v.length), m = sma(v, n);
  for (let i = n - 1; i < v.length; i++) {
    let s = 0;
    for (let j = i - n + 1; j <= i; j++) s += (v[j] - m[i]) ** 2;
    out[i] = Math.sqrt(s / n);
  }
  return out;
};

export const highest = (v: number[], n: number): number[] => {
  const out = nan(v.length);
  for (let i = n - 1; i < v.length; i++) { let m = -Infinity; for (let j = i - n + 1; j <= i; j++) m = Math.max(m, v[j]); out[i] = m; }
  return out;
};
export const lowest = (v: number[], n: number): number[] => {
  const out = nan(v.length);
  for (let i = n - 1; i < v.length; i++) { let m = Infinity; for (let j = i - n + 1; j <= i; j++) m = Math.min(m, v[j]); out[i] = m; }
  return out;
};

/** True range series. */
export const trueRange = (h: number[], l: number[], c: number[]): number[] =>
  h.map((hi, i) => (i === 0 ? hi - l[i] : Math.max(hi - l[i], Math.abs(hi - c[i - 1]), Math.abs(l[i] - c[i - 1]))));

export const atr = (h: number[], l: number[], c: number[], n: number) => rma(trueRange(h, l, c), n);

/** Apply a smoother to the valid (non-NaN) suffix of a series and re-align the result. */
export const onValid = (v: number[], fn: (x: number[]) => number[]): number[] => {
  const first = v.findIndex((x) => !Number.isNaN(x)), out = nan(v.length);
  if (first >= 0) fn(v.slice(first)).forEach((x, i) => { out[first + i] = x; });
  return out;
};

export { ema, sma };
