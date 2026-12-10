import { describe, expect, it } from "vitest";
import type { Cell, FpCandle } from "./footprint";
import { Developing, nodes, rebin, type Prof } from "./profile";

const C = (t: number, lv: Record<number, Cell>): FpCandle => ({ t, levels: new Map(Object.entries(lv).map(([k, v]) => [+k, v])), ohlc: null, trades: 1 });

describe("profile edge cases", () => {
  it("rebin by 1 (or less) returns the profile untouched", () => {
    const p: Prof = new Map([[1, [1, 2]]]);
    expect(rebin(p, 1)).toBe(p); expect(rebin(p, 0)).toBe(p);
  });
  it("nodes skips untraded rows inside the price range", () => {
    const p: Prof = new Map([[0, [5, 5]], [1, [0, 0]], [2, [0, 0]], [3, [1, 1]]]);
    expect(() => nodes(p)).not.toThrow();
    expect(nodes(p).hvn).not.toContain(1);
  });
  it("Developing returns no points for a session without any trade levels", () => {
    expect(new Developing().of({ start: 0, end: 1, candles: [C(0, {})] }, 0.7, "s")).toEqual([]);
  });
});
