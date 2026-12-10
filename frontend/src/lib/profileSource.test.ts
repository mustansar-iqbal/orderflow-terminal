import { describe, expect, it } from "vitest";
import type { FpCandle } from "./footprint";
import { DAY_MS } from "./profile";
import { lowerBound, rangeCandles, sourceProfile, visibleSessions } from "./profileSource";
import type { Kline } from "../store";

const D0 = 20_000 * DAY_MS, H = 3_600_000;
const k: Kline[] = Array.from({ length: 48 }, (_, i) => [D0 + i * H, 10, 11, 9, 10, 1, 1]); // two UTC days, hourly
const fp = (covered: (i: number) => boolean) => new Map<number, FpCandle>(k.flatMap((x, i): [number, FpCandle][] => covered(i) ? [[x[0], { t: x[0], levels: new Map([[1, [1, 2]]]), ohlc: null, trades: 3 }]] : []));
const O = { offsetMs: 0, compositeDays: 2, fixedFrom: D0, fixedTo: D0 + 5 * H };

describe("lowerBound / rangeCandles", () => {
  it("finds the first candle at or after t and skips candles without trade data", () => {
    expect(lowerBound(k, D0 + 5 * H)).toBe(5); expect(lowerBound(k, D0 - 1)).toBe(0); expect(lowerBound(k, D0 + 99 * H)).toBe(48);
    expect(rangeCandles(k, fp((i) => i % 2 === 0), D0, D0 + 4 * H).map((c) => c.t)).toEqual([D0, D0 + 2 * H]);
  });
});

describe("visibleSessions", () => {
  it("returns every session intersecting the index range, with all its candles", () => {
    expect(visibleSessions(k, fp(() => true), 0, 0, 47)).toHaveLength(2);
    const one = visibleSessions(k, fp(() => true), 0, -5, 3); // negative start clamps to 0
    expect(one).toHaveLength(1); expect(one[0].candles).toHaveLength(24);
    expect(visibleSessions(k, fp(() => true), 0, 30, 999)).toHaveLength(1); // end clamps to the last candle
  });
  it("is empty without candles", () => { expect(visibleSessions([], new Map(), 0, 0, 0)).toEqual([]); });
});

describe("sourceProfile", () => {
  const all = fp(() => true);
  it("visible range / current session / composite / fixed range, each with its label", () => {
    expect(sourceProfile("visible", k, all, { i0: 2, i1: 5 }, O)).toMatchObject({ label: "Visible range", candles: 4 });
    expect(sourceProfile("visible", k, all, { i0: -3, i1: 999 }, O)?.candles).toBe(48);
    expect(sourceProfile("session", k, all, null, O)).toMatchObject({ label: "Current session", candles: 24 });
    expect(sourceProfile("composite", k, all, null, O)).toMatchObject({ label: "Composite (2 sessions)", candles: 48 });
    expect(sourceProfile("fixed", k, all, null, O)).toMatchObject({ label: "Fixed range", candles: 5 });
  });
  it("is null when there is nothing to show: no klines, no viewport, empty/invalid fixed range, no trade coverage", () => {
    expect(sourceProfile("session", [], all, null, O)).toBeNull();
    expect(sourceProfile("visible", k, all, null, O)).toBeNull();
    expect(sourceProfile("fixed", k, all, null, { ...O, fixedTo: O.fixedFrom })).toBeNull();
    expect(sourceProfile("session", k, new Map(), null, O)).toBeNull();
  });
  it("reuses the merged profile while the candle set is unchanged and rebuilds when trades change", () => {
    const a = sourceProfile("session", k, all, null, O)!;
    expect(sourceProfile("session", k, all, null, O)).toBe(a);
    const grown = fp(() => true); grown.get(k[24][0])!.trades++;
    expect(sourceProfile("session", k, grown, null, O)).not.toBe(a);
  });
});
