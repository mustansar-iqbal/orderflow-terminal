import { describe, expect, it } from "vitest";
import type { Kline } from "../../store";
import { idxOf, snap, timeAt } from "./coords";

const MS = 60000;
const mk = (times: number[]): Kline[] => times.map((t, i) => [t, 100 + i, 110 + i, 90 + i, 105 + i, 1, 0]);
const K = mk([0, MS, 2 * MS, 5 * MS, 6 * MS]); // gap between index 2 and 3

describe("idxOf / timeAt", () => {
  it("round-trips inside the series, including across a gap", () => {
    for (const t of [0, 30000, MS, 2.5 * MS, 4 * MS, 5.5 * MS]) expect(timeAt(K, idxOf(K, t, MS), MS)).toBeCloseTo(t, 6);
  });
  it("maps exact candle times to integer indices", () => { K.forEach((k, i) => expect(idxOf(K, k[0], MS)).toBe(i)); });
  it("extrapolates by interval before the first and after the last candle", () => {
    expect(idxOf(K, -2 * MS, MS)).toBe(-2); expect(idxOf(K, 8 * MS, MS)).toBe(6);
    expect(timeAt(K, 6, MS)).toBe(8 * MS); expect(timeAt(K, -1, MS)).toBe(-MS);
  });
  it("a drawing keeps its index relative to newer candles when older ones are prepended", () => {
    const older = mk([-2 * MS, -MS]).concat(K), t = 2 * MS;
    expect(idxOf(older, t, MS) - idxOf(K, t, MS)).toBe(2);
  });
  it("handles an empty series", () => { expect(idxOf([], 5, MS)).toBe(0); expect(timeAt([], 3, MS)).toBe(0); });
});

describe("snap", () => {
  const yPx = (p: number) => 1000 - p; // 1px per price unit
  it("off leaves the point alone", () => { expect(snap(K, MS, { t: 10, p: 1 }, 0, yPx, "off")).toEqual({ t: 10, p: 1 }); });
  it("weak snaps only within the pixel threshold", () => {
    const c = K[1]; // O101 H111 L91 C106
    expect(snap(K, MS, { t: MS + 5, p: 109 }, yPx(109), yPx, "weak")).toEqual({ t: MS, p: 111 });
    expect(snap(K, MS, { t: MS + 5, p: 150 }, yPx(150), yPx, "weak")).toEqual({ t: MS + 5, p: 150 });
    expect(c[2]).toBe(111);
  });
  it("strong always snaps to the nearest OHLC", () => { expect(snap(K, MS, { t: MS, p: 150 }, yPx(150), yPx, "strong")).toEqual({ t: MS, p: 111 }); });
  it("does not snap beyond the last candle", () => { expect(snap(K, MS, { t: 20 * MS, p: 5 }, 0, yPx, "strong")).toEqual({ t: 20 * MS, p: 5 }); });
});
