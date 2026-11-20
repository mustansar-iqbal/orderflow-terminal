import type { FpCandle } from "./footprint";
import { DAY_MS, mergeProfile, sessionsOf, sessionStart, type Prof, type Session } from "./profile";
import type { Kline } from "../store";

/** First index whose candle opens at or after `t` (klines are ascending). */
export function lowerBound(k: readonly Kline[], t: number): number {
  let lo = 0, hi = k.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (k[m][0] < t) lo = m + 1; else hi = m; }
  return lo;
}

/** Candles WITH executed-trade data whose open lies in [fromT, toT). Candles without trade coverage are skipped, never filled. */
export function rangeCandles(k: readonly Kline[], fp: ReadonlyMap<number, FpCandle>, fromT: number, toT: number): FpCandle[] {
  const out: FpCandle[] = [];
  for (let i = lowerBound(k, fromT); i < k.length && k[i][0] < toT; i++) { const c = fp.get(k[i][0]); if (c) out.push(c); }
  return out;
}

/** Sessions (UTC days shifted by `offsetMs`) that intersect the klines index range [i0, i1], each with ALL its covered candles (also those off-screen). */
export function visibleSessions(k: readonly Kline[], fp: ReadonlyMap<number, FpCandle>, offsetMs: number, i0: number, i1: number): Session[] {
  if (!k.length) return [];
  const from = sessionStart(k[Math.max(0, i0)][0], offsetMs), to = sessionStart(k[Math.min(k.length - 1, i1)][0], offsetMs) + DAY_MS;
  return sessionsOf(rangeCandles(k, fp, from, to), offsetMs);
}

export type ProfSource = "visible" | "session" | "composite" | "fixed";
export interface SourceProf { prof: Prof; label: string; candles: number }

/** The profile behind each source, shared by the chart layer and the side panel so both always agree. `vis` = klines index range on screen. */
export function sourceProfile(src: ProfSource, k: readonly Kline[], fp: ReadonlyMap<number, FpCandle>, vis: { i0: number; i1: number } | null,
  o: { offsetMs: number; compositeDays: number; fixedFrom: number; fixedTo: number }): SourceProf | null {
  if (!k.length) return null;
  let cs: FpCandle[], label: string;
  switch (src) {
    case "visible": if (!vis) return null; cs = rangeCandles(k, fp, k[Math.max(0, vis.i0)][0], k[Math.min(k.length - 1, vis.i1)][0] + 1); label = "Visible range"; break;
    case "session": { const s = sessionStart(k[k.length - 1][0], o.offsetMs); cs = rangeCandles(k, fp, s, s + DAY_MS); label = "Current session"; break; }
    case "composite": { const s = sessionStart(k[k.length - 1][0], o.offsetMs) - (o.compositeDays - 1) * DAY_MS; cs = rangeCandles(k, fp, s, Infinity); label = `Composite (${o.compositeDays} sessions)`; break; }
    case "fixed": if (!(o.fixedTo > o.fixedFrom)) return null; cs = rangeCandles(k, fp, o.fixedFrom, o.fixedTo); label = "Fixed range"; break;
  }
  if (!cs.length) return null;
  // Merge is O(candles x levels) (~10ms for 7d of 1m): pans/zooms repaint with unchanged data, so reuse while the candle set and trade counts match
  let sig = cs.length * 1e12 + cs[0].t; for (const c of cs) sig += c.trades;
  const hit = memo.get(src);
  if (hit && hit.sig === sig && hit.label === label) return hit.res;
  const res = { prof: mergeProfile(cs), label, candles: cs.length };
  memo.set(src, { sig, label, res });
  return res;
}
const memo = new Map<ProfSource, { sig: number; label: string; res: SourceProf }>(); // ponytail: one entry per source; the visible range changing just misses and recomputes
