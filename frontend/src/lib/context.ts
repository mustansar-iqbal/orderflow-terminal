import type { Kline, LargeTrade } from "../store";
import { ema } from "./indicators/ma";
import { deltaOf, pivots, type Signal } from "./orderflow";
import type { Liq } from "./liq";
import { KIND_LABEL, type Zone } from "./sr";

export type CtxState = "Bullish" | "Bearish" | "Neutral" | "Conflicting evidence" | "Insufficient data";
/** bias: +1 bullish reading, -1 bearish reading, 0 neutral/informational, null = data unavailable (excluded from the vote). */
export interface CtxFactor { id: string; name: string; bias: 1 | 0 | -1 | null; reading: string; detail: string }
/** `pointInTime` (backtests; default off = unchanged live behaviour): only information knowable at the last closed candle may influence the result —
 *  signals not yet detected, and trades/liquidations stamped after `now`, are dropped, and signal `status` (confirmed/failed is decided by LATER candles) is never consulted. */
export interface CtxCfg { imbalance: number; trendBars: number; nearPct: number; recentMin: number; minFactors: number; pointInTime?: boolean }
export const DEFAULT_CTX: CtxCfg = { imbalance: 0.15, trendBars: 50, nearPct: 0.3, recentMin: 15, minFactors: 3 };
export interface CtxInput { klines: readonly Kline[]; imbalance: number | null; bookFresh: boolean; zones: Zone[] | null; trades: LargeTrade[]; liqs: Liq[]; signals: Signal[]; now: number }
export interface CtxResult { state: CtxState; summary: string; factors: CtxFactor[]; bull: number; bear: number }

const CORE = ["structure", "trend", "cvd", "book"];
const usd = (x: number) => (Math.abs(x) >= 1e6 ? `$${(x / 1e6).toFixed(2)}M` : `$${(x / 1e3).toFixed(0)}K`);
const sgn = (x: number): 1 | -1 | 0 => (x > 0 ? 1 : x < 0 ? -1 : 0);

/** Transparent rule-based summary. Every factor lists its inputs; the state is a plain vote over available factors.
 *  It describes conditions — it is NOT a trade recommendation or a probability. */
