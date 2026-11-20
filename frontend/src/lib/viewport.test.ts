import { describe, expect, it } from "vitest";
import { indexAtTime, isAway, makeAnchor, restoreRange, timeAtIndex, viewRange } from "./viewport";

const M = 60_000, times = (n: number, step = M) => Array.from({ length: n }, (_, i) => 1_000_000 + i * step);
const mk = (r: { from: number; to: number }, t: number[], step: number, sym: string, away: boolean) => makeAnchor(r, t.length, (i) => t[i], step, sym, away);

describe("viewRange", () => {
  it("ends with the configured future space after the newest candle", () => expect(viewRange(1000, 200, 6)).toEqual({ from: 805, to: 1005 }));
  it("does not squeeze a short history into the corner", () => expect(viewRange(50, 200, 6).from).toBe(-0.5));
  it("honours a zero right margin", () => expect(viewRange(1000, 200, 0).to).toBe(999));
});

describe("isAway", () => {
  it("is live while any future space or the last candle is in view", () => { expect(isAway(6)).toBe(false); expect(isAway(0)).toBe(false); });
  it("is away once the newest candle is off-screen", () => { expect(isAway(-0.1)).toBe(true); expect(isAway(-300)).toBe(true); });
  it("is not away before the chart has data", () => expect(isAway(null)).toBe(false));
});

describe("indexAtTime", () => {
  const t = times(10);
  it("finds exact + nearest candles", () => { expect(indexAtTime(t, t[4])).toBe(4); expect(indexAtTime(t, t[4] + 10_000)).toBe(4); expect(indexAtTime(t, t[4] + 40_000)).toBe(5); });
  it("clamps outside the data and handles empty", () => { expect(indexAtTime(t, 0)).toBe(0); expect(indexAtTime(t, 9e12)).toBe(9); expect(indexAtTime([], 5)).toBe(-1); });
});

describe("restoreRange (reconnect / timeframe change)", () => {
  const t1 = times(1000);
  it("no anchor, other symbol or no data => live view", () => {
    expect(restoreRange(null, "BTC", t1, M, 200, 6)).toEqual(viewRange(1000, 200, 6));
    const a = mk({ from: 100, to: 200 }, t1, M, "ETH", true);
    expect(restoreRange(a, "BTC", t1, M, 200, 6)).toEqual(viewRange(1000, 200, 6));
    expect(restoreRange(mk({ from: 100, to: 200 }, t1, M, "BTC", true), "BTC", [], M, 200, 6)).toEqual(viewRange(0, 200, 6));
  });
  it("away + same timeframe (snapshot resync): exact same candles stay in view, even if the snapshot is longer", () => {
    const a = mk({ from: 100, to: 200 }, t1, M, "BTC", true)!;
    expect(restoreRange(a, "BTC", t1, M, 200, 6)).toEqual({ from: 100, to: 200 });
    const longer = times(1100).map((x) => x - 100 * M); // 100 older candles prepended
    expect(restoreRange(a, "BTC", longer, M, 200, 6)).toEqual({ from: 200, to: 300 });
  });
  it("away + timeframe change: same centre time, default zoom", () => {
    const a = mk({ from: 100, to: 200 }, t1, M, "BTC", true)!; // centre = candle 150 @1m
    const t5 = times(500, 5 * M);                                       // 5m candles, same start
    const r = restoreRange(a, "BTC", t5, 5 * M, 100, 6), c = (r.from + r.to) / 2;
    expect(t5[Math.round(c)]).toBe(t1[150] - ((t1[150] - t5[0]) % (5 * M)));
    expect(r.to - r.from).toBe(100);
  });
  it("live follower stays live after any reset (keeps zoom on the same timeframe)", () => {
    const a = mk({ from: 900, to: 1006 }, t1, M, "BTC", false)!;
    expect(restoreRange(a, "BTC", times(1010), M, 200, 6)).toEqual({ from: 909, to: 1015 });
    expect(restoreRange(a, "BTC", times(300, 15 * M), 15 * M, 200, 6)).toEqual(viewRange(300, 200, 6));
  });
  it("anchor centre past the newest candle extrapolates", () => {
    expect(timeAtIndex(10, (i) => times(10)[i], 12, M)).toBe(times(10)[9] + 3 * M);
    expect(timeAtIndex(10, (i) => times(10)[i], -2, M)).toBe(times(10)[0] - 2 * M);
  });
});
