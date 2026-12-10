import { afterEach, describe, expect, it, vi } from "vitest";
import { INDICATOR_BY_ID } from "../indicators";
import { INDICATOR_META } from "../indicators/meta";
import { genKlines, paramSets } from "../indicators/audit/audit";
import { planWarmup, pitSeries, verifyPit } from "./pit";

const K = genKlines(600, 5);
const ema = INDICATOR_BY_ID.ema, P = paramSets(ema).default;
afterEach(() => vi.restoreAllMocks());

describe("pitSeries failure paths", () => {
  it("refuses a non-causal indicator without a note using the generic hint", () => {
    const meta = INDICATOR_META.ema, orig = meta.causal, note = meta.note;
    meta.causal = false; delete meta.note;
    try { expect(pitSeries("ema", P, K)).toEqual({ ok: false, error: 'indicator "ema" is not point-in-time safe: see meta' }); }
    finally { meta.causal = orig; if (note !== undefined) meta.note = note; }
  });
  it("reports a throwing calc (Error or not) without throwing", () => {
    const spy = vi.spyOn(ema, "calc").mockImplementation(() => { throw new Error("kaboom"); });
    expect(pitSeries("ema", P, K)).toEqual({ ok: false, error: "ema: calculation failed: kaboom" });
    spy.mockImplementation(() => { throw "plain"; });
    expect(pitSeries("ema", P, K)).toEqual({ ok: false, error: "ema: calculation failed: plain" });
  });
  it("rejects output lines of the wrong shape or length", () => {
    const spy = vi.spyOn(ema, "calc").mockReturnValue({ v: [1, 2, 3] });
    expect(pitSeries("ema", P, K)).toEqual({ ok: false, error: "ema.v: bad output length" });
    spy.mockReturnValue({});
    expect(pitSeries("ema", P, K)).toEqual({ ok: false, error: "ema.v: bad output length" });
  });
});

describe("verifyPit", () => {
  it("passes the failure of the full-series computation through", () => {
    expect(verifyPit("nope", {}, K)).toEqual({ ok: false, line: 'unknown indicator "nope"', index: -1 });
  });
  it("skips prefixes the library cannot compute and accepts a prefix-invariant series", () => {
    vi.spyOn(ema, "calc").mockImplementation((d) => { if (d.c.length < 50) throw new Error("too short"); return { v: d.c.map(() => 1) }; });
    expect(verifyPit("ema", P, K)).toEqual({ ok: true });
  });
  it("reports the first line/index where a value changes when later bars arrive", () => {
    vi.spyOn(ema, "calc").mockImplementation((d) => ({ v: d.c.map(() => d.c.length) }));
    expect(verifyPit("ema", P, K)).toEqual({ ok: false, line: "v", index: 2 });
  });
});

describe("planWarmup", () => {
  it("warns about unknown indicators and keeps going", () => {
    const w = planWarmup([{ id: "ghost", params: {} }]);
    expect(w).toMatchObject({ required: 0, sufficient: true, warnings: ['unknown indicator "ghost"'], perIndicator: {} });
  });
});
