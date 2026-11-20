import type { Kline } from "../store";
import { atr } from "./indicators/stats";

export type SignalKind = "bullDiv" | "bearDiv" | "buyAbsorb" | "sellAbsorb" | "exhaustUp" | "exhaustDown";
/** potential = detected on a closed candle, not yet followed by enough candles; confirmed = price did not follow the aggressive flow;
 *  failed = price did follow through, so the absorption reading was wrong. Neither is a statement about hidden/iceberg orders. */
export type SignalStatus = "potential" | "confirmed" | "failed";
export interface Signal { kind: SignalKind; i: number; t: number; price: number; status: SignalStatus; detail: string; detectedAt: number }
export interface FlowCfg { lookback: number; deltaZ: number; maxMoveAtr: number; confirm: number; pivot: number; divLookback: number; minCvdPct: number; absorb: boolean; diverge: boolean;
  /** Backtests: the divergence volume baseline uses only candles up to each signal's `detectedAt` (default off = original whole-series mean, live behaviour unchanged). */
  causal?: boolean }
export const DEFAULT_FLOW: FlowCfg = { lookback: 50, deltaZ: 1.5, maxMoveAtr: 0.35, confirm: 2, pivot: 3, divLookback: 40, minCvdPct: 5, absorb: true, diverge: true };

export const KIND_LABEL: Record<SignalKind, string> = {
  bullDiv: "Bullish CVD divergence", bearDiv: "Bearish CVD divergence", buyAbsorb: "Aggressive buying without upward progress",
  sellAbsorb: "Aggressive selling without downward progress", exhaustUp: "Buy-delta exhaustion at new high", exhaustDown: "Sell-delta exhaustion at new low",
};

export const deltaOf = (k: readonly Kline[]) => k.map((x) => 2 * x[6] - x[5]);
const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / (a.length || 1);
const std = (a: number[]) => { const m = mean(a); return Math.sqrt(mean(a.map((x) => (x - m) ** 2))); };

/** Swing pivots confirmed `k` bars after the fact (so they never repaint). */
export function pivots(k: readonly Kline[], strength: number): { highs: number[]; lows: number[] } {
  const highs: number[] = [], lows: number[] = [];
  for (let i = strength; i < k.length - strength; i++) {
    let hi = true, lo = true;
    for (let j = 1; j <= strength; j++) {
      if (k[i][2] <= k[i - j][2] || k[i][2] <= k[i + j][2]) hi = false;
      if (k[i][3] >= k[i - j][3] || k[i][3] >= k[i + j][3]) lo = false;
    }
    if (hi) highs.push(i); if (lo) lows.push(i);
  }
  return { highs, lows };
}

