import { describe, expect, it } from "vitest";
import type { Kline } from "../../store";
import { INDICATORS } from "../indicators";
import { calc, genKlines, MIN, paramSets } from "../indicators/audit/audit";
import { anchoredVwap, backtestWindow, DEFAULT_WARMUP_BARS, isMeasured, pitSeries, planWarmup, validateKlines, verifyPit } from "./pit";

const K = genKlines(600, 5);
const dflt = (id: string) => paramSets(INDICATORS.find((d) => d.id === id)!).default;

describe("validateKlines", () => {
  it("accepts a clean aligned series", () => expect(validateKlines(K, MIN)).toMatchObject({ ok: true, gaps: [] }));
  const mut = (f: (k: Kline[]) => void) => { const k = K.map((x) => [...x] as Kline); f(k); return k; };
  it.each([
    ["non_finite", (k: Kline[]) => { k[10][4] = NaN; }],
    ["non_positive_price", (k: Kline[]) => { k[10][3] = 0; }],
    ["ohlc_inconsistent", (k: Kline[]) => { k[10][2] = k[10][3] - 1; }],
    ["volume_inconsistent", (k: Kline[]) => { k[10][6] = k[10][5] * 2; }],
    ["time_order", (k: Kline[]) => { k[10][0] = k[9][0]; }],
    ["off_grid", (k: Kline[]) => { k[10][0] += 1; }],
  ])("flags %s", (code, f) => expect(validateKlines(mut(f), MIN).errors.map((e) => e.code)).toContain(code));
  it("reports (not repairs) gaps", () => {
    const k = [...K.slice(0, 20), ...K.slice(25)];
    expect(validateKlines(k, MIN)).toMatchObject({ ok: true, gaps: [{ index: 20, missing: 5 }] });
  });
});

describe("pitSeries", () => {
  it("returns the registry values unchanged for a causal indicator", () => {
    const r = pitSeries("ema", dflt("ema"), K);
    expect(r.ok && r.value.lines.v.slice(100).every(Number.isFinite)).toBe(true);
  });
  it("refuses the non-causal registry avwap with an actionable message", () => {
    const r = pitSeries("avwap", dflt("avwap"), K);
    expect(r).toMatchObject({ ok: false }); expect(!r.ok && r.error).toContain("anchoredVwap");
  });
  it("masks Ichimoku Chikou (display-only) but keeps the causal lines", () => {
    const r = pitSeries("ichimoku", dflt("ichimoku"), K);
    expect(r.ok).toBe(true);
    if (r.ok) { expect(r.value.lines.chikou.every(Number.isNaN)).toBe(true); expect(r.value.lines.tenkan.some(Number.isFinite)).toBe(true); expect(r.value.masked).toEqual(["chikou"]); }
  });
  it("rejects unknown indicators, out-of-range params and corrupt candles without throwing", () => {
    expect(pitSeries("nope", {}, K).ok).toBe(false);
    expect(pitSeries("ema", { len: -3 }, K).ok).toBe(false);
    expect(pitSeries("ema", { len: NaN }, K).ok).toBe(false);
    const bad = K.map((x) => [...x] as Kline); bad[50][4] = NaN;
    expect(pitSeries("ema", dflt("ema"), bad)).toMatchObject({ ok: false });
  });
  it("every causal indicator passes the run-time prefix proof on default params", () => {
    for (const d of INDICATORS) { if (d.id === "avwap") continue; expect(verifyPit(d.id, dflt(d.id), K, 8), d.id).toEqual({ ok: true }); }
  });
  it("sanity: the raw registry chikou DOES leak (future close lands in a past index) — which is why pitSeries masks it", () => {
    const ich = INDICATORS.find((d) => d.id === "ichimoku")!, p = dflt("ichimoku"), full = calc(ich, K, p), pre = calc(ich, K.slice(0, 300), p);
    const j = 300 - p.disp + 2; expect(Number.isNaN(full.chikou[j])).toBe(false); expect(Number.isNaN(pre.chikou[j])).toBe(true);
  });
});

describe("anchoredVwap (explicit anchor, fix 2)", () => {
  const anchor = K[200][0];
  it("is NaN before the anchor and finite from it", () => {
    const a = anchoredVwap(K, anchor);
    expect(a.slice(0, 200).every(Number.isNaN)).toBe(true); expect(a.slice(200).every(Number.isFinite)).toBe(true);
  });
  it("value at bar j never changes when later bars arrive (unlike the registry avwap)", () => {
    const full = anchoredVwap(K, anchor);
    for (const n of [250, 400, 599]) expect(anchoredVwap(K.slice(0, n), anchor).slice(0, n)).toEqual(full.slice(0, n).map((x) => x)); 
  });
  it("anchor after all data -> all NaN, no throw", () => expect(anchoredVwap(K, K[599][0] + MIN).every(Number.isNaN)).toBe(true));
});

describe("warm-up planning", () => {
  it("default is 350 and covers every recursive indicator at DEFAULT params", () => {
    expect(DEFAULT_WARMUP_BARS).toBe(350);
    const inst = INDICATORS.filter((d) => !["avwap", "vwap", "obv", "cvdk"].includes(d.id)).map((d) => ({ id: d.id, params: dflt(d.id) }));
    const p = planWarmup(inst); expect(p.warnings.filter((w) => w.startsWith("warm-up")), JSON.stringify(p.perIndicator)).toEqual([]);
  });
  it("reports a shortfall instead of accepting it silently, and is configurable", () => {
    const p = planWarmup([{ id: "adx", params: dflt("adx") }], 50);
    expect(p.sufficient).toBe(false); expect(p.warnings[0]).toMatch(/warm-up 50 bars </);
    expect(planWarmup([{ id: "adx", params: dflt("adx") }], 1000).sufficient).toBe(true);
  });
  it("warns that cumulative / session indicators depend on the start", () => {
    const w = planWarmup([{ id: "obv", params: {} }, { id: "vwap", params: {} }]).warnings.join("|");
    expect(w).toMatch(/obv: cumulative/); expect(w).toMatch(/vwap: resets/);
  });
});

describe("backtestWindow", () => {
  const t = (i: number) => K[i][0];
  it("places warm-up before the start and excludes it from the measured range", () => {
    const w = backtestWindow(K, t(400), t(500), 350);
    expect(w).toMatchObject({ ok: true, startIdx: 400, endIdx: 500, warmupFrom: 50 });
    if (w.ok) { expect(isMeasured(w, 399)).toBe(false); expect(isMeasured(w, 400)).toBe(true); expect(isMeasured(w, 499)).toBe(true); expect(isMeasured(w, 500)).toBe(false); }
  });
  it("fails loudly — with counts — when history before the start is too short", () => {
    const w = backtestWindow(K, t(100), t(500), 350);
    expect(w).toMatchObject({ ok: false, available: 100, required: 350 }); expect(!w.ok && w.error).toMatch(/insufficient history/);
  });
  it("is configurable and rejects empty / inverted ranges", () => {
    expect(backtestWindow(K, t(100), t(500), 50)).toMatchObject({ ok: true, warmupFrom: 50 });
    expect(backtestWindow(K, t(500), t(100)).ok).toBe(false);
    expect(backtestWindow(K, K[599][0] + 10 * MIN, K[599][0] + 20 * MIN).ok).toBe(false);
  });
});
