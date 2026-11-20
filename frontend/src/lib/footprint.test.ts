import { describe, expect, it } from "vitest";
import { applyTrade, FpCandle, imbalances, klineDelta, pocLevel, RawTrade, totals } from "./footprint";

const tr = (id: number, ts: number, p: number, q: number, m: number, lvl: number): RawTrade => [id, ts, p, q, m, lvl];

describe("footprint", () => {
  it("maps buyer-is-maker to bid (aggressive sell) and taker-buy to ask", () => {
    const cs = new Map<number, FpCandle>();
    applyTrade(cs, tr(1, 60_000, 100, 2, 1, 1000), 60_000, 1);
    applyTrade(cs, tr(2, 60_500, 100, 3, 0, 1000), 60_000, 1);
    const c = cs.get(60_000)!;
    expect(c.levels.get(1000)).toEqual([2, 3]);
    expect(totals(c)).toMatchObject({ bid: 2, ask: 3, delta: 1, volume: 5 });
  });
  it("groups levels with floor and buckets by interval", () => {
    const cs = new Map<number, FpCandle>();
    applyTrade(cs, tr(1, 61_000, 1, 1, 0, 1004), 300_000, 5);
    applyTrade(cs, tr(2, 290_000, 1, 1, 0, 1000), 300_000, 5);
    expect([...cs.keys()]).toEqual([0]);
    expect(cs.get(0)!.levels.get(200)).toEqual([0, 2]);
  });
  it("detects diagonal + stacked imbalances and POC", () => {
    const c: FpCandle = { t: 0, trades: 0, ohlc: null, levels: new Map([
      [10, [1, 0]], [11, [1, 5]], [12, [1, 6]], [13, [1, 7]], [14, [1, 1]]]) };
    const im = imbalances(c, 3, 0, 3);
    expect([...im.buy].sort()).toEqual([11, 12, 13]);
    expect(im.stackedBuy.size).toBe(3);
    expect(pocLevel(c)).toBe(13);
  });
  it("kline delta", () => expect(klineDelta(10, 7)).toBe(4));
});
