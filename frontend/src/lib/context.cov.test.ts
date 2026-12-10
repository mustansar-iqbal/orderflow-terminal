import { describe, expect, it } from "vitest";
import type { Kline, LargeTrade } from "../store";
import { DEFAULT_CTX, marketContext, type CtxCfg, type CtxInput, type CtxResult } from "./context";
import type { Liq } from "./liq";
import type { Signal, SignalKind } from "./orderflow";
import type { Zone } from "./sr";

const NOW = 1_700_000_000_000;
interface Shape { drift?: number; amp?: number; grow?: number; taker?: number; vol?: number; tail?: number }
/** Triangle-wave zig-zag (period 10) so confirmed swing pivots exist; `grow` widens/narrows the swings, `tail` jumps the last closed close. */
const wave = (n: number, s: Shape = {}): Kline[] => {
  const { drift = 0, amp = 2, grow = 0, taker = 50, vol = 100, tail = 0 } = s;
  const k: Kline[] = Array.from({ length: n + 1 }, (_, i) => {
    const x = i % 10, tri = x <= 5 ? x - 2.5 : 7.5 - x;
    const c = 100 + drift * i + (amp + grow * i) * tri;
    return [NOW - (n + 1 - i) * 60000, c - 0.2, c + 1, c - 1, c, vol, taker];
  });
  if (tail) { const l = k[n - 1]; k[n - 1] = [l[0], l[1], l[2] + tail, l[3], l[4] + tail, l[5], l[6]]; }
  return k;
};
const input = (klines: Kline[], o: Partial<CtxInput> = {}): CtxInput => ({ klines, imbalance: null, bookFresh: false, zones: null, trades: [], liqs: [], signals: [], now: NOW, ...o });
const run = (k: Kline[], o: Partial<CtxInput> = {}, cfg: CtxCfg = DEFAULT_CTX): CtxResult => marketContext(input(k, o), cfg);
const f = (r: CtxResult, id: string) => r.factors.find((x) => x.id === id)!;

const zone = (kind: Zone["kind"], dist_pct: number, status: Zone["status"] = "intact"): Zone => ({ kind, dist_pct, status, center: 100.5, score: 77.4 }) as unknown as Zone;
const trade = (side: "buy" | "sell", usd: number): LargeTrade => ({ id: 1, ts: NOW - 1000, price: 100, qty: 1, side, usd });
const liq = (side: "LONG" | "SHORT", usd: number): Liq => ({ id: `${side}${usd}`, ts: NOW - 1000, symbol: "BTCUSDT", side, price: 100, qty: 1, usd, ev_ts: NOW, recv: NOW, src: "t" });
const sig = (kind: SignalKind, detectedAt: number, status: Signal["status"] = "potential"): Signal => ({ kind, i: detectedAt, t: 0, price: 100, status, detail: "", detectedAt });

describe("structure factor", () => {
  it("higher highs/lows, lower highs/lows, and the two mixed-swing shapes", () => {
    expect(f(run(wave(100, { drift: 0.3 })), "structure").reading).toBe("Higher highs & higher lows");
    expect(f(run(wave(100, { drift: -0.3 })), "structure").reading).toBe("Lower highs & lower lows");
    expect(f(run(wave(100, { grow: 0.05 })), "structure")).toMatchObject({ bias: 0, reading: "Mixed swings" }); // highs up, lows down
    expect(f(run(wave(100, { amp: 6, grow: -0.05 })), "structure")).toMatchObject({ bias: 0, reading: "Mixed swings" }); // highs down, lows up
  });
  it("reports missing swings when 30+ candles contain no confirmed pivots", () => {
    expect(f(run(wave(40, { drift: 2, amp: 0 })), "structure")).toMatchObject({ bias: null, reading: "Not enough confirmed swings" });
  });
});

describe("trend factor", () => {
  it("bearish, disagreeing (price above a falling EMA) and not-warmed-up EMA", () => {
    expect(f(run(wave(100, { drift: -0.3 })), "trend").reading).toBe("Price below falling EMA");
    expect(f(run(wave(100, { drift: -0.5, amp: 0.2, tail: 30 })), "trend")).toMatchObject({ bias: 0, reading: "Price/EMA disagree" });
    expect(f(run(wave(20, { drift: 0.3 })), "trend")).toMatchObject({ bias: null, reading: "EMA not warmed up" });
  });
});

