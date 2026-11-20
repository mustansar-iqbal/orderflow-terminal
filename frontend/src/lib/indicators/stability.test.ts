import { afterEach, describe, expect, it, vi } from "vitest";
import { INDICATORS, INDICATOR_BY_ID, newInstance, normalizeInstance, type IndicatorDef, type IndicatorInstance } from ".";
import type { Kline } from "../../store";
import { computeIndicator, type Row } from "./run";
import { IndicatorSeries, type ChartLike, type SeriesLike } from "./series";
import { useIndStatus } from "./status";

/** Strict stand-in for lightweight-charts 4.2: it enforces the same invariants that blanked the app in the browser
 *  ("Cannot update oldest data", ascending setData, use-after-dispose). */
class FakeSeries implements SeriesLike {
  data: Row[] = []; removed = false;
  constructor(private chart: FakeChart) {}
  private live() { if (this.chart.disposed || this.removed) throw new Error("Object is disposed"); }
  setData(d: Row[]) { this.live(); for (let i = 1; i < d.length; i++) if (!(d[i].time > d[i - 1].time)) throw new Error("data must be asc ordered by time"); this.data = d.slice(); }
  update(r: Row) {
    this.live();
    const last = this.data[this.data.length - 1];
    if (last && r.time < last.time) throw new Error("Cannot update oldest data");
    if (last && r.time === last.time) this.data[this.data.length - 1] = r; else this.data.push(r);
  }
  createPriceLine() { this.live(); return {}; }
}
class FakeChart implements ChartLike {
  disposed = false; all: FakeSeries[] = []; failAfter = Infinity;
  private mk() { if (this.disposed) throw new Error("Object is disposed"); if (this.all.length >= this.failAfter) throw new Error("boom"); const s = new FakeSeries(this); this.all.push(s); return s; }
  addLineSeries() { return this.mk(); } addHistogramSeries() { return this.mk(); }
  removeSeries(s: SeriesLike) { if (this.disposed) throw new Error("Object is disposed"); (s as FakeSeries).removed = true; }
  get alive() { return this.all.filter((s) => !s.removed); }
}

const mk = (n: number, t0 = 1_700_000_000_000 - (1_700_000_000_000 % 60000)): Kline[] =>
  Array.from({ length: n }, (_, i) => { const c = 100 + Math.sin(i / 7) * 5 + i * 0.01; return [t0 + i * 60000, c - 0.2, c + 1, c - 1, c, 10 + (i % 5), 5 + (i % 3)] as Kline; });
