import type { Cell, FpCandle } from "./footprint";

/** Volume-at-price built ONLY from executed-trade footprint candles (live.fp). A candle without trade coverage contributes nothing:
 *  profiles never use OHLCV and never invent a bid/ask split. Levels are grouped-tick indices (price = level * group * tick). */
export type Prof = Map<number, Cell>;
export interface ProfStats { poc: number; vah: number; val: number; total: number; buy: number; sell: number; lo: number; hi: number; max: number; inVa: number }

export const DAY_MS = 86_400_000;

/** Add `cs` into a profile (mutates and returns `into`). */
export function mergeProfile(cs: Iterable<FpCandle>, into: Prof = new Map()): Prof {
  for (const c of cs) for (const [l, [b, a]] of c.levels) { const x = into.get(l); if (x) { x[0] += b; x[1] += a; } else into.set(l, [b, a]); }
  return into;
}

/** Re-bin to coarser rows (n source levels per row) for drawing; stats are always computed on the un-binned profile. */
export function rebin(p: Prof, n: number): Prof {
  if (n <= 1) return p;
  const out: Prof = new Map();
  for (const [l, [b, a]] of p) { const k = Math.floor(l / n), x = out.get(k); if (x) { x[0] += b; x[1] += a; } else out.set(k, [b, a]); }
  return out;
}

/**
 * POC + value area. Value area follows the standard (CME) rule: start at the POC and repeatedly add the two rows above or the two below,
 * whichever pair holds more volume (ties go up), until the area holds >= `pct` of total volume. Rows with no trades inside the range count as 0 volume.
 * POC ties resolve to the level nearest the middle of the profile so the result does not depend on Map insertion order.
 */
export function profStats(p: Prof, pct = 0.7): ProfStats | null {
  if (!p.size) return null;
  let lo = Infinity, hi = -Infinity, total = 0, buy = 0, sell = 0;
  for (const [l, [b, a]] of p) { if (l < lo) lo = l; if (l > hi) hi = l; sell += b; buy += a; }
  total = buy + sell;
  if (!(total > 0)) return null;
  const n = hi - lo + 1, v = new Float64Array(n);
  for (const [l, [b, a]] of p) v[l - lo] = b + a;
  const mid = (n - 1) / 2; let pi = 0, max = -1;
  for (let i = 0; i < n; i++) if (v[i] > max || (v[i] === max && Math.abs(i - mid) < Math.abs(pi - mid))) { max = v[i]; pi = i; }
  let u = pi, d = pi, acc = v[pi]; const target = Math.min(1, Math.max(0.01, pct)) * total;
  while (acc < target && (u < n - 1 || d > 0)) {
    const up = u < n - 1 ? v[u + 1] + (u + 2 < n ? v[u + 2] : 0) : -1, dn = d > 0 ? v[d - 1] + (d - 2 >= 0 ? v[d - 2] : 0) : -1;
    if (up >= dn) { for (let k = 0; k < 2 && u < n - 1; k++) { u++; acc += v[u]; } } else { for (let k = 0; k < 2 && d > 0; k++) { d--; acc += v[d]; } }
  }
  return { poc: pi + lo, vah: u + lo, val: d + lo, total, buy, sell, lo, hi, max, inVa: acc };
}

/**
 * High / low volume nodes. HVN = local maximum within ±win rows holding >= hvnRatio × the mean traded-row volume; LVN = local minimum (a row that
 * traded, but <= lvnRatio × the mean) strictly inside the profile with more volume on both sides. Heuristic, display-only.
 */
export function nodes(p: Prof, hvnRatio = 1.5, lvnRatio = 0.5, win = 2): { hvn: number[]; lvn: number[] } {
  const s = profStats(p, 1); if (!s) return { hvn: [], lvn: [] };
  const n = s.hi - s.lo + 1, v = new Float64Array(n); let traded = 0;
  for (const [l, [b, a]] of p) { v[l - s.lo] = b + a; if (b + a > 0) traded++; }
  const mean = s.total / Math.max(1, traded), hvn: number[] = [], lvn: number[] = [];
  for (let i = 0; i < n; i++) {
    if (!(v[i] > 0)) continue;
    let isMax = true, isMin = true, hiL = false, hiR = false;
    for (let j = Math.max(0, i - win); j <= Math.min(n - 1, i + win); j++) {
      if (j === i) continue;
      if (v[j] > v[i] || (v[j] === v[i] && j < i)) isMax = false;
      if (v[j] < v[i] || (v[j] === v[i] && j < i)) isMin = false;
      if (v[j] > v[i]) { if (j < i) hiL = true; else hiR = true; }
    }
    if (isMax && v[i] >= hvnRatio * mean) hvn.push(i + s.lo);
    else if (isMin && hiL && hiR && v[i] <= lvnRatio * mean) lvn.push(i + s.lo);
  }
  return { hvn, lvn };
}

export const sessionStart = (t: number, offsetMs = 0) => Math.floor((t - offsetMs) / DAY_MS) * DAY_MS + offsetMs;

export interface Session { start: number; end: number; candles: FpCandle[] }
/** Split ascending candles into UTC-day sessions (offsetMs shifts the session open). */
export function sessionsOf(cs: readonly FpCandle[], offsetMs = 0): Session[] {
  const out: Session[] = [];
  for (const c of cs) {
    const s = sessionStart(c.t, offsetMs), last = out[out.length - 1];
    if (last && last.start === s) last.candles.push(c); else out.push({ start: s, end: s + DAY_MS, candles: [c] });
  }
  return out;
}

export interface DevPt { t: number; poc: number; vah: number; val: number }
interface DevState { base: Prof; n: number; out: DevPt[] }
/** Developing POC / VAH / VAL of one session: the stats of everything traded up to and including each candle. Closed candles are computed once and
 *  cached; only the forming (last) candle is recomputed per call. `salt` must change whenever the underlying trades are replaced (snapshot, group). */
export class Developing {
  private st = new Map<number, DevState>(); private salt = "";
  of(sess: Session, pct: number, salt: string): DevPt[] {
    const key = `${salt}|${pct}`; if (key !== this.salt) { this.st.clear(); this.salt = key; }
    const cs = sess.candles; let s = this.st.get(sess.start);
    if (!s || s.n > cs.length - 1) { s = { base: new Map(), n: 0, out: [] }; this.st.set(sess.start, s); }
    while (s.n < cs.length - 1) { mergeProfile([cs[s.n]], s.base); const st = profStats(s.base, pct); if (st) s.out.push({ t: cs[s.n].t, poc: st.poc, vah: st.vah, val: st.val }); s.n++; }
    const last = cs[cs.length - 1], cur = profStats(mergeProfile([last], mergeProfile([], new Map([...s.base].map(([l, c]) => [l, [c[0], c[1]] as Cell])))), pct);
    return cur ? [...s.out, { t: last.t, poc: cur.poc, vah: cur.vah, val: cur.val }] : s.out;
  }
}
