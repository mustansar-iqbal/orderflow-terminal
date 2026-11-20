import { describe, expect, it } from "vitest";
import { INDICATORS, INDICATOR_BY_ID, newInstance, sanitizeParams, toOhlcv } from ".";
import type { Kline } from "../../store";
import { ema, sma, wma } from "./ma";
import { rma } from "./stats";

const mk = (closes: number[], spread = 1, vol = 10, buyFrac = 0.5): Kline[] =>
  closes.map((c, i) => [i * 60000, i ? closes[i - 1] : c, c + spread, c - spread, c, vol, vol * buyFrac]);
const near = (a: number, b: number, e = 1e-9) => expect(a).toBeCloseTo(b, -Math.log10(e));
const rising = Array.from({ length: 80 }, (_, i) => 100 + i);
const falling = rising.map((x) => 300 - x);
const run = (id: string, k: Kline[], p: Record<string, number> = {}) => {
  const def = INDICATOR_BY_ID[id];
  return def.calc(toOhlcv(k), { ...sanitizeParams(def, {}), ...p });
};
const last = (a: number[]) => a[a.length - 1];

describe("moving averages", () => {
  it("sma/wma/ema hand-computed", () => {
    expect(sma([1, 2, 3, 4, 5], 3).slice(2)).toEqual([2, 3, 4]);
    near(wma([1, 2, 3], 3)[2], (1 * 1 + 2 * 2 + 3 * 3) / 6);
    const e = ema([2, 4, 6, 8], 3); // seed sma(2,4,6)=4, k=.5 -> 8*.5+4*.5=6
    expect(e.slice(2)).toEqual([4, 6]);
    expect(Number.isNaN(e[1])).toBe(true);
  });
  it("rma seeds with SMA then Wilder smoothing", () => {
    const r = rma([1, 2, 3, 4], 2); // seed 1.5, then (1.5*1+3)/2=2.25, (2.25+4)/2=3.125
    expect(r.slice(1)).toEqual([1.5, 2.25, 3.125]);
  });
});

describe("momentum", () => {
  it("RSI = 100 on pure uptrend, ~0 on pure downtrend, 50 flat", () => {
    expect(last(run("rsi", mk(rising)).v)).toBe(100);
    expect(last(run("rsi", mk(falling)).v)).toBeCloseTo(0, 6);
    expect(last(run("rsi", mk(new Array(40).fill(100))).v)).toBe(50);
  });
  it("RSI known Wilder value (Wilder's textbook series, 14)", () => {
    const c = [44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.1, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28, 46.28];
    near(last(run("rsi", mk(c)).v), 70.46, 0.05);
  });
  it("MACD line = EMA12 - EMA26 and hist = macd - signal", () => {
    const c = Array.from({ length: 120 }, (_, i) => 100 + Math.sin(i / 5) * 10 + i * 0.1);
    const m = run("macd", mk(c));
    const e12 = ema(c, 12), e26 = ema(c, 26);
    near(m.macd[100], e12[100] - e26[100]);
    near(m.hist[100], m.macd[100] - m.signal[100]);
  });
  it("Stochastic and Williams %R match hand-computed values", () => {
    const k = mk(rising);
    expect(last(run("stoch", k, { smooth: 1 }).k)).toBeCloseTo(100 * (14 / 15), 6);
    expect(last(run("willr", k).v)).toBeCloseTo(-100 * (1 / 15), 6);
  });
  it("StochRSI stays within [0,100]", () => {
    const c = Array.from({ length: 150 }, (_, i) => 100 + Math.sin(i / 3) * 5);
    const s = run("stochrsi", mk(c)).k.filter((x) => !Number.isNaN(x));
    expect(s.length).toBeGreaterThan(50);
    expect(Math.min(...s)).toBeGreaterThanOrEqual(-1e-9); expect(Math.max(...s)).toBeLessThanOrEqual(100 + 1e-9);
  });
  it("CCI is 0 on constant series; ROC exact", () => {
    expect(last(run("cci", mk(new Array(30).fill(10))).v)).toBe(0);
    near(last(run("roc", mk([100, 110, 121]), { len: 2 }).v), 21);
  });
});