const params = (d: IndicatorDef, over: Record<string, number> = {}) => ({ ...Object.fromEntries(d.params.map((p) => [p.key, p.def])), ...over });
const inst = (id: string, over: Record<string, number> = {}): IndicatorInstance => ({ ...newInstance(id), params: params(INDICATOR_BY_ID[id], over) });
const draw = (_chart: FakeChart, i: IndicatorInstance, k: Kline[]) => {
  const def = INDICATOR_BY_ID[i.id], r = computeIndicator(def, i, k);
  if (!r.ok) throw new Error(r.error);
  return r.rows;
};
/** Mirrors the live feed: forming candle replaced in place, or the next candle appended. */
const tickSame = (k: Kline[]) => { const x = k[k.length - 1]; k[k.length - 1] = [x[0], x[1], x[2] + 0.5, x[3], x[4] + 0.1, x[5] + 1, x[6]]; };
const tickNew = (k: Kline[]) => { const x = k[k.length - 1]; k.push([x[0] + 60000, x[4], x[4] + 1, x[4] - 1, x[4], 1, 0.5]); };

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("original crash: 'Cannot update oldest data' on live ticks", () => {
  it("the fake chart reproduces the old update pattern (last two points every tick) as a throw", () => {
    const c = new FakeChart(), s = c.addLineSeries(); s.setData([{ time: 1 }, { time: 2 }]);
    expect(() => { s.update({ time: 1 }); }).toThrow("Cannot update oldest data");
  });
  it.each(INDICATORS.map((d) => d.id))("%s survives in-place ticks, new candles and a symbol switch", (id) => {
    const chart = new FakeChart(), i = inst(id), k = mk(300), s = new IndicatorSeries(chart, INDICATOR_BY_ID[id], i);
    s.apply(draw(chart, i, k), k, 0, "p");
    for (let n = 0; n < 5; n++) { tickSame(k); s.apply(draw(chart, i, k), k, 0, "p"); }
    tickNew(k); s.apply(draw(chart, i, k), k, 0, "p");
    for (let n = 0; n < 3; n++) { tickSame(k); s.apply(draw(chart, i, k), k, 0, "p"); }
    const k2 = mk(250, 1_600_000_000_000 - (1_600_000_000_000 % 60000)); // other symbol/timeframe -> different first candle
    s.apply(draw(chart, i, k2), k2, 1, "p");
    for (const fs of chart.alive) expect(fs.data.length).toBe(250);
    s.dispose();
    expect(chart.alive.length).toBe(0);
  });
  it("prepended history and parameter change both trigger a full rewrite, never an update of old points", () => {
    const chart = new FakeChart(), i = inst("rsi"), k = mk(200), s = new IndicatorSeries(chart, INDICATOR_BY_ID.rsi, i);
    s.apply(draw(chart, i, k), k, 0, "a");
    const older = mk(100, k[0][0] - 100 * 60000), all = [...older, ...k];
    s.apply(draw(chart, i, all), all, 0, "a");
    s.apply(draw(chart, { ...i, params: { len: 7 } }, all), all, 0, "b");
    expect(chart.alive[0].data.length).toBe(300);
  });
  it("an incremental write the chart rejects falls back to a full rewrite instead of throwing", () => {
    const chart = new FakeChart(), i = inst("sma"), k = mk(100), s = new IndicatorSeries(chart, INDICATOR_BY_ID.sma, i);
    s.apply(draw(chart, i, k), k, 0, "p");
    const fs = chart.alive[0], real = fs.update.bind(fs); let once = true;
    fs.update = (r) => { if (once) { once = false; throw new Error("rejected"); } real(r); };
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    tickSame(k);
    expect(() => s.apply(draw(chart, i, k), k, 0, "p")).not.toThrow();
    expect(fs.data.length).toBe(100);
  });
});