/** Detect from CLOSED candles only: the last element of `k` is the forming candle and is ignored, so signals never repaint. */
export function detectFlow(all: readonly Kline[], cfg: FlowCfg): Signal[] {
  const k = all.slice(0, -1), n = k.length, out: Signal[] = [];
  if (n < Math.max(20, cfg.lookback / 2)) return out;
  const delta = deltaOf(k), cvd: number[] = []; let acc = 0;
  delta.forEach((d) => { acc += d; cvd.push(acc); });
  const a = atr(k.map((x) => x[2]), k.map((x) => x[3]), k.map((x) => x[4]), 14);

  if (cfg.absorb) {
    for (let i = Math.max(14, cfg.lookback); i < n; i++) {
      const win = delta.slice(i - cfg.lookback, i), sd = std(win), mu = mean(win);
      if (!(sd > 0) || !(a[i] > 0)) continue;
      const z = (delta[i] - mu) / sd, dir = Math.sign(delta[i]);
      const progress = ((k[i][4] - k[i][1]) * dir) / a[i];
      if (Math.abs(z) >= cfg.deltaZ && progress <= cfg.maxMoveAtr) {
        const buy = dir > 0, last = n - 1 - i;
        let status: SignalStatus = "potential";
        if (last >= cfg.confirm && cfg.confirm > 0) {
          const fut = k.slice(i + 1, i + 1 + cfg.confirm);
          const followed = buy ? fut.some((x) => x[2] > k[i][2]) : fut.some((x) => x[3] < k[i][3]);
          status = followed ? "failed" : "confirmed";
        }
        out.push({ kind: buy ? "buyAbsorb" : "sellAbsorb", i, t: k[i][0], price: buy ? k[i][2] : k[i][3], status, detectedAt: i,
          detail: `delta z=${z.toFixed(2)} (≥${cfg.deltaZ}), body ${(progress).toFixed(2)}×ATR in delta direction (≤${cfg.maxMoveAtr}); ${status === "potential" ? `awaiting ${cfg.confirm} confirming candle(s)` : status === "confirmed" ? `price did not extend ${buy ? "above the high" : "below the low"} for ${cfg.confirm} candle(s)` : "price followed through afterwards"}` });
      }
      // exhaustion: new 20-bar extreme while delta in that direction fades vs the 3 prior candles
      if (i >= 23) {
        const hh = Math.max(...k.slice(i - 20, i).map((x) => x[2])), ll = Math.min(...k.slice(i - 20, i).map((x) => x[3])), prev = mean(delta.slice(i - 3, i));
        if (k[i][2] > hh && prev >= cfg.deltaZ * sd && delta[i] < 0.5 * prev)
          out.push({ kind: "exhaustUp", i, t: k[i][0], price: k[i][2], status: "potential", detectedAt: i, detail: `new 20-bar high, delta ${delta[i].toFixed(1)} < 50% of prior 3-candle avg ${prev.toFixed(1)}` });
        if (k[i][3] < ll && -prev >= cfg.deltaZ * sd && -delta[i] < 0.5 * -prev)
          out.push({ kind: "exhaustDown", i, t: k[i][0], price: k[i][3], status: "potential", detectedAt: i, detail: `new 20-bar low, sell-delta ${(-delta[i]).toFixed(1)} < 50% of prior 3-candle avg ${(-prev).toFixed(1)}` });
      }
    }
  }

  if (cfg.diverge) {
    const { highs, lows } = pivots(k, cfg.pivot), wholeMean = mean(k.map((x) => x[5]));
    const cumVol: number[] = []; k.reduce((a, x, j) => (cumVol[j] = a + x[5]), 0);
    const avgVolAt = (i2: number) => { if (!cfg.causal) return wholeMean; const d = Math.min(n - 1, i2 + cfg.pivot); return cumVol[d] / (d + 1); };
    const scan = (idx: number[], bear: boolean) => {
      for (let j = 1; j < idx.length; j++) {
        const i1 = idx[j - 1], i2 = idx[j];
        if (i2 - i1 > cfg.divLookback) continue;
        const priceHigher = bear ? k[i2][2] > k[i1][2] : k[i2][3] < k[i1][3];
        const cvdDiff = bear ? cvd[i1] - cvd[i2] : cvd[i2] - cvd[i1]; // positive = CVD diverges from price
        const need = (cfg.minCvdPct / 100) * avgVolAt(i2) * (i2 - i1);
        if (priceHigher && cvdDiff > 0 && cvdDiff >= need)
          out.push({ kind: bear ? "bearDiv" : "bullDiv", i: i2, t: k[i2][0], price: bear ? k[i2][2] : k[i2][3], status: "confirmed", detectedAt: i2 + cfg.pivot,
            detail: `price ${bear ? "higher high" : "lower low"} (${(bear ? k[i1][2] : k[i1][3])} → ${(bear ? k[i2][2] : k[i2][3])}) but CVD ${bear ? "lower" : "higher"} by ${cvdDiff.toFixed(1)} (min ${need.toFixed(1)}) over ${i2 - i1} bars; pivot confirmed ${cfg.pivot} bars later` });
      }
    };
    scan(highs, true); scan(lows, false);
  }
  return out.sort((x, y) => x.i - y.i);
}
