import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INDICATOR_BY_ID, normalizeInstance, sanitizeParams, newInstance, type IndicatorDef } from ".";
import { lastFinite } from "./audit/audit";
import { INDICATOR_META } from "./meta";
import { volumeProfile } from "./osc";
import { clampH, fitHeights, groupPanes, movePane, paneAccepts, reorder } from "./panes";
import { computeIndicator, lastValues, type Row } from "./run";
import { IndicatorSeries, type ChartLike, type SeriesLike } from "./series";
import { useIndStatus } from "./status";
import type { Kline } from "../../store";

const IV = 60000;
const K: Kline[] = Array.from({ length: 30 }, (_, i) => [i * IV, 100 + i, 102 + i, 98 + i, 100 + i, 10, 5]);
const inst = (id: string, over: Partial<ReturnType<typeof newInstance>> = {}) => ({ ...newInstance(id), ...over });

describe("index helpers", () => {
  it("sanitizeParams treats a missing step as an integer step and keeps fractional steps", () => {
    const noStep = { ...INDICATOR_BY_ID.ema, params: [{ key: "len", label: "Length", def: 5, min: 1, max: 50 }] } as IndicatorDef;
    expect(sanitizeParams(noStep, { len: 7.6 })).toEqual({ len: 8 });
    const frac = INDICATOR_BY_ID.supertrend;
    expect(sanitizeParams(frac, { mult: 2.55 }).mult).toBeCloseTo(2.55);
  });
  it("normalizeInstance accepts every stroke style", () => {
    expect(normalizeInstance({ id: "ema", style: 2 })!.style).toBe(2); expect(normalizeInstance({ id: "ema", style: 1 })!.style).toBe(1); expect(normalizeInstance({ id: "ema", style: 7 })!.style).toBe(0);
  });
});

describe("meta", () => {
  it("every indicator's firstValid / converge can be evaluated with its default params", () => {
    for (const [id, m] of Object.entries(INDICATOR_META)) {
      const p = Object.fromEntries(INDICATOR_BY_ID[id].params.map((d) => [d.key, d.def]));
      expect(Object.values(m.firstValid(p)).every(Number.isFinite), id).toBe(true); expect(Number.isFinite(m.converge(p)), id).toBe(true);
    }
  });
});

describe("volumeProfile", () => {
  const d = { t: K.map((k) => k[0]), o: K.map((k) => k[1]), h: K.map((k) => k[2]), l: K.map((k) => k[3]), c: K.map((k) => k[4]), v: K.map((k) => k[5]), tb: K.map((k) => k[6]) };
  it("spreads candle volume across price rows and conserves total volume", () => {
    const rows = volumeProfile(d, 0, 29, 10);
    expect(rows).toHaveLength(10); expect(rows.reduce((a, r) => a + r.vol, 0)).toBeCloseTo(300);
  });
  it("returns nothing for a flat range", () => {
    const flat = { ...d, h: d.h.map(() => 100), l: d.l.map(() => 100) };
    expect(volumeProfile(flat, 0, 5, 10)).toEqual([]);
  });
});

describe("panes", () => {
  it("groupPanes skips unknown indicators and appends empty custom panes", () => {
    const a = inst("rsi"), ghost = { ...inst("ema"), id: "ghost" };
    const g = groupPanes([a, ghost], ["c-1", a.pane]);
    expect(g.panes.map((p) => p.id)).toEqual([a.pane, "c-1"]); expect(g.main).toEqual([]);
  });
  it("movePane / reorder ignore impossible requests", () => {
    const a = inst("rsi"), b = inst("macd");
    expect(movePane([a, b], "nope", 1)).toEqual([a, b]); expect(movePane([a, b], a.pane, -1)).toEqual([a, b]); expect(movePane([a, b], b.pane, 1)).toEqual([a, b]);
    expect(movePane([a, b], a.pane, 1)).toEqual([b, a]);
    expect(reorder([a, b], "x", b.uid)).toEqual([a, b]); expect(reorder([a, b], a.uid, "x")).toEqual([a, b]); expect(reorder([a, b], a.uid, a.uid)).toEqual([a, b]);
    expect(reorder([a, b], a.uid, b.uid)).toEqual([b, a]);
  });
  it("paneAccepts: main takes price scale only, a pane takes its own family, an empty pane takes anything", () => {
    const rsi = inst("rsi"), stoch = inst("stoch", { pane: rsi.pane }), macd = inst("macd");
    expect(paneAccepts([], "main", "price")).toBe(true); expect(paneAccepts([], "main", "pct100")).toBe(false);
    expect(paneAccepts([rsi, stoch], rsi.pane, "pct100")).toBe(true); expect(paneAccepts([rsi], rsi.pane, "macd")).toBe(false); expect(paneAccepts([rsi], macd.pane, "macd")).toBe(true);
  });
  it("clampH / fitHeights fall back and shrink proportionally", () => {
    expect(clampH(undefined, 50, 200, 120)).toBe(120); expect(clampH(500, 200, 50, 0)).toBe(200);
    expect(fitHeights([100, 100], 40, 300)).toEqual([100, 100]); expect(fitHeights([40, 40], 40, 10)).toEqual([40, 40]); expect(fitHeights([100, 100], 40, 140)).toEqual([70, 70]);
  });
});