describe("safe apply workflow", () => {
  it("invalid parameters are rejected before anything touches the chart", () => {
    const d = INDICATOR_BY_ID.sma;
    for (const bad of [NaN, Infinity, -1, 0, 501, 2.5e9]) expect(computeIndicator(d, { params: { len: bad }, colors: {} }, mk(50)).ok).toBe(false);
    expect(computeIndicator(d, { params: {}, colors: {} }, mk(50)).ok).toBe(false);
  });
  it("insufficient history never throws: error for <2 candles, explanatory note when warm-up exceeds the data", () => {
    for (const id of INDICATORS.map((d) => d.id)) for (const n of [0, 1, 2, 5]) {
      const r = computeIndicator(INDICATOR_BY_ID[id], inst(id), mk(n));
      if (n < 2) expect(r.ok).toBe(false);
      if (r.ok) for (const rows of Object.values(r.rows)) expect(rows.length).toBe(n);
    }
    const r = computeIndicator(INDICATOR_BY_ID.sma, inst("sma", { len: 200 }), mk(50));
    expect(r.ok && r.note).toMatch(/needs more history/);
  });
  it("calculation exception and malformed output become errors, not throws", () => {
    const boom: IndicatorDef = { ...INDICATOR_BY_ID.sma, calc: () => { throw new Error("kaboom"); } };
    const short: IndicatorDef = { ...INDICATOR_BY_ID.sma, calc: () => ({ v: [1, 2] }) };
    const missing: IndicatorDef = { ...INDICATOR_BY_ID.sma, calc: () => ({}) };
    const notArr: IndicatorDef = { ...INDICATOR_BY_ID.sma, calc: () => ({ v: "x" as unknown as number[] }) };
    expect(computeIndicator(boom, inst("sma"), mk(50))).toEqual({ ok: false, error: "Calculation failed: kaboom" });
    for (const d of [short, missing, notArr]) expect(computeIndicator(d, inst("sma"), mk(50)).ok).toBe(false);
  });
  it("NaN / ±Infinity in output become whitespace rows; bad candles are refused", () => {
    const wild: IndicatorDef = { ...INDICATOR_BY_ID.sma, calc: (d) => ({ v: d.c.map((_, i) => (i % 3 === 0 ? NaN : i % 3 === 1 ? Infinity : 1)) }) };
    const r = computeIndicator(wild, inst("sma"), mk(30));
    expect(r.ok && r.rows.v.every((x) => x.value === undefined || Number.isFinite(x.value))).toBe(true);
    const dup = mk(10); dup[5][0] = dup[4][0];
    expect(computeIndicator(INDICATOR_BY_ID.sma, inst("sma"), dup).ok).toBe(false);
    const nan = mk(10); nan[3][4] = NaN;
    expect(computeIndicator(INDICATOR_BY_ID.sma, inst("sma"), nan).ok).toBe(false);
  });
  it("series creation is all-or-nothing: a failure part-way leaves no series on the chart", () => {
    const chart = new FakeChart(); chart.failAfter = 1; // 2nd series of Bollinger fails
    expect(() => new IndicatorSeries(chart, INDICATOR_BY_ID.bb, inst("bb"))).toThrow("boom");
    expect(chart.alive.length).toBe(0);
  });
  it("a failing indicator does not disturb another one on the same chart", () => {
    const chart = new FakeChart(), k = mk(200), good = inst("ema"), s = new IndicatorSeries(chart, INDICATOR_BY_ID.ema, good);
    s.apply(draw(chart, good, k), k, 0, "p");
    const before = chart.alive[0].data.length;
    chart.failAfter = 1;
    expect(() => new IndicatorSeries(chart, INDICATOR_BY_ID.macd, inst("macd"))).toThrow();
    tickSame(k); s.apply(draw(chart, good, k), k, 0, "p");
    expect(chart.alive.length).toBe(1); expect(chart.alive[0].data.length).toBe(before);
  });
  it("dispose is idempotent and safe after the chart itself was disposed (remove during teardown)", () => {
    const chart = new FakeChart(), s = new IndicatorSeries(chart, INDICATOR_BY_ID.rsi, inst("rsi"));
    chart.disposed = true;
    expect(() => { s.dispose(); s.dispose(); }).not.toThrow();
  });
});

describe("stress", () => {
  it("every indicator at min/max/default params on tiny and large data: never throws, rows always chart-legal", () => {
    const sizes = [2, 40, 600];
    for (const d of INDICATORS) {
      const sets = [params(d), Object.fromEntries(d.params.map((p) => [p.key, p.min])), Object.fromEntries(d.params.map((p) => [p.key, p.max]))];
      for (const p of sets) for (const n of sizes) {
        const r = computeIndicator(d, { params: p, colors: {} }, mk(n));
        if (!r.ok) throw new Error(`${d.id} ${JSON.stringify(p)} n=${n}: ${r.error}`);
        for (const rows of Object.values(r.rows)) {
          expect(rows.length).toBe(n);
          rows.forEach((x, i) => { if (i) expect(x.time).toBeGreaterThan(rows[i - 1].time); if (x.value !== undefined) expect(Number.isFinite(x.value)).toBe(true); });
        }
      }
    }
  });
  it("large history (30k candles), all indicators, within a sane budget", () => {
    const k = mk(30000), t0 = performance.now();
    for (const d of INDICATORS) { const r = computeIndicator(d, inst(d.id), k); expect(r.ok).toBe(true); }
    expect(performance.now() - t0).toBeLessThan(10000);
  });
  it("rapid live updates: 5k ticks incl. new candles keep series length == candle count (bounded)", () => {
    const chart = new FakeChart(), k = mk(300), i = inst("macd"), s = new IndicatorSeries(chart, INDICATOR_BY_ID.macd, i);
    s.apply(draw(chart, i, k), k, 0, "p");
    for (let n = 0; n < 5000; n++) { if (n % 50 === 49) tickNew(k); else tickSame(k); s.apply(draw(chart, i, k), k, 0, "p"); }
    for (const fs of chart.alive) expect(fs.data.length).toBe(k.length);
  });
  it("duplicate instances and repeated parameter changes", () => {
    const chart = new FakeChart(), k = mk(200), a = inst("ema", { len: 9 }), b = inst("ema", { len: 9 });
    expect(a.uid).not.toBe(b.uid);
    const sa = new IndicatorSeries(chart, INDICATOR_BY_ID.ema, a), sb = new IndicatorSeries(chart, INDICATOR_BY_ID.ema, b);
    for (let len = 2; len < 120; len += 3) { const p = { ...a, params: { len } }; sa.apply(draw(chart, p, k), k, 0, `len${len}`); sb.apply(draw(chart, p, k), k, 0, `len${len}`); }
    expect(chart.alive.length).toBe(2);
  });
});