export function marketContext(i: CtxInput, cfg: CtxCfg): CtxResult {
  const f: CtxFactor[] = [], k = i.klines.slice(0, -1); // closed candles only
  if (cfg.pointInTime) {
    const last = k.length - 1;
    i = { ...i, trades: i.trades.filter((t) => t.ts <= i.now), liqs: i.liqs.filter((l) => l.ts <= i.now),
      signals: i.signals.filter((s) => s.detectedAt <= last).map((s) => ({ ...s, status: "potential" as const })) };
  }
  const add = (id: string, name: string, bias: CtxFactor["bias"], reading: string, detail: string) => f.push({ id, name, bias, reading, detail });
  const n = k.length, N = Math.min(cfg.trendBars, n);

  // price structure from confirmed swing pivots
  if (n >= 30) {
    const { highs, lows } = pivots(k, 3), [h1, h2] = highs.slice(-2), [l1, l2] = lows.slice(-2);
    if (h2 !== undefined && l2 !== undefined && h1 !== undefined && l1 !== undefined) {
      const hh = k[h2][2] > k[h1][2], hl = k[l2][3] > k[l1][3];
      const b = hh && hl ? 1 : !hh && !hl ? -1 : 0;
      add("structure", "Price structure", b, b === 1 ? "Higher highs & higher lows" : b === -1 ? "Lower highs & lower lows" : "Mixed swings",
        `last swing highs ${k[h1][2]} → ${k[h2][2]}, lows ${k[l1][3]} → ${k[l2][3]} (pivot strength 3, confirmed)`);
    } else add("structure", "Price structure", null, "Not enough confirmed swings", "need ≥2 swing highs and ≥2 swing lows");
  } else add("structure", "Price structure", null, "Insufficient candles", `${n} closed candles loaded`);

  // trend: price vs EMA and EMA slope
  if (n >= 20) {
    const e = ema(k.map((x) => x[4]), Math.max(2, Math.min(N, n - 1))), last = e[n - 1], back = e[Math.max(0, n - 1 - Math.min(10, n - 1))];
    if (Number.isFinite(last) && Number.isFinite(back)) {
      const above = k[n - 1][4] > last, rising = last > back, b = above && rising ? 1 : !above && !rising ? -1 : 0;
      add("trend", "Trend", b, b === 1 ? "Price above rising EMA" : b === -1 ? "Price below falling EMA" : "Price/EMA disagree", `EMA(${Math.min(N, n - 1)}) ${last.toFixed(2)}, close ${k[n - 1][4]}, EMA slope ${rising ? "up" : "down"} over 10 candles`);
    } else add("trend", "Trend", null, "EMA not warmed up", `needs more than ${N} candles`);
  } else add("trend", "Trend", null, "Insufficient candles", `${n} closed`);

  // CVD condition over the trend window vs price change
  if (n >= 20) {
    const d = deltaOf(k.slice(-N)), cvdChg = d.reduce((a, b) => a + b, 0), pxChg = k[n - 1][4] - k[n - N][1], vol = k.slice(-N).reduce((a, x) => a + x[5], 0);
    const rel = vol ? cvdChg / vol : 0, strong = Math.abs(rel) >= 0.02;
    const b = !strong ? 0 : sgn(cvdChg) === sgn(pxChg) ? sgn(cvdChg) : 0;
    add("cvd", "CVD condition", strong ? b : 0, !strong ? "CVD roughly flat" : sgn(cvdChg) === sgn(pxChg) ? `CVD ${cvdChg > 0 ? "rising" : "falling"} with price` : `CVD ${cvdChg > 0 ? "rising" : "falling"} against price (divergence)`,
      `net taker delta ${cvdChg.toFixed(1)} = ${(rel * 100).toFixed(1)}% of volume over ${N} candles; price change ${pxChg.toFixed(2)}`);
  } else add("cvd", "CVD condition", null, "Insufficient candles", "");

  // order-book imbalance (top 10 levels, MBP L2 — passive liquidity can be pulled)
  if (i.imbalance === null || !i.bookFresh) add("book", "Order book imbalance", null, "Book unavailable or stale", "no synced depth snapshot");
  else { const b = Math.abs(i.imbalance) >= cfg.imbalance ? sgn(i.imbalance) : 0; add("book", "Order book imbalance", b as CtxFactor["bias"], b === 1 ? "Bid-heavy" : b === -1 ? "Ask-heavy" : "Balanced", `top-10 imbalance ${(i.imbalance * 100).toFixed(1)}% (threshold ±${(cfg.imbalance * 100).toFixed(0)}%); resting orders can be pulled`); }

  // nearby levels (informational, never directional)
  if (!i.zones) add("levels", "Nearby support/resistance", null, "Zones unavailable", "S/R engine not publishing");
  else {
    const near = i.zones.filter((z) => z.status === "intact" && Math.abs(z.dist_pct) <= cfg.nearPct);
    add("levels", "Nearby support/resistance", 0, near.length ? near.map((z) => `${KIND_LABEL[z.kind].toLowerCase()} ${z.center.toFixed(2)} (score ${z.score.toFixed(0)})`).join(", ") : "No intact zone nearby", `within ${cfg.nearPct}% of price; proximity is shown but not counted as a directional vote`);
  }

  // recent large trades + liquidations
  const since = i.now - cfg.recentMin * 60000, rt = i.trades.filter((t) => t.ts >= since);
  const net = rt.reduce((a, t) => a + (t.side === "buy" ? t.usd : -t.usd), 0), gross = rt.reduce((a, t) => a + t.usd, 0);
  if (!rt.length) add("trades", "Recent large trades", 0, "None in window", `last ${cfg.recentMin} min`);
  else { const b = Math.abs(net) / gross >= 0.2 ? sgn(net) : 0; add("trades", "Recent large trades", b as CtxFactor["bias"], b === 1 ? "Net aggressive buying" : b === -1 ? "Net aggressive selling" : "Balanced", `${rt.length} trades, net ${usd(net)} of ${usd(gross)} gross in ${cfg.recentMin} min`); }
  const rl = i.liqs.filter((l) => l.ts >= since), ll = rl.filter((l) => l.side === "LONG").reduce((a, l) => a + l.usd, 0), sl = rl.filter((l) => l.side === "SHORT").reduce((a, l) => a + l.usd, 0);
  add("liqs", "Recent liquidations (observed)", rl.length && Math.abs(ll - sl) / (ll + sl) >= 0.3 ? (sl > ll ? 1 : -1) : 0,
    rl.length ? (sl > ll ? "Shorts liquidated more" : ll > sl ? "Longs liquidated more" : "Balanced") : "None observed in window",
    `longs ${usd(ll)} / shorts ${usd(sl)} in ${cfg.recentMin} min — Binance forceOrder is a throttled snapshot stream, so this is a lower bound`);

  // divergence / absorption (most recent signals, confirmed or potential)
  const recent = i.signals.filter((s) => s.status !== "failed" && n - 1 - s.detectedAt <= 20).slice(-3);
  const sb = recent.reduce((a, s) => a + (s.kind === "bullDiv" || s.kind === "sellAbsorb" || s.kind === "exhaustDown" ? 1 : -1), 0);
  add("signals", "Absorption / divergence", recent.length ? sgn(sb) as CtxFactor["bias"] : 0, recent.length ? recent.map((s) => `${s.kind} (${s.status})`).join(", ") : "None in last 20 candles",
    recent.length ? "potential signals are observations, not confirmed conclusions" : "");

  const avail = f.filter((x) => x.bias !== null), bull = avail.filter((x) => x.bias === 1).length, bear = avail.filter((x) => x.bias === -1).length;
  let state: CtxState;
  // "no trades/liquidations in window" is legitimate information, so only market-data factors decide sufficiency
  const core = avail.filter((x) => CORE.includes(x.id)).length;
  if (core < cfg.minFactors) state = "Insufficient data";
  else if (bull >= 2 && bear >= 2) state = "Conflicting evidence";
  else if (bull - bear >= 2) state = "Bullish";
  else if (bear - bull >= 2) state = "Bearish";
  else state = "Neutral";
  const summary = state === "Insufficient data" ? `Only ${core} of ${CORE.length} core factors (structure, trend, CVD, book) have data; need ${cfg.minFactors}.` : `${bull} bullish / ${bear} bearish / ${avail.length - bull - bear} neutral of ${avail.length} available factors. Rule: Bullish/Bearish need a lead of ≥2 with fewer than 2 opposing; ≥2 on both sides = Conflicting.`;
  return { state, summary, factors: f, bull, bear };
}