describe("volatility", () => {
  it("Bollinger on constant series collapses to the basis; width scales with mult", () => {
    const b = run("bb", mk(new Array(30).fill(50)));
    expect(last(b.upper)).toBe(50); expect(last(b.lower)).toBe(50);
    const c = [1, 2, 3, 4, 5]; // pop stdev = sqrt(2)
    const bb = run("bb", mk(c), { len: 5, mult: 2 });
    near(last(bb.upper) - last(bb.mid), 2 * Math.SQRT2);
  });
  it("ATR of constant-range bars equals the range", () => {
    near(last(run("atr", mk(new Array(60).fill(100), 1)).v), 2);
  });
  it("Donchian / Keltner / StDev", () => {
    const d = run("donchian", mk(rising), { len: 10 });
    expect(last(d.upper)).toBe(last(rising) + 1); expect(last(d.lower)).toBe(rising[rising.length - 10] - 1);
    const kc = run("keltner", mk(new Array(60).fill(100), 1), { len: 10, atr: 10, mult: 2 });
    near(last(kc.upper), 100 + 2 * 2);
    near(last(run("stdev", mk([2, 4, 4, 4, 5, 5, 7, 9]), { len: 8 }).v), 2);
  });
});

describe("trend", () => {
  it("VWAP resets per UTC day and equals typical price for one candle", () => {
    const day = 86400000;
    const k: Kline[] = [[0, 10, 12, 8, 10, 5, 2], [60000, 10, 12, 8, 10, 5, 2], [day, 20, 22, 18, 20, 7, 3]];
    const v = run("vwap", k).v;
    expect(v[0]).toBe(10); expect(v[1]).toBe(10); expect(v[2]).toBe(20); // day 2 independent of day 1
  });
  it("Anchored VWAP ignores bars before the anchor", () => {
    const v = run("avwap", mk([10, 20, 30, 40]), { back: 2 }).v;
    expect(Number.isNaN(v[1])).toBe(true); near(v[3], (30 + 40) / 2); // typical price == close (symmetric spread), equal volume
  });
  it("Supertrend flips: bullish line below price in uptrend, bearish above in downtrend", () => {
    const k = mk([...rising, ...falling.map((x) => x - 100)].slice(0, 160));
    const st = run("supertrend", k);
    expect(Number.isNaN(st.up[70])).toBe(false);
    expect(st.up[70]).toBeLessThan(k[70][4]);
    expect(Number.isNaN(st.down[150])).toBe(false);
    expect(st.down[150]).toBeGreaterThan(k[150][4]);
  });
  it("Ichimoku tenkan = (HH+LL)/2 and spans are displaced forward", () => {
    const k = mk(rising), ic = run("ichimoku", k);
    const i = 40, hh = k[i][2], ll = k[i - 8][3];
    near(ic.tenkan[i], (hh + ll) / 2);
    near(ic.spanA[i + 26], (ic.tenkan[i] + ic.kijun[i]) / 2);
  });
  it("Parabolic SAR trails below rising prices and flips on reversal", () => {
    const k = mk([...rising.slice(0, 40), ...falling.slice(0, 40).map((x) => x - 100)]);
    const s = run("psar", k).v;
    expect(s[30]).toBeLessThan(k[30][3]);
    expect(s[78]).toBeGreaterThan(k[78][2]);
  });
  it("ADX high and +DI > -DI in a clean uptrend", () => {
    const a = run("adx", mk(rising));
    expect(last(a.adx)).toBeGreaterThan(40); expect(last(a.plus)).toBeGreaterThan(last(a.minus));
  });
});

describe("volume / order flow", () => {
  it("OBV accumulates by direction; MFI bounds", () => {
    expect(last(run("obv", mk(rising)).v)).toBe(79 * 10);
    expect(last(run("mfi", mk(rising)).v)).toBe(100);
    expect(last(run("mfi", mk(falling)).v)).toBe(0);
  });
  it("Delta/CVD use taker-buy volume", () => {
    const k = mk([1, 2, 3], 1, 10, 0.8); // buy 8, sell 2 -> delta 6
    expect(run("delta", k).v).toEqual([6, 6, 6]);
    expect(run("cvdk", k).v).toEqual([6, 12, 18]);
    expect(run("voldelta", k).v[0]).toBeCloseTo(60);
  });
});

describe("registry", () => {
  it("every definition computes without throwing and returns every declared line", () => {
    const k = mk(Array.from({ length: 300 }, (_, i) => 100 + Math.sin(i / 7) * 8 + (i % 5)));
    for (const def of INDICATORS) {
      const out = def.calc(toOhlcv(k), sanitizeParams(def, {}));
      for (const l of def.lines) expect(out[l.key]?.length, `${def.id}.${l.key}`).toBe(300);
    }
  });
  it("sanitizeParams clamps and rejects NaN; instances get defaults and unique uids", () => {
    const def = INDICATOR_BY_ID.rsi;
    expect(sanitizeParams(def, { len: -5 }).len).toBe(1);
    expect(sanitizeParams(def, { len: 9999 }).len).toBe(500);
    expect(sanitizeParams(def, { len: NaN }).len).toBe(14);
    const a = newInstance("ema"), b = newInstance("ema");
    expect(a.uid).not.toBe(b.uid); expect(a.params.len).toBe(21);
  });
});
