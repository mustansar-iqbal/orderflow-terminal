/** Pure footprint helpers - mirror backend semantics (m=1 buyer is maker => aggressive SELL => bid volume). */
export type Cell = [bid: number, ask: number];
export interface FpCandle { t: number; levels: Map<number, Cell>; ohlc: number[] | null; trades: number }
/** [aggId, tsMs, price, qty, buyerIsMaker(0|1), baseTickLevel] */
export type RawTrade = [number, number, number, number, number, number];

export const INTERVAL_MS: Record<string, number> = {
  "1m": 6e4, "3m": 18e4, "5m": 3e5, "15m": 9e5, "30m": 18e5, "1h": 36e5, "4h": 144e5, "1d": 864e5,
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
  const stacked = (s: Set<number>) => {
    const out = new Set<number>();
    for (const l of s) {
      let lo = l, hi = l;
      while (s.has(lo - 1)) lo--;
      while (s.has(hi + 1)) hi++;
      if (hi - lo + 1 >= stack) out.add(l);
    }
    return out;
  };
  return { buy, sell, stackedBuy: stacked(buy), stackedSell: stacked(sell) };
}

/** Kline delta from taker-buy volume: buy = takerBuy, sell = volume - takerBuy. */
export const klineDelta = (volume: number, takerBuy: number) => 2 * takerBuy - volume;
