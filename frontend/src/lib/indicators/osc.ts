import { OHLCV, Lines } from "./trend";
import { atr, ema, highest, lowest, nan, onValid, rma, sma, stdev } from "./stats";

export const rsi = (c: number[], n: number): number[] => {
  const g = nan(c.length), l = nan(c.length);
  for (let i = 1; i < c.length; i++) { const d = c[i] - c[i - 1]; g[i] = Math.max(d, 0); l[i] = Math.max(-d, 0); }
  const ag = rma(g, n), al = rma(l, n);
  return ag.map((x, i) => (Number.isNaN(x) ? NaN : al[i] === 0 ? (x === 0 ? 50 : 100) : 100 - 100 / (1 + x / al[i])));
};

export function macd(c: number[], fast: number, slow: number, sig: number): Lines {
  const f = ema(c, fast), s = ema(c, slow);
  const line = f.map((x, i) => x - s[i]);
  const signal = onValid(line, (x) => ema(x, sig));
  return { macd: line, signal, hist: line.map((x, i) => x - signal[i]) };
}

export function stoch(d: OHLCV, k: number, dN: number, smooth: number): Lines {
  const hh = highest(d.h, k), ll = lowest(d.l, k);
  const raw = d.c.map((x, i) => (Number.isNaN(hh[i]) ? NaN : hh[i] === ll[i] ? 50 : (100 * (x - ll[i])) / (hh[i] - ll[i])));
  const kk = smooth > 1 ? onValid(raw, (x) => sma(x, smooth)) : raw;
  return { k: kk, d: onValid(kk, (x) => sma(x, dN)) };
}

export function stochRsi(c: number[], rsiN: number, stochN: number, kN: number, dN: number): Lines {
  const r = rsi(c, rsiN), hh = highest(r.map((x) => (Number.isNaN(x) ? 0 : x)), stochN), ll = lowest(r.map((x) => (Number.isNaN(x) ? 0 : x)), stochN);
  const first = r.findIndex((x) => !Number.isNaN(x));
  const raw = r.map((x, i) => (first < 0 || i < first + stochN - 1 ? NaN : hh[i] === ll[i] ? 0 : (100 * (x - ll[i])) / (hh[i] - ll[i])));
  const k = onValid(raw, (x) => sma(x, kN));
  return { k, d: onValid(k, (x) => sma(x, dN)) };
}

export function cci(d: OHLCV, n: number): number[] {
  const tp = d.c.map((x, i) => (d.h[i] + d.l[i] + x) / 3), m = sma(tp, n), out = nan(tp.length);
  for (let i = n - 1; i < tp.length; i++) {
    let dev = 0; for (let j = i - n + 1; j <= i; j++) dev += Math.abs(tp[j] - m[i]);
    dev /= n; out[i] = dev === 0 ? 0 : (tp[i] - m[i]) / (0.015 * dev);
  }
  return out;
}

export const williamsR = (d: OHLCV, n: number): number[] => {
  const hh = highest(d.h, n), ll = lowest(d.l, n);
  return d.c.map((x, i) => (hh[i] === ll[i] ? -50 : (-100 * (hh[i] - x)) / (hh[i] - ll[i])));
};

export const roc = (c: number[], n: number): number[] => c.map((x, i) => (i < n ? NaN : ((x - c[i - n]) / c[i - n]) * 100));

export function bollinger(c: number[], n: number, mult: number): Lines {
  const mid = sma(c, n), sd = stdev(c, n);
  return { mid, upper: mid.map((x, i) => x + mult * sd[i]), lower: mid.map((x, i) => x - mult * sd[i]) };
}

export function keltner(d: OHLCV, n: number, atrN: number, mult: number): Lines {
  const mid = ema(d.c, n), a = atr(d.h, d.l, d.c, atrN);
  return { mid, upper: mid.map((x, i) => x + mult * a[i]), lower: mid.map((x, i) => x - mult * a[i]) };
}

export function donchian(d: OHLCV, n: number): Lines {
  const upper = highest(d.h, n), lower = lowest(d.l, n);
  return { upper, lower, mid: upper.map((x, i) => (x + lower[i]) / 2) };
}

export const obv = (d: OHLCV): number[] => {
  const out = nan(d.c.length); let acc = 0; out[0] = 0;
  for (let i = 1; i < d.c.length; i++) { acc += d.c[i] > d.c[i - 1] ? d.v[i] : d.c[i] < d.c[i - 1] ? -d.v[i] : 0; out[i] = acc; }
  return out;
};

export function mfi(d: OHLCV, n: number): number[] {
  const tp = d.c.map((x, i) => (d.h[i] + d.l[i] + x) / 3), out = nan(tp.length);
  for (let i = n; i < tp.length; i++) {
    let pos = 0, neg = 0;
    for (let j = i - n + 1; j <= i; j++) { const f = tp[j] * d.v[j]; if (tp[j] > tp[j - 1]) pos += f; else if (tp[j] < tp[j - 1]) neg += f; }
    out[i] = neg === 0 ? (pos === 0 ? 50 : 100) : 100 - 100 / (1 + pos / neg);
  }
  return out;
}

/** Visible-range volume profile from kline volume spread uniformly over each candle's high-low (approximation: no tick data). */
export function volumeProfile(d: OHLCV, from: number, to: number, rows: number): { price: number; vol: number }[] {
  let lo = Infinity, hi = -Infinity;
  for (let i = from; i <= to; i++) { lo = Math.min(lo, d.l[i]); hi = Math.max(hi, d.h[i]); }
  if (!(hi > lo)) return [];
  const step = (hi - lo) / rows, vols = new Array<number>(rows).fill(0);
  for (let i = from; i <= to; i++) {
    const a = Math.min(rows - 1, Math.floor((d.l[i] - lo) / step)), b = Math.min(rows - 1, Math.floor((d.h[i] - lo) / step));
    for (let r = a; r <= b; r++) vols[r] += d.v[i] / (b - a + 1);
  }
  return vols.map((vol, r) => ({ price: lo + (r + 0.5) * step, vol }));
}