describe("saved / imported indicator lists", () => {
  it("normalizeInstance rebuilds junk safely and drops unknown indicators", () => {
    expect(normalizeInstance({ id: "does-not-exist" })).toBeNull(); expect(normalizeInstance(null)).toBeNull(); expect(normalizeInstance("x")).toBeNull();
    const n = normalizeInstance({ id: "rsi", params: { len: "abc" }, width: 99, style: 7, colors: null, visible: "no" })!;
    expect(n.params.len).toBe(14); expect(n.width).toBe(4); expect(n.style).toBe(0); expect(n.visible).toBe(true); expect(n.colors.v).toBeTruthy();
    expect(normalizeInstance({ id: "sma", params: { len: 2.5 } })!.params.len).toBe(3);
    expect(normalizeInstance({ id: "sma", params: { len: 1e9 } })!.params.len).toBe(500);
  });
  it("store: refresh with a corrupted saved list loads only valid, unique instances; imports are cleaned too", async () => {
    const saved = [{ uid: "x", id: "rsi", params: { len: -5 } }, { uid: "x", id: "rsi", params: { len: 14 } }, { id: "ghost" }, 42, null];
    const mem = new Map<string, string>([["of.indicators.v1", JSON.stringify(saved)]]);
    vi.stubGlobal("localStorage", { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) });
    vi.resetModules();
    const { useIndicators } = await import("./store");
    const l = useIndicators.getState().list;
    expect(l.length).toBe(2); expect(new Set(l.map((x) => x.uid)).size).toBe(2); expect(l.every((x) => x.params.len >= 1)).toBe(true);
    useIndicators.getState().replaceAll([{ id: "ghost" } as unknown as IndicatorInstance, { id: "macd", params: { fast: 0 } } as unknown as IndicatorInstance]);
    expect(useIndicators.getState().list.map((x) => x.id)).toEqual(["macd"]);
    expect(useIndicators.getState().list[0].params.fast).toBe(1);
    vi.stubGlobal("localStorage", { getItem: () => "{not json", setItem: () => undefined });
    vi.spyOn(console, "warn").mockImplementation(() => undefined); vi.resetModules();
    expect((await import("./store")).useIndicators.getState().list).toEqual([]);
  });
});

describe("status store", () => {
  it("identical writes are no-ops (cannot cause render loops); retry clears the error and bumps the nonce", () => {
    const s = useIndStatus.getState(); s.setErr("u1", "bad");
    const snap = useIndStatus.getState().err; s.setErr("u1", "bad");
    expect(useIndStatus.getState().err).toBe(snap);
    s.retry("u1");
    expect(useIndStatus.getState().err.u1).toBeUndefined(); expect(useIndStatus.getState().nonce.u1).toBe(1);
  });
});
