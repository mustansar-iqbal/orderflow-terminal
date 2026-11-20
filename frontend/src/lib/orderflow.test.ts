import { describe, expect, it } from "vitest";
import type { Kline } from "../store";
import { DEFAULT_FLOW, deltaOf, detectFlow, pivots } from "./orderflow";

/** deterministic pseudo-noise in [-1,1] */
const noise = (i: number) => Math.sin(i * 12.9898) * 0.9;
const candle = (i: number, o: number, c: number, v: number, buyFrac: number, wick = 0.5): Kline => [i * 60000, o, Math.max(o, c) + wick, Math.min(o, c) - wick, c, v, v * buyFrac];

/** flat noisy market: small balanced delta, tiny bodies */
const flat = (n: number): Kline[] => Array.from({ length: n }, (_, i) => candle(i, 100 + noise(i) * 0.1, 100 + noise(i + 1) * 0.1, 100, 0.5 + noise(i) * 0.05));

describe("pivots / delta", () => {
  it("delta = 2*takerBuy - volume", () => { expect(deltaOf([[0, 1, 1, 1, 1, 10, 7]])).toEqual([4]); });
  it("finds swing highs/lows only with enough bars on both sides (no repaint)", () => {
    const k: Kline[] = [1, 2, 3, 5, 3, 2, 1, 2, 3].map((p, i) => [i, p, p + 0.1, p - 0.1, p, 1, 0.5]);
    const { highs, lows } = pivots(k, 2);
    expect(highs).toEqual([3]); expect(lows).toEqual([6]);
    expect(pivots(k.slice(0, 5), 2).highs).toEqual([]); // peak at 3 lacks right-side bars
  });
});

describe("absorption", () => {
  /** `total` candles, spike at `at`; wick 1.0 so ordinary flat candles (high ≈ 100.6) never "follow through" past the spike high (101.0) */
  const market = (total: number, at: number, spike: Kline | null, follow?: Kline): Kline[] => {
    const k = flat(total);
    if (spike) k[at] = spike;
    if (follow) k[at + 1] = follow;
    return k;
  };
  const buySpike = candle(70, 100, 100.02, 600, 0.95, 1.0);
  const cfg = { ...DEFAULT_FLOW, diverge: false };
  it("flags aggressive buying without upward progress and confirms after N stall candles", () => {
    const s = detectFlow(market(85, 70, buySpike), cfg).filter((x) => x.kind === "buyAbsorb");
    expect(s.map((x) => x.i)).toContain(70);
    expect(s.find((x) => x.i === 70)!.status).toBe("confirmed");
    expect(s.find((x) => x.i === 70)!.detail).toMatch(/delta z=/);
  });
  it("marks it failed when price follows through, potential when too recent", () => {
    expect(detectFlow(market(85, 70, buySpike, candle(71, 100.02, 103, 100, 0.6, 0.3)), cfg).find((x) => x.i === 70)?.status).toBe("failed");
    // spike is the last CLOSED candle (final array element is the forming one): nothing after it yet
    expect(detectFlow(market(72, 70, buySpike), cfg).find((x) => x.i === 70)?.status).toBe("potential");
  });
  it("does not flag strong delta WITH price progress, and ignores the forming candle", () => {
    expect(detectFlow(market(85, 70, candle(70, 100, 104, 600, 0.95)), cfg).some((x) => x.i === 70)).toBe(false);
    expect(detectFlow(market(80, 79, candle(79, 100, 100.01, 900, 0.97)), cfg).some((x) => x.i === 79)).toBe(false);
  });
  it("detects selling absorption symmetrically and respects thresholds / toggles", () => {
    const all = market(85, 70, candle(70, 100, 99.98, 600, 0.05, 1.0));
    expect(detectFlow(all, cfg).some((x) => x.kind === "sellAbsorb" && x.i === 70)).toBe(true);
    expect(detectFlow(all, { ...cfg, deltaZ: 500 }).length).toBe(0);
    expect(detectFlow(all, { ...cfg, absorb: false }).length).toBe(0);
  });
});

describe("CVD divergence", () => {
  /** two rising peaks (100→120 at i≈20, →125 at i≈42); leg 1 buyer-dominated, leg 2 seller-dominated */
  const build = (bear: boolean): Kline[] => {
    const px = (i: number) => (i <= 20 ? 100 + i : i <= 30 ? 120 - (i - 20) * 1.5 : i <= 42 ? 105 + (i - 30) * (20 / 12) : 125 - (i - 42) * 1.2);
    return Array.from({ length: 60 }, (_, i) => {
      const leg1 = i <= 20, o = px(i), c = px(i + 1), bump = i === 20 || i === 42 ? 1 : 0; // peaks get a taller wick so they are strict pivots
      const buy = bear ? (leg1 ? 0.85 : 0.15) : (leg1 ? 0.15 : 0.85); // bear: buyers then sellers; bull (price inverted below): sellers then buyers
      return [i * 60000, o, Math.max(o, c) + 0.3 + bump, Math.min(o, c) - 0.3, c, 100, 100 * buy] as Kline;
    });
  };
  it("bearish: higher high in price, lower CVD", () => {
    const s = detectFlow(build(true), { ...DEFAULT_FLOW, absorb: false }).filter((x) => x.kind === "bearDiv");
    expect(s.length).toBeGreaterThan(0); expect(s[0].detail).toMatch(/higher high/); expect(s[0].detectedAt).toBe(s[0].i + DEFAULT_FLOW.pivot);
  });
  it("bullish: lower low in price, higher CVD (mirror)", () => {
    const k = build(false).map((x): Kline => { const m = (v: number) => 220 - v; return [x[0], m(x[1]), m(x[3]), m(x[2]), m(x[4]), x[5], x[6]]; }); // invert price; leg1 sellers, leg2 buyers
    const s = detectFlow(k, { ...DEFAULT_FLOW, absorb: false }).filter((x) => x.kind === "bullDiv");
    expect(s.length).toBeGreaterThan(0); expect(s[0].detail).toMatch(/lower low/);
  });
  it("no divergence when CVD confirms price (both legs buyer-dominated) or when disabled", () => {
    const k = build(true).map((x): Kline => [x[0], x[1], x[2], x[3], x[4], x[5], x[5] * 0.85]);
    expect(detectFlow(k, { ...DEFAULT_FLOW, absorb: false }).some((x) => x.kind === "bearDiv")).toBe(false);
    expect(detectFlow(build(true), { ...DEFAULT_FLOW, diverge: false, absorb: true }).some((x) => x.kind === "bearDiv")).toBe(false);
  });
  it("returns nothing on too little data", () => { expect(detectFlow(flat(5), DEFAULT_FLOW)).toEqual([]); });
});
