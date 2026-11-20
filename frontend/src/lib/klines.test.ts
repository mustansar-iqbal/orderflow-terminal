import { describe, expect, it } from "vitest";
import type { Kline } from "../store";
import { prependOlder, validKline } from "./klines";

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
});
