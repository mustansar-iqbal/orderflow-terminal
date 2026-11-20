import type { Kline } from "../store";
import { DAY_MS, sessionStart } from "./profile";

export type LevelKind = "pd" | "pw" | "sess" | "ib" | "or";
/** A horizontal level starting at `from` (epoch ms) and running to the right edge. `forming` = its source window is still open, so the value can still move. */
export interface Level { id: string; kind: LevelKind; label: string; price: number; from: number; forming: boolean }
export interface LevelCfg { pd: boolean; pw: boolean; sess: boolean; ib: boolean; or: boolean; ibMin: number; orMin: number }

const WEEK_MS = 7 * DAY_MS;
/** Monday 00:00 UTC (1970-01-05 was a Monday). */
export const weekStart = (t: number) => Math.floor((t - 4 * DAY_MS) / WEEK_MS) * WEEK_MS + 4 * DAY_MS;

function range(k: readonly Kline[], from: number, to: number): { hi: number; lo: number; n: number; lastT: number } | null {
  let hi = -Infinity, lo = Infinity, n = 0, lastT = 0;
  for (const x of k) { if (x[0] < from) continue; if (x[0] >= to) break; if (x[2] > hi) hi = x[2]; if (x[3] < lo) lo = x[3]; n++; lastT = x[0]; }
  return n ? { hi, lo, n, lastT } : null;
}

/** Reference levels from the loaded candles (ascending). `ms` = candle length. Levels whose source window is not (even partly) loaded are omitted, never guessed:
 *  a partly loaded previous day would give a wrong high/low, so a window must start at or before its first loaded candle's period. */
export function computeLevels(k: readonly Kline[], ms: number, cfg: LevelCfg): Level[] {
  if (!k.length) return [];
  const first = k[0][0], now = k[k.length - 1][0], d0 = sessionStart(now), w0 = weekStart(now), out: Level[] = [];
  const add = (kind: LevelKind, name: string, from: number, to: number, windowEnd: number) => {
    if (first > from) return; // window starts before the loaded history
    const r = range(k, from, to); if (!r) return;
    const forming = now < windowEnd - ms;
    out.push({ id: `${kind}H`, kind, label: `${name} H`, price: r.hi, from, forming }, { id: `${kind}L`, kind, label: `${name} L`, price: r.lo, from, forming });
  };
  if (cfg.pd && ms < DAY_MS) add("pd", "PD", d0 - DAY_MS, d0, d0);
  if (cfg.pd && ms >= DAY_MS && k.length > 1) { const p = k[k.length - 2]; out.push({ id: "pdH", kind: "pd", label: "PD H", price: p[2], from: p[0], forming: false }, { id: "pdL", kind: "pd", label: "PD L", price: p[3], from: p[0], forming: false }); }
  if (cfg.pw && ms < WEEK_MS) add("pw", "PW", w0 - WEEK_MS, w0, w0);
  if (ms < DAY_MS) {
    if (cfg.sess) add("sess", "Sess", d0, d0 + DAY_MS, d0 + DAY_MS);
    if (cfg.ib) { const w = Math.max(cfg.ibMin * 60_000, ms); add("ib", "IB", d0, d0 + w, d0 + w); }
    if (cfg.or) { const w = Math.max(cfg.orMin * 60_000, ms); add("or", "OR", d0, d0 + w, d0 + w); }
  }
  return out;
}
