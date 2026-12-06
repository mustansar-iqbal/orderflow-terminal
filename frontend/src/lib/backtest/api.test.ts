import { describe, expect, it } from "vitest";
import { comparable, filterTrades, NO_FILTER, tradesCsv, type RunResult, type Trade } from "./api";

const T = (o: Partial<Trade>): Trade => ({ id: 1, side: "long", entry_t: 1_700_000_000_000, exit_t: 1_700_000_300_000, entry_price: 100, exit_price: 101, stop: 99, take_profit: 102, qty: 1, notional: 100, gross_pnl: 1, fees: 0.1, slippage: 0.1, funding: 0, net_pnl: 0.8, r_multiple: 0.8, exit_reason: "take_profit", ambiguous: false, ambiguity: "", session: "ny_am", bars_held: 1, tag: "x", balance_before: 1000, balance_after: 1000.8, ...o });

describe("tradesCsv", () => {
  it("has a header, ISO UTC times and null cells empty", () => {
    const [h, row] = tradesCsv([T({ take_profit: null })]).split("\n");
    expect(h.startsWith("id,side,entry_t")).toBe(true);
    expect(row).toContain("2023-11-14T22:13:20.000Z");
    expect(row.split(",")[7]).toBe("");
  });
  it("neutralises formula injection and escapes quotes/commas", () => {
    expect(tradesCsv([T({ exit_reason: "=HYPERLINK(\"x\")" })])).toContain(`"'=HYPERLINK(""x"")"`);
    expect(tradesCsv([T({ session: "a,b" })])).toContain(`"a,b"`);
  });
  it("keeps negative numbers raw", () => expect(tradesCsv([T({ net_pnl: -2.5 })])).toContain(",-2.5,"));
});

describe("filterTrades", () => {
  const ts = [T({ id: 1 }), T({ id: 2, side: "short", net_pnl: -1, exit_reason: "stop_loss" }), T({ id: 3, session: "london" })];
  it("filters by side/result/exit/session", () => {
    expect(filterTrades(ts, NO_FILTER)).toHaveLength(3);
    expect(filterTrades(ts, { ...NO_FILTER, side: "short" }).map((t) => t.id)).toEqual([2]);
    expect(filterTrades(ts, { ...NO_FILTER, result: "win" }).map((t) => t.id)).toEqual([1, 3]);
    expect(filterTrades(ts, { ...NO_FILTER, exit: "stop_loss" }).map((t) => t.id)).toEqual([2]);
    expect(filterTrades(ts, { ...NO_FILTER, session: "london" }).map((t) => t.id)).toEqual([3]);
  });
});

describe("comparable", () => {
  const R = (hash: string, cfg = { a: 1 }) => ({ data: { hash }, symbol: "BTCUSDT", interval: "5m", config: cfg }) as unknown as RunResult;
  it("requires identical data and assumptions", () => {
    expect(comparable([R("h"), R("h")])).toBe(true);
    expect(comparable([R("h"), R("x")])).toBe(false);
    expect(comparable([R("h"), R("h", { a: 2 })])).toBe(false);
    expect(comparable([R("h")])).toBe(false);
  });
});
