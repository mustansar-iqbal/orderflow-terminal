import { describe, expect, it } from "vitest";
import type { Kline } from "../store";
import { DEFAULT_CTX, marketContext, type CtxInput } from "./context";

const NOW = 1_700_000_000_000;
/** Rising market with taker-buy dominated candles and a zig-zag so swing pivots exist. */
const series = (dir: 1 | -1, n = 120): Kline[] =>
  Array.from({ length: n }, (_, i) => {
    const c = 100 + dir * i * 0.5 + Math.sin(i / 2) * 1.5;
    return [NOW - (n - i) * 60000, c - 0.2, c + 1, c - 1, c, 100, dir === 1 ? 70 : 30];
  });
const base = (k: Kline[]): CtxInput => ({ klines: k, imbalance: null, bookFresh: false, zones: null, trades: [], liqs: [], signals: [], now: NOW });
const f = (r: ReturnType<typeof marketContext>, id: string) => r.factors.find((x) => x.id === id)!;

describe("marketContext", () => {
  it("insufficient data when too few factors have data", () => {
    const r = marketContext(base(series(1, 5)), DEFAULT_CTX);
    expect(r.state).toBe("Insufficient data");
    expect(f(r, "structure").bias).toBeNull();
  });
  it("bullish on uptrend + buy delta + bid-heavy book", () => {
    const r = marketContext({ ...base(series(1)), imbalance: 0.4, bookFresh: true }, DEFAULT_CTX);
    expect(f(r, "trend").bias).toBe(1); expect(f(r, "cvd").bias).toBe(1); expect(f(r, "book").bias).toBe(1);
    expect(r.state).toBe("Bullish");
  });
  it("bearish mirror", () => {
    const r = marketContext({ ...base(series(-1)), imbalance: -0.4, bookFresh: true }, DEFAULT_CTX);
    expect(r.state).toBe("Bearish");
  });
  it("conflicting when two bullish and two bearish factors", () => {
    const k = series(1); // trend+cvd bullish
    const r = marketContext({ ...base(k), imbalance: -0.5, bookFresh: true, trades: [{ id: 1, ts: NOW - 1000, price: 100, qty: 1, side: "sell", usd: 5e6 }] }, DEFAULT_CTX);
    expect(r.state).toBe("Conflicting evidence");
  });
  it("stale book is excluded from the vote, not treated as neutral", () => {
    const r = marketContext({ ...base(series(1)), imbalance: 0.9, bookFresh: false }, DEFAULT_CTX);
    expect(f(r, "book").bias).toBeNull();
  });
  it("ignores the forming candle and trades outside the window", () => {
    const k = series(1), forming = [...k]; forming[forming.length - 1] = [k[k.length - 1][0], 1, 1e6, 1, 1, 1e9, 0];
    expect(marketContext(base(forming), DEFAULT_CTX).state).toBe(marketContext(base(k.slice(0, -1).concat([forming[forming.length - 1]])), DEFAULT_CTX).state);
    const r = marketContext({ ...base(k), trades: [{ id: 1, ts: NOW - 3_600_000, price: 100, qty: 1, side: "sell", usd: 9e6 }] }, DEFAULT_CTX);
    expect(f(r, "trades").reading).toBe("None in window");
  });
  it("every factor carries a reading and the summary explains the rule", () => {
    const r = marketContext(base(series(1)), DEFAULT_CTX);
    r.factors.forEach((x) => expect(x.reading.length).toBeGreaterThan(0));
    expect(r.summary).toMatch(/factors/);
  });
});
