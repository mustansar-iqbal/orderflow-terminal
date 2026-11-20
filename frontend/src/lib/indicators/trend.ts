import { ema, sma, wma } from "./ma";
import { atr, highest, lowest, nan, rma, stdev, trueRange } from "./stats";

export interface OHLCV { t: number[]; o: number[]; h: number[]; l: number[]; c: number[]; v: number[]; tb: number[] }
export type Lines = Record<string, number[]>;

/** Session VWAP, resets at 00:00 UTC. Uses typical price × volume (kline resolution, not tick VWAP). */
export const vwap = (d: OHLCV, anchorIdx = 0, sessionReset = true): number[] => {
  const out = nan(d.c.length);
  let pv = 0, vv = 0, day = -1;
  for (let i = Math.max(0, anchorIdx); i < d.c.length; i++) {
    const dd = Math.floor(d.t[i] / 86400000);
    if (sessionReset && dd !== day) { pv = 0; vv = 0; day = dd; }
    const tp = (d.h[i] + d.l[i] + d.c[i]) / 3;
    pv += tp * d.v[i]; vv += d.v[i];
    out[i] = vv > 0 ? pv / vv : tp;
  }
  return out;
};

export function supertrend(d: OHLCV, n: number, mult: number): Lines {
  const a = atr(d.h, d.l, d.c, n), len = d.c.length;
  const up = nan(len), dn = nan(len);
  let fu = NaN, fl = NaN, dir = 1;
  for (let i = 0; i < len; i++) {
    if (Number.isNaN(a[i])) continue;
    const mid = (d.h[i] + d.l[i]) / 2, bu = mid + mult * a[i], bl = mid - mult * a[i];
    const pfu = fu, pfl = fl;
    fu = Number.isNaN(pfu) || bu < pfu || d.c[i - 1] > pfu ? bu : pfu;
    fl = Number.isNaN(pfl) || bl > pfl || d.c[i - 1] < pfl ? bl : pfl;
    if (!Number.isNaN(pfu)) { if (dir === 1 && d.c[i] < fl) dir = -1; else if (dir === -1 && d.c[i] > fu) dir = 1; }
    if (dir === 1) up[i] = fl; else dn[i] = fu;
  }
  return { up, down: dn };
}

/** Ichimoku lines. Spans are shifted forward by `disp` bars relative to the source index (output extended). */
export function ichimoku(d: OHLCV, conv: number, base: number, spanB: number, disp: number): Lines {
  const mid = (n: number) => { const hh = highest(d.h, n), ll = lowest(d.l, n); return hh.map((x, i) => (x + ll[i]) / 2); };
  const tenkan = mid(conv), kijun = mid(base), sb = mid(spanB);
  const sa = tenkan.map((x, i) => (x + kijun[i]) / 2);
  const shift = (a: number[]) => { const o = nan(a.length); for (let i = 0; i + disp < a.length; i++) o[i + disp] = a[i]; return o; };
  const chikou = nan(d.c.length);
  for (let i = disp; i < d.c.length; i++) chikou[i - disp] = d.c[i];
  return { tenkan, kijun, spanA: shift(sa), spanB: shift(sb), chikou };
}

export function psar(d: OHLCV, step: number, max: number): number[] {
  const len = d.c.length, out = nan(len);
  if (len < 2) return out;
  let long = d.c[1] >= d.c[0], af = step, ep = long ? d.h[0] : d.l[0], sar = long ? d.l[0] : d.h[0];
  out[0] = sar;
  for (let i = 1; i < len; i++) {
    sar = sar + af * (ep - sar);
    if (long) {
      sar = Math.min(sar, d.l[i - 1], i > 1 ? d.l[i - 2] : d.l[i - 1]);
      if (d.l[i] < sar) { long = false; sar = ep; ep = d.l[i]; af = step; }
      else if (d.h[i] > ep) { ep = d.h[i]; af = Math.min(af + step, max); }
    } else {
      sar = Math.max(sar, d.h[i - 1], i > 1 ? d.h[i - 2] : d.h[i - 1]);
      if (d.h[i] > sar) { long = true; sar = ep; ep = d.h[i]; af = step; }
      else if (d.l[i] < ep) { ep = d.l[i]; af = Math.min(af + step, max); }
    }
    out[i] = sar;
  }
  return out;
}

export function dmi(d: OHLCV, n: number, adxN: number): Lines {
  const len = d.c.length, pdm = nan(len), mdm = nan(len);
  pdm[0] = mdm[0] = 0;
  for (let i = 1; i < len; i++) {
    const up = d.h[i] - d.h[i - 1], dn = d.l[i - 1] - d.l[i];
    pdm[i] = up > dn && up > 0 ? up : 0; mdm[i] = dn > up && dn > 0 ? dn : 0;
  }
  const tr = rma(trueRange(d.h, d.l, d.c), n), p = rma(pdm, n), m = rma(mdm, n);
  const plus = p.map((x, i) => (100 * x) / tr[i]), minus = m.map((x, i) => (100 * x) / tr[i]);
  const dx = plus.map((x, i) => { const s = x + minus[i]; return s === 0 ? 0 : (100 * Math.abs(x - minus[i])) / s; });
  return { plus, minus, adx: rma(dx, adxN) };
}

export { ema, sma, wma, stdev };
