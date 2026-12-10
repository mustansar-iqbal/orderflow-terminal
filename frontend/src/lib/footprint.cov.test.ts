import { describe, expect, it } from "vitest";
import { fmtQty, imbalances, totals, type FpCandle } from "./footprint";

const candle = (cells: [number, number, number][]): FpCandle => ({ t: 0, ohlc: null, trades: 0, levels: new Map(cells.map(([l, b, a]) => [l, [b, a]])) });

describe("footprint edge cases", () => {
  it("totals of an empty candle have a 0% delta (no division by zero)", () => {
    expect(totals(candle([]))).toEqual({ bid: 0, ask: 0, volume: 0, delta: 0, deltaPct: 0 });
  });
  it("diagonal imbalance flags sell imbalances (bid[L] >= ratio * ask[L+1])", () => {
    const im = imbalances(candle([[10, 30, 0], [11, 1, 5]]), 3, 0, 2);
    expect([...im.sell]).toEqual([10]);
    expect([...im.buy]).toEqual([]);
  });
  it("fmtQty: compact M/k with auto or fixed decimals, and adaptive precision below 1k", () => {
    expect(fmtQty(2.5e6)).toBe("2.50M"); expect(fmtQty(2.5e6, 1)).toBe("2.5M");
    expect(fmtQty(2500)).toBe("2.5k"); expect(fmtQty(2500, 3)).toBe("2.500k");
    expect(fmtQty(2500, "auto", false)).toBe("2500"); expect(fmtQty(12.345, 2)).toBe("12.35");
    expect(fmtQty(150.4)).toBe("150"); expect(fmtQty(12.34)).toBe("12.3"); expect(fmtQty(1.234)).toBe("1.23"); expect(fmtQty(0.1234)).toBe("0.123");
  });
});