describe("computeIndicator", () => {
  it("rejects an indicator that throws a non-Error and values of every magnitude format correctly", () => {
    const boom = { ...INDICATOR_BY_ID.ema, calc: () => { throw "bad"; } } as IndicatorDef;
    expect(computeIndicator(boom, newInstance("ema"), K)).toEqual({ ok: false, error: "Calculation failed: bad" });
  });
  it("lastValues formats millions, thousands, small and missing values", () => {
    const r = (value?: number): Row[] => [{ time: 1, value }];
    expect(lastValues({ a: r(2_500_000), b: r(12_345), c: r(0.5), d: r(42), e: r(undefined), f: [] })).toBe("2.50M 12.3K 0.5000 42.00 – –");
  });
});

describe("IndicatorSeries", () => {
  const fakeChart = () => {
    const calls: string[] = [];
    const mk = (kind: string): SeriesLike => ({ setData: () => void calls.push(`${kind}.set`), update: () => void calls.push(`${kind}.upd`), createPriceLine: () => void calls.push(`${kind}.line`) });
    const opts: Record<string, unknown>[] = [];
    const chart: ChartLike = { addLineSeries: (o) => { opts.push(o); return mk("line"); }, addHistogramSeries: (o) => { opts.push(o); return mk("hist"); }, removeSeries: () => void calls.push("remove") };
    return { chart, calls, opts };
  };
  const rowsFor = (def: IndicatorDef, n: number): Record<string, Row[]> => Object.fromEntries(def.lines.map((l) => [l.key, Array.from({ length: n }, (_, i) => ({ time: i, value: i }))]));

  it("falls back to the line colour, shows the last value only for the primary line and can ignore a series for autoscale", () => {
    const { chart, opts } = fakeChart(); const def = INDICATOR_BY_ID.macd;
    let ignore = true;
    new IndicatorSeries(chart, def, { ...newInstance("macd"), colors: {} }, true, () => ignore);
    expect(opts[0].color).toBe(def.lines[0].color);
    const provider = opts[0].autoscaleInfoProvider as (b: () => unknown) => unknown;
    expect(provider(() => "base")).toBeNull(); ignore = false; expect(provider(() => "base")).toBe("base");
    const plain = fakeChart(); new IndicatorSeries(plain.chart, def, newInstance("macd"));
    expect(plain.opts[0].autoscaleInfoProvider).toBeUndefined(); expect(plain.opts[0].lastValueVisible).toBe(false);
  });
  it("does not leave series behind if construction fails, and a failed full write propagates", () => {
    const { chart, calls } = fakeChart(); const def = INDICATOR_BY_ID.macd;
    let n = 0; const flaky: ChartLike = { ...chart, addLineSeries: (o) => { if (++n === 2) throw new Error("no more"); return chart.addLineSeries(o); } };
    expect(() => new IndicatorSeries(flaky, def, newInstance("macd"))).toThrow("no more"); expect(calls).toContain("remove");
    const broken: SeriesLike = { setData: () => { throw new Error("rejected"); }, update: () => undefined, createPriceLine: () => undefined };
    const s = new IndicatorSeries({ addLineSeries: () => broken, addHistogramSeries: () => broken, removeSeries: () => undefined }, INDICATOR_BY_ID.ema, newInstance("ema"));
    expect(() => s.apply(rowsFor(INDICATOR_BY_ID.ema, 30), K, 0, "k")).toThrow("rejected");
  });
  it("a rejected incremental update triggers a full rewrite", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const def = INDICATOR_BY_ID.ema; let reject = false; const calls: string[] = [];
    const series: SeriesLike = { setData: () => void calls.push("set"), update: () => { if (reject) throw new Error("oldest"); calls.push("upd"); }, createPriceLine: () => undefined };
    const s = new IndicatorSeries({ addLineSeries: () => series, addHistogramSeries: () => series, removeSeries: () => undefined }, def, newInstance("ema"));
    s.apply(rowsFor(def, 30), K, 0, "k"); expect(calls).toEqual(["set"]);
    reject = true; s.apply(rowsFor(def, 30), K, 0, "k");
    expect(calls).toEqual(["set", "set"]); expect(warn).toHaveBeenCalled(); warn.mockRestore();
  });
});

describe("useIndStatus", () => {
  beforeEach(() => useIndStatus.setState({ err: {}, note: {}, nonce: {}, val: {} }));
  it("stores values / notes / errors, ignores identical writes and clears on null", () => {
    const s = () => useIndStatus.getState();
    s().setVal("u", "1"); s().setNote("u", "n"); s().setErr("u", "e");
    expect(s()).toMatchObject({ val: { u: "1" }, note: { u: "n" }, err: { u: "e" } });
    const before = s(); s().setVal("u", "1"); s().setNote("u", "n"); s().setErr("u", "e"); expect(s().val).toBe(before.val); expect(s().note).toBe(before.note); expect(s().err).toBe(before.err);
    s().setNote("u", null); s().setErr("u", null); expect(s().note).toEqual({}); expect(s().err).toEqual({});
    s().retry("u"); s().retry("u"); expect(s().nonce.u).toBe(2);
  });
});

describe("audit helpers", () => {
  it("lastFinite is -1 when nothing is finite", () => { expect(lastFinite([NaN, NaN])).toBe(-1); expect(lastFinite([1, NaN])).toBe(0); });
});
afterEach(() => vi.restoreAllMocks());
