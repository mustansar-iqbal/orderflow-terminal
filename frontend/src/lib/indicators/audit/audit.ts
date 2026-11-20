/** PHASE 0 AUDIT HELPERS (test support only — nothing in the app imports this file).
 *  Measures, per indicator output line, properties a backtester depends on:
 *   - lag:        how many bars AFTER bar j the value at index j keeps changing (0 = final at its own bar; prefix-invariant)
 *   - horizon:    largest distance d such that changing ONLY bar j+d changes the value at j (true dependence on future data)
 *   - firstValid: first finite index (warm-up)
 *   - convergence: bars after an arbitrary start until values match a long-history run (start-offset sensitivity)
 *  Data is synthetic and seeded: runs are deterministic. */
import type { Kline } from "../../../store";
import { toOhlcv, type IndicatorDef, sanitizeParams } from "..";

export const mulberry32 = (seed: number) => () => {
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

export const MIN = 60_000, DAY = 86_400_000;

/** Seeded 1m klines with trend / chop / volatility regimes and random taker-buy share. Starts 4h before a UTC midnight so the session VWAP resets mid-series. */
export function genKlines(n: number, seed: number, startT = 20 * 3_600_000, base = 30_000): Kline[] {
  const r = mulberry32(seed), out: Kline[] = [];
  let px = base, drift = 0, vol = 0.0006;
  for (let i = 0; i < n; i++) {
    if (i % 90 === 0) { drift = (r() - 0.5) * 0.0008; vol = 0.0002 + r() * 0.0014; }
    const o = px, c = o * (1 + drift + (r() - 0.5) * 2 * vol);
    const h = Math.max(o, c) * (1 + r() * vol), l = Math.min(o, c) * (1 - r() * vol);
    const v = 1 + r() * 40 * (1 + (i % 90 < 5 ? 3 : 0));
    out.push([startT + i * MIN, o, h, l, c, v, v * (0.2 + 0.6 * r())]);
    px = c;
  }
  return out;
}

export type Out = Record<string, number[]>;
export const calc = (def: IndicatorDef, k: readonly Kline[], p: Record<string, number>): Out => def.calc(toOhlcv(k), p) as Out;
export const same = (a: number, b: number, tol = 1e-9) => (Number.isNaN(a) && Number.isNaN(b)) || a === b || Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));
export const firstFinite = (a: number[]) => a.findIndex((x) => Number.isFinite(x));
export const lastFinite = (a: number[]) => { for (let i = a.length - 1; i >= 0; i--) if (Number.isFinite(a[i])) return i; return -1; };

/** Default params, and a "short" variant (≈40% of default, clamped) so warm-up formulas are exercised with a second set. */
export const paramSets = (def: IndicatorDef) => ({
  default: sanitizeParams(def, {}),
  short: sanitizeParams(def, Object.fromEntries(def.params.map((q) => [q.key, Math.max(q.min, q.def * 0.4)]))),
});

/** lag per line: max over j of (last prefix length m at which value[j] still differs from the full-series value) - j.  0 = prefix-invariant. */
export function prefixLag(def: IndicatorDef, k: readonly Kline[], p: Record<string, number>, minM = 1): Record<string, { maxLag: number; firstIdx: number; count: number }> {
  const full = calc(def, k, p), n = k.length, res: Record<string, { maxLag: number; firstIdx: number; count: number }> = {};
  for (const key of Object.keys(full)) res[key] = { maxLag: 0, firstIdx: -1, count: 0 };
  for (let m = Math.max(1, minM); m < n; m++) {
    const pre = calc(def, k.slice(0, m), p);
    for (const key of Object.keys(full)) for (let j = 0; j < m; j++) {
      if (!same(pre[key][j], full[key][j])) {
        const r = res[key]; r.count++; r.maxLag = Math.max(r.maxLag, m - j);
        if (r.firstIdx < 0 || j < r.firstIdx) r.firstIdx = j;
      }
    }
  }
  return res;
}

/** Replace a single bar with a different valid candle (same time). */
const perturb = (k: readonly Kline[], idx: number, seed: number): Kline[] => {
  const alt = genKlines(1, seed, k[idx][0], k[idx][4] * (0.8 + 0.4 * mulberry32(seed)()))[0];
  const o = k.slice() as Kline[]; o[idx] = [k[idx][0], alt[1], alt[2], alt[3], alt[4], alt[5], alt[6]]; return o;
};

/** horizon per line: largest d (≤ maxD) for which perturbing ONLY bar j+d changes any value at index ≤ j. 0 = no dependence on future bars. */
export function futureHorizon(def: IndicatorDef, k: readonly Kline[], p: Record<string, number>, js: number[], maxD = 80): Record<string, number> {
  const base = calc(def, k, p), res: Record<string, number> = Object.fromEntries(Object.keys(base).map((x) => [x, 0]));
  for (const j of js) for (let d = 1; d <= Math.min(maxD, k.length - 1 - j); d++) {
    const alt = calc(def, perturb(k, j + d, 7 + d), p);
    for (const key of Object.keys(base)) for (let i = 0; i <= j; i++) if (!same(alt[key][i], base[key][i])) { res[key] = Math.max(res[key], d); break; }
  }
  return res;
}

/** Bars after `start` until the start-shifted run matches the long-history run (rel tol) for ALL remaining bars. -1 = never within the data. */
export function convergence(def: IndicatorDef, k: readonly Kline[], p: Record<string, number>, start: number, tol = 1e-6): Record<string, number> {
  const full = calc(def, k, p), cut = calc(def, k.slice(start), p), res: Record<string, number> = {};
  for (const key of Object.keys(full)) {
    let lastBad = -1;
    for (let j = 0; j < cut[key].length; j++) {
      const a = cut[key][j], b = full[key][start + j];
      if (!same(a, b, tol)) lastBad = j; // NaN-vs-finite also counts as "not converged"
    }
    res[key] = lastBad === cut[key].length - 1 ? -1 : lastBad + 1;
  }
  return res;
}

/** Contamination: put NaN into one close; report how many later indices that were finite are now NaN, and whether it never heals. */
export function nanContamination(def: IndicatorDef, k: readonly Kline[], p: Record<string, number>, at: number): Record<string, { lost: number; permanent: boolean }> {
  const base = calc(def, k, p), bad = k.slice() as Kline[];
  bad[at] = [bad[at][0], bad[at][1], bad[at][2], bad[at][3], NaN, bad[at][5], bad[at][6]];
  const out = calc(def, bad, p), res: Record<string, { lost: number; permanent: boolean }> = {};
  for (const key of Object.keys(base)) {
    let lost = 0; for (let i = at + 1; i < k.length; i++) if (Number.isFinite(base[key][i]) && !Number.isFinite(out[key][i])) lost++;
    res[key] = { lost, permanent: Number.isFinite(base[key][k.length - 1]) && !Number.isFinite(out[key][k.length - 1]) };
  }
  return res;
}

/** cyrb53: small, deterministic, dependency-free 53-bit string hash for golden/regression pins (NOT cryptographic). */
export const hash53 = (str: string, seed = 0): string => {
  let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) { const c = str.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
};