describe("CVD factor", () => {
  it("flat volume, confirming and diverging flow", () => {
    expect(f(run(wave(100, { vol: 0, taker: 0 })), "cvd").reading).toBe("CVD roughly flat");
    expect(f(run(wave(100, { drift: 0.3, taker: 80 })), "cvd").reading).toBe("CVD rising with price");
    expect(f(run(wave(100, { drift: -0.3, taker: 20 })), "cvd").reading).toBe("CVD falling with price");
    expect(f(run(wave(100, { drift: -0.3, taker: 80 })), "cvd")).toMatchObject({ bias: 0, reading: "CVD rising against price (divergence)" });
    expect(f(run(wave(100, { drift: 0.3, taker: 20 })), "cvd")).toMatchObject({ bias: 0, reading: "CVD falling against price (divergence)" });
  });
});

describe("book, levels, trades, liquidations", () => {
  const k = wave(100);
  it("book imbalance: ask-heavy, balanced", () => {
    expect(f(run(k, { imbalance: -0.5, bookFresh: true }), "book")).toMatchObject({ bias: -1, reading: "Ask-heavy" });
    expect(f(run(k, { imbalance: 0.01, bookFresh: true }), "book")).toMatchObject({ bias: 0, reading: "Balanced" });
  });
  it("levels: only intact zones within the near threshold are listed", () => {
    expect(f(run(k, { zones: [] }), "levels").reading).toBe("No intact zone nearby");
    expect(f(run(k, { zones: [zone("S", 0.1), zone("R", 5), zone("L", 0.1, "invalidated")] }), "levels").reading).toBe("potential support 100.50 (score 77)");
  });
  it("trades: net buying and balanced flow", () => {
    expect(f(run(k, { trades: [trade("buy", 5e6)] }), "trades")).toMatchObject({ bias: 1, reading: "Net aggressive buying" });
    expect(f(run(k, { trades: [trade("buy", 5e6), trade("sell", 5e6)] }), "trades")).toMatchObject({ bias: 0, reading: "Balanced" });
  });
  it("liquidations: shorts-heavy, longs-heavy, balanced and none", () => {
    expect(f(run(k, { liqs: [liq("SHORT", 9e5), liq("LONG", 1e5)] }), "liqs")).toMatchObject({ bias: 1, reading: "Shorts liquidated more" });
    expect(f(run(k, { liqs: [liq("LONG", 9e5), liq("SHORT", 1e5)] }), "liqs")).toMatchObject({ bias: -1, reading: "Longs liquidated more" });
    expect(f(run(k, { liqs: [liq("LONG", 5e5), liq("SHORT", 5e5)] }), "liqs")).toMatchObject({ bias: 0, reading: "Balanced" });
    expect(f(run(k, { liqs: [liq("LONG", 5e5), liq("SHORT", 4e5)] }), "liqs").bias).toBe(0); // a lead under 30% is not a vote
    expect(f(run(k), "liqs").reading).toBe("None observed in window");
  });
});

describe("signals factor and overall state", () => {
  const k = wave(100), at = 99; // 100 closed candles -> last index 99
  it("each bullish kind votes +1, each bearish kind votes -1, failed/old signals are ignored, a tie is neutral", () => {
    for (const kind of ["bullDiv", "sellAbsorb", "exhaustDown"] as const) expect(f(run(k, { signals: [sig(kind, at)] }), "signals").bias).toBe(1);
    for (const kind of ["bearDiv", "buyAbsorb", "exhaustUp"] as const) expect(f(run(k, { signals: [sig(kind, at)] }), "signals").bias).toBe(-1);
    expect(f(run(k, { signals: [sig("bullDiv", at, "failed"), sig("bullDiv", 10)] }), "signals").reading).toBe("None in last 20 candles");
    expect(f(run(k, { signals: [sig("bullDiv", at), sig("bearDiv", at)] }), "signals").bias).toBe(0);
  });
  it("state: Bearish, Neutral", () => {
    const bearish = run(wave(100, { drift: -0.3, taker: 20 }), { imbalance: -0.5, bookFresh: true });
    expect(bearish.state).toBe("Bearish");
    const neutral = run(wave(100), { imbalance: 0, bookFresh: true });
    expect(neutral.state).toBe("Neutral");
  });
});
