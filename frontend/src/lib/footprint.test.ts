import { describe, expect, it } from "vitest";
import { applyTrade, coverageOf, detailFor, flatImbalances, FpCandle, fmtQty, imbalanceFor, imbalances, klineDelta, pocLevel, RawTrade, totals } from "./footprint";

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

const lcg = (seed: number) => () => ((seed = (seed * 1664525 + 1013904223) % 2 ** 32) / 2 ** 32);

describe("footprint reconciliation against source aggTrades", () => {
  const rnd = lcg(42), TICK = 0.5, MS = 60_000, trades: RawTrade[] = [];
  for (let i = 0; i < 5000; i++) {
    const price = 100 + Math.floor(rnd() * 40) * TICK, qty = Math.round(rnd() * 1000) / 1000 + 0.001;
    trades.push([i, i * 137, price, qty, rnd() < 0.5 ? 1 : 0, Math.floor(price / TICK)]);
  }
  for (const group of [1, 4]) it(`per-level bid/ask, delta, volume and POC match a naive sum (group ${group})`, () => {
    const cs = new Map<number, FpCandle>();
    for (const t of trades) applyTrade(cs, t, MS, group);
    for (const [start, c] of cs) {
      const mine = trades.filter((t) => t[1] - (t[1] % MS) === start);
      const naive = new Map<number, [number, number]>();
      for (const [, , , q, m, base] of mine) { const l = Math.floor(base / group), v = naive.get(l) ?? [0, 0]; v[m ? 0 : 1] += q; naive.set(l, v); }
      expect(c.levels.size).toBe(naive.size);
      for (const [l, [b, a]] of naive) { expect(c.levels.get(l)![0]).toBeCloseTo(b, 9); expect(c.levels.get(l)![1]).toBeCloseTo(a, 9); }
      const sold = mine.filter((t) => t[4] === 1).reduce((x, t) => x + t[3], 0), bought = mine.filter((t) => t[4] === 0).reduce((x, t) => x + t[3], 0), tt = totals(c);
      expect(tt.bid).toBeCloseTo(sold, 6); expect(tt.ask).toBeCloseTo(bought, 6);
      expect(tt.delta).toBeCloseTo(bought - sold, 6); expect(tt.volume).toBeCloseTo(bought + sold, 6);
      let best = -1, bl = -1; for (const [l, [b, a]] of naive) if (b + a > best) { best = b + a; bl = l; }
      expect(c.levels.get(pocLevel(c)!)!.reduce((x, y) => x + y, 0)).toBeCloseTo(best, 9);
      expect(pocLevel(c)).toBe(bl);
      expect(c.trades).toBe(mine.length);
    }
  });
});

describe("imbalance modes", () => {
  const candle = (rows: [number, number, number][]): FpCandle => ({ t: 0, trades: 0, ohlc: null, levels: new Map(rows.map(([l, b, a]) => [l, [b, a] as [number, number]])) });
  it("same-row imbalance honours ratio, min volume and a zero opposite side", () => {
    const c = candle([[1, 1, 3], [2, 1, 2.9], [3, 0, 5], [4, 4, 1], [5, 0.2, 0.4]]);
    const im = flatImbalances(c, 3, 0, 3);
    expect([...im.buy].sort()).toEqual([1, 3]); expect([...im.sell]).toEqual([4]);
    expect([...flatImbalances(c, 3, 4, 3).buy]).toEqual([3]); // min volume filters level 1
  });
  it("stack needs min consecutive levels", () => {
    const c = candle([[1, 0, 5], [2, 0, 5], [3, 0, 5], [4, 5, 0], [6, 0, 5], [7, 0, 5]]);
    const im = flatImbalances(c, 3, 0, 3);
    expect([...im.stackedBuy].sort()).toEqual([1, 2, 3]); expect([...flatImbalances(c, 3, 0, 2).stackedBuy].sort()).toEqual([1, 2, 3, 6, 7]);
  });
  it("routes modes; stacked and diagonal share the diagonal definition; non-imbalance modes get none", () => {
    const c = candle([[10, 1, 0], [11, 1, 5], [12, 1, 6], [13, 1, 7], [14, 1, 1]]);
    expect(imbalanceFor(c, "diagonal", 3, 0, 3)).toEqual(imbalances(c, 3, 0, 3));
    expect(imbalanceFor(c, "stacked", 3, 0, 3)).toEqual(imbalances(c, 3, 0, 3));
    expect(imbalanceFor(c, "imbalance", 3, 0, 3)).toEqual(flatImbalances(c, 3, 0, 3));
    expect(imbalanceFor(c, "bidask", 3, 0, 3)).toBeNull(); expect(imbalanceFor(c, "profile", 3, 0, 3)).toBeNull();
  });
});

describe("formatting, level of detail and coverage", () => {
  it("formats quantities", () => {
    expect(fmtQty(1234)).toBe("1.2k"); expect(fmtQty(1234, "auto", false)).toBe("1234"); expect(fmtQty(2_500_000)).toBe("2.50M");
    expect(fmtQty(0.5)).toBe("0.500"); expect(fmtQty(12.34)).toBe("12.3"); expect(fmtQty(5, 0)).toBe("5"); expect(fmtQty(5, 2)).toBe("5.00"); expect(fmtQty(-3.456, 1)).toBe("-3.5");
  });
  it("level of detail degrades text -> blocks -> none as zoom shrinks", () => {
    expect(detailFor(120, 16, 10, true)).toBe("text"); expect(detailFor(60, 16, 10, true)).toBe("blocks"); expect(detailFor(60, 16, 10, false)).toBe("text");
    expect(detailFor(120, 8, 10, true)).toBe("blocks"); expect(detailFor(4, 20, 10, true)).toBe("none"); expect(detailFor(100, 1, 10, true)).toBe("none");
  });
  it("coverage: no trades is none, never filled; candle opened before coverage is partial", () => {
    expect(coverageOf(100, false, 50)).toBe("none"); expect(coverageOf(100, false, null)).toBe("none");
    expect(coverageOf(40, true, 50)).toBe("partial"); expect(coverageOf(50, true, 50)).toBe("full"); expect(coverageOf(100, true, null)).toBe("full");
  });
});
