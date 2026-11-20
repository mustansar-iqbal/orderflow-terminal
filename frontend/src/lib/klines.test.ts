import { describe, expect, it } from "vitest";
import type { Kline } from "../store";
import { prependOlder, tailSync, validKline } from "./klines";

const M = 6e4;
const k = (i: number, o = 10, h = 12, l = 9, c = 11): Kline => [i * M, o, h, l, c, 5, 2];

describe("klines", () => {
  it("validates OHLCV + alignment", () => {
    expect(validKline(k(1), M)).toBe(true);
    expect(validKline(k(1, 10, 9, 9, 11), M)).toBe(false); // high < close
    expect(validKline([M + 1, 10, 12, 9, 11, 5, 2], M)).toBe(false); // misaligned
    expect(validKline([M, 10, 12, 9, 11, 5, 6], M)).toBe(false); // taker buy > volume
  });
  it("prepends sorted, deduped, only older, drops invalid", () => {
    const cur = [k(10), k(11)];
    const out = prependOlder(cur, [k(9), k(7), k(8), k(8), k(10), k(6, 10, 1, 9, 11)], M);
    expect(out.map((x) => x[0] / M)).toEqual([7, 8, 9, 10, 11]);
    expect(prependOlder(cur, [k(10)], M)).toBe(cur); // nothing new -> same ref
  });
  describe("tailSync (rAF-paused tab catch-up)", () => {
    const dl = (x: Kline) => 2 * x[6] - x[5];
    const row = (i: number, buy: number): Kline => [i * M, 10, 12, 9, 11, 5, buy];
    it("same forming candle: one row, cvd = base + delta", () => {
      const r = tailSync([row(0, 1), row(1, 3)], 2, 10, dl);
      expect(r.rows.map((x) => x[0])).toEqual([M]);
      expect(r.cvd).toEqual([10 + dl(row(1, 3))]);
      expect(r.cvdBase).toBe(10);
    });
    it("one new candle: previous gets final close, then new", () => {
      const r = tailSync([row(0, 1), row(1, 3), row(2, 4)], 2, 10, dl); // chart held [0,1]; base = cvd before candle 1
      expect(r.rows.map((x) => x[0])).toEqual([M, 2 * M]);
      expect(r.cvdBase).toBe(10 + dl(row(1, 3)));
    });
    it("many missed candles: all in order, no duplicates, cvd == full recompute", () => {
      const k = [row(0, 1), row(1, 3), row(2, 4), row(3, 0), row(4, 5)];
      const r = tailSync(k, 2, 10, dl); // chart only knew candles 0..1
      expect(r.rows.map((x) => x[0] / M)).toEqual([1, 2, 3, 4]);
      let acc = 10; const full = k.slice(1).map((x) => (acc += dl(x)));
      expect(r.cvd).toEqual(full);
      expect(r.cvdBase).toBe(full[full.length - 2]);
    });
  });
});
