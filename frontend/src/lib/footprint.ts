/** Pure footprint helpers - mirror backend semantics (m=1 buyer is maker => aggressive SELL => bid volume). */
export type Cell = [bid: number, ask: number];
export interface FpCandle { t: number; levels: Map<number, Cell>; ohlc: number[] | null; trades: number }
/** [aggId, tsMs, price, qty, buyerIsMaker(0|1), baseTickLevel] */
export type RawTrade = [number, number, number, number, number, number];

export const INTERVAL_MS: Record<string, number> = {
  "1m": 6e4, "2m": 12e4, "3m": 18e4, "5m": 3e5, "15m": 9e5, "30m": 18e5, "1h": 36e5, "4h": 144e5, "1d": 864e5,
};

export function applyTrade(candles: Map<number, FpCandle>, tr: RawTrade, intervalMs: number, group: number): void {
  const [, ts, price, qty, m, baseLevel] = tr;
  const t = ts - (ts % intervalMs);
  let c = candles.get(t);
  if (!c) { c = { t, levels: new Map(), ohlc: null, trades: 0 }; candles.set(t, c); }
  const lvl = Math.floor(baseLevel / group);
  const cell = c.levels.get(lvl) ?? [0, 0];
  cell[m ? 0 : 1] += qty;
  c.levels.set(lvl, cell);
  c.trades++;
  if (!c.ohlc) c.ohlc = [price, price, price, price];
  else { c.ohlc[1] = Math.max(c.ohlc[1], price); c.ohlc[2] = Math.min(c.ohlc[2], price); c.ohlc[3] = price; }
}

export const totals = (c: FpCandle) => {
  let bid = 0, ask = 0;
  for (const [b, a] of c.levels.values()) { bid += b; ask += a; }
  return { bid, ask, volume: bid + ask, delta: ask - bid, deltaPct: bid + ask ? ((ask - bid) / (bid + ask)) * 100 : 0 };
};

export const pocLevel = (c: FpCandle): number | null => {
  let best: number | null = null, bv = -1;
  for (const [l, [b, a]] of c.levels) if (b + a > bv) { bv = b + a; best = l; }
  return best;
};

export interface Imbalance { buy: Set<number>; sell: Set<number>; stackedBuy: Set<number>; stackedSell: Set<number> }

/** Diagonal imbalance: buy at L when ask[L] >= ratio*bid[L-1]; sell at L when bid[L] >= ratio*ask[L+1]. */
export function imbalances(c: FpCandle, ratio = 3, minVol = 0, stack = 3): Imbalance {
  const buy = new Set<number>(), sell = new Set<number>();
  for (const [l, [b, a]] of c.levels) {
    const below = c.levels.get(l - 1), above = c.levels.get(l + 1);
    if (below && a >= minVol && a >= ratio * below[0] && a > 0) buy.add(l);
    if (above && b >= minVol && b >= ratio * above[1] && b > 0) sell.add(l);
  }
  return { buy, sell, stackedBuy: stackRuns(buy, stack), stackedSell: stackRuns(sell, stack) };
}

/** Levels belonging to a run of >= `min` consecutive flagged levels. */
function stackRuns(s: Set<number>, min: number): Set<number> {
  const out = new Set<number>();
  for (const l of s) {
    let lo = l, hi = l;
    while (s.has(lo - 1)) lo--;
    while (s.has(hi + 1)) hi++;
    if (hi - lo + 1 >= min) out.add(l);
  }
  return out;
}

/** Same-row imbalance: buy at L when ask[L] >= ratio*bid[L]; sell when bid[L] >= ratio*ask[L]. A zero opposite side is real data (nothing traded there), so it counts. */
export function flatImbalances(c: FpCandle, ratio = 3, minVol = 0, stack = 3): Imbalance {
  const buy = new Set<number>(), sell = new Set<number>();
  for (const [l, [b, a]] of c.levels) {
    if (a > 0 && a >= minVol && a >= ratio * b) buy.add(l);
    if (b > 0 && b >= minVol && b >= ratio * a) sell.add(l);
  }
  return { buy, sell, stackedBuy: stackRuns(buy, stack), stackedSell: stackRuns(sell, stack) };
}

