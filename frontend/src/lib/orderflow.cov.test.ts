import { describe, expect, it } from "vitest";
import type { Kline } from "../store";
import { DEFAULT_FLOW, detectFlow } from "./orderflow";

describe("detectFlow degenerate inputs", () => {
  it("a zero lookback gives an empty baseline window and therefore no signals", () => {
    const k: Kline[] = Array.from({ length: 40 }, (_, i) => [i * 6e4, 100, 101 + (i % 3), 99, 100 + (i % 2), 10, 3 + (i % 5)]);
    expect(detectFlow(k, { ...DEFAULT_FLOW, lookback: 0 })).toEqual([]);
  });
  it("candles with no range (ATR 0) produce no absorption signals even when delta varies", () => {
    const k: Kline[] = Array.from({ length: 80 }, (_, i) => [i * 6e4, 100, 100, 100, 100, 10, i % 7 === 0 ? 10 : i % 3]);
    expect(detectFlow(k, { ...DEFAULT_FLOW, diverge: false })).toEqual([]);
  });
});