export type FpMode = "bidask" | "volume" | "delta" | "deltavol" | "imbalance" | "diagonal" | "stacked" | "profile";
export const FP_MODES: [FpMode, string][] = [["bidask", "Bid × Ask"], ["volume", "Volume"], ["delta", "Delta"], ["deltavol", "Delta + Volume"],
  ["imbalance", "Imbalance"], ["diagonal", "Diagonal Imbalance"], ["stacked", "Stacked Imbalance"], ["profile", "Volume Profile"]];
export const IMBALANCE_MODES: readonly FpMode[] = ["imbalance", "diagonal", "stacked"];

/** Imbalance set for a mode: "imbalance" = same-row, "diagonal"/"stacked" = diagonal (stacked renders only the stacked runs). null for non-imbalance modes. */
export function imbalanceFor(c: FpCandle, mode: FpMode, ratio: number, minVol: number, stack: number): Imbalance | null {
  if (mode === "imbalance") return flatImbalances(c, ratio, minVol, stack);
  return mode === "diagonal" || mode === "stacked" ? imbalances(c, ratio, minVol, stack) : null;
}

/** Quantity text. `decimals` = "auto" (adaptive) or a fixed count; `compact` folds >= 1k into k/M. */
export function fmtQty(q: number, decimals: number | "auto" = "auto", compact = true): string {
  const a = Math.abs(q);
  if (compact && a >= 1e6) return `${(q / 1e6).toFixed(decimals === "auto" ? 2 : decimals)}M`;
  if (compact && a >= 1e3) return `${(q / 1e3).toFixed(decimals === "auto" ? 1 : decimals)}k`;
  if (decimals !== "auto") return q.toFixed(decimals);
  return a >= 100 ? q.toFixed(0) : a >= 10 ? q.toFixed(1) : a >= 1 ? q.toFixed(2) : q.toFixed(3);
}

/** How much a cell can show at the current zoom: numbers need room; below that coloured blocks; below that nothing (the candle itself remains). */
export type Detail = "text" | "blocks" | "none";
export function detailFor(colW: number, rowH: number, font: number, twoNumbers: boolean): Detail {
  if (rowH >= font + 2 && colW >= font * (twoNumbers ? 7 : 4)) return "text";
  return colW >= 5 && rowH >= 2 ? "blocks" : "none";
}

/** Trade coverage of one candle. `none` = no executed trades held (never synthesised); `partial` = the candle opened before our trade history began. */
export type Coverage = "full" | "partial" | "none";
export const coverageOf = (candleStart: number, hasTrades: boolean, coverageStart: number | null): Coverage =>
  !hasTrades ? "none" : coverageStart !== null && candleStart < coverageStart ? "partial" : "full";

/** Group-level index of a price, identical to the backend (floor(price/tick), then floor(/group)). The epsilon absorbs float error such as
 *  62312.7/0.1 = 623126.9999999999, which made `Math.floor(price / (group*tick))` pick the row below for ~20% of exact tick prices. */
export const levelOf = (price: number, tick: number, group: number): number => Math.floor(Math.floor(price / tick + 1e-9) / group);

/** What a hovered price level means. Never conflates "nothing traded" with "we have no data" or "data may be incomplete". */
export type LevelKind = "traded" | "no-executions" | "outside-range" | "partial-zero" | "unavailable";
export interface LevelReadout { kind: LevelKind; bid: number; ask: number; low: number | null; high: number | null }
export function levelReadout(fp: FpCandle | undefined, lvl: number, tick: number, group: number, cov: Coverage): LevelReadout {
  const low = fp?.ohlc?.[2] ?? null, high = fp?.ohlc?.[1] ?? null, base = { bid: 0, ask: 0, low, high };
  if (!fp || cov === "none") return { ...base, kind: "unavailable" };
  const cell = fp.levels.get(lvl);
  if (cell) return { ...base, kind: "traded", bid: cell[0], ask: cell[1] };
  if (low !== null && high !== null && (lvl < levelOf(low, tick, group) || lvl > levelOf(high, tick, group))) return { ...base, kind: "outside-range" };
  return { ...base, kind: cov === "partial" ? "partial-zero" : "no-executions" };
}

/** Kline delta from taker-buy volume: buy = takerBuy, sell = volume - takerBuy. */
export const klineDelta = (volume: number, takerBuy: number) => 2 * takerBuy - volume;
