import { describe, expect, it } from "vitest";
import { bookHealth, buildBookView, comparator, DEFAULT_BOOK_CFG, SortMode, toLevels } from "./book";

const TICK = 0.5;
// mid = 100.25. bids descend from 100, asks ascend from 100.5
const BOOK = {
  bids: [[100, 2], [99.5, 10], [99, 1], [98.5, 4], [98, 0.5]],
  asks: [[100.5, 1], [101, 8], [101.5, 3], [102, 20], [102.5, 0.2]],
};
const cfg = (p: Partial<typeof DEFAULT_BOOK_CFG> = {}) => ({ ...DEFAULT_BOOK_CFG, top: 200 as const, ...p });
const prices = (l: { price: number }[]) => l.map((x) => x.price);

describe("order book view", () => {
  it("separates bids/asks and computes notional + distance from the original price/qty", () => {
    const v = buildBookView(BOOK, TICK, cfg())!;
    expect(v.mid).toBe(100.25);
    expect(v.bids.every((l) => l.side === "bid") && v.asks.every((l) => l.side === "ask")).toBe(true);
    const l = v.bids.find((x) => x.price === 99.5)!;
    expect(l.qty).toBe(10);
    expect(l.notional).toBeCloseTo(995);
    expect(l.distTicks).toBeCloseTo(-1.5); // (99.5-100.25)/0.5
    expect(l.distPct).toBeCloseTo((-0.75 / 100.25) * 100);
    expect(l.maxLevel).toEqual({ price: 99.5, qty: 10 });
  });

  const order: [SortMode, number[], number[]][] = [
    ["price_desc", [100, 99.5, 99, 98.5, 98], [102.5, 102, 101.5, 101, 100.5]],
    ["price_asc", [98, 98.5, 99, 99.5, 100], [100.5, 101, 101.5, 102, 102.5]],
    ["size_desc", [99.5, 98.5, 100, 99, 98], [102, 101, 101.5, 100.5, 102.5]],
    ["size_asc", [98, 99, 100, 98.5, 99.5], [102.5, 100.5, 101.5, 101, 102]],
    ["near", [100, 99.5, 99, 98.5, 98], [100.5, 101, 101.5, 102, 102.5]],
    ["far", [98, 98.5, 99, 99.5, 100], [102.5, 102, 101.5, 101, 100.5]],
    ["notional_desc", [99.5, 98.5, 100, 99, 98], [102, 101, 101.5, 100.5, 102.5]],
    ["notional_asc", [98, 99, 100, 98.5, 99.5], [102.5, 100.5, 101.5, 101, 102]],
  ];
  it.each(order)("sorts %s", (mode, bids, asks) => {
    const v = buildBookView(BOOK, TICK, cfg({ bidSort: mode, askSort: mode }))!;
    expect(prices(v.bids)).toEqual(bids);
    expect(prices(v.asks)).toEqual(asks);
  });

  it("sorts bid and ask independently", () => {
    const v = buildBookView(BOOK, TICK, cfg({ bidSort: "size_desc", askSort: "price_asc" }))!;
    expect(prices(v.bids)).toEqual([99.5, 98.5, 100, 99, 98]);
    expect(prices(v.asks)).toEqual([100.5, 101, 101.5, 102, 102.5]);
  });

  it("combined mode ranks the largest levels across both sides and keeps side + price", () => {
    const v = buildBookView(BOOK, TICK, cfg({ view: "combined", combinedSort: "size_desc", top: 10 }))!;
    expect(v.combined.slice(0, 3).map((l) => [l.side, l.price, l.qty])).toEqual([["ask", 102, 20], ["bid", 99.5, 10], ["ask", 101, 8]]);
    expect(buildBookView(BOOK, TICK, cfg({ view: "combined", combinedSort: "size_desc", top: 10 }))!.combined).toHaveLength(10);
    expect(buildBookView(BOOK, TICK, cfg({ view: "combined", combinedSort: "size_desc", top: 10, show: "bid" }))!.combined.every((l) => l.side === "bid")).toBe(true);
  });

  it("Top N keeps the N nearest levels for price sorts and the N largest for size sorts", () => {
    expect(prices(buildBookView(BOOK, TICK, cfg({ top: 10, bidSort: "price_asc" }))!.bids)).toHaveLength(5);
    const c = { ...cfg({ bidSort: "price_asc" }), top: 2 as unknown as 10 };
    expect(prices(buildBookView(BOOK, TICK, c)!.bids)).toEqual([99.5, 100]);
    expect(prices(buildBookView(BOOK, TICK, { ...c, bidSort: "size_desc" })!.bids)).toEqual([99.5, 98.5]);
  });

  it("filters by min qty, min notional, max distance and side", () => {
    expect(prices(buildBookView(BOOK, TICK, cfg({ minQty: 3 }))!.asks).sort()).toEqual([101, 101.5, 102]);
    expect(prices(buildBookView(BOOK, TICK, cfg({ minNotional: 900 }))!.bids)).toEqual([99.5]);
    expect(prices(buildBookView(BOOK, TICK, cfg({ maxDistPct: 0.5 }))!.asks).sort()).toEqual([100.5, 101, 101.5, 102, 102.5].filter((p) => Math.abs(p - 100.25) / 100.25 * 100 <= 0.5));
    const v = buildBookView(BOOK, TICK, cfg({ show: "ask" }))!;
    expect(v.bids).toHaveLength(0);
    expect(v.asks).toHaveLength(5);
  });

  it("flags exceptionally large levels relative to the median and keeps their original price", () => {
    const v = buildBookView(BOOK, TICK, cfg({ largeMult: 6 }))!;
    const large = [...v.bids, ...v.asks].filter((l) => l.large);
    expect(large.map((l) => l.price)).toEqual([102]); // 20 @ 102 = 2040 >= 6 x median 252; next largest is 995
    expect(large[0].maxLevel).toEqual({ price: 102, qty: 20 });
  });

  it("groups into tick buckets, summing qty but preserving the largest original level", () => {
    const lv = toLevels(BOOK.bids, "bid", 100.25, TICK, 2); // 1.0 buckets, bids round down
    const b = lv.find((l) => l.price === 99)!; // holds 99.5 (10) and 99 (1)
    expect(b.qty).toBe(11);
    expect(b.n).toBe(2);
    expect(b.maxLevel).toEqual({ price: 99.5, qty: 10 });
    expect(b.notional).toBeCloseTo(99.5 * 10 + 99 * 1);
    expect(toLevels(BOOK.asks, "ask", 100.25, TICK, 2).find((l) => l.price === 101)!.qty).toBe(9); // 100.5 and 101 round up to 101
  });

  it("is a stable total order: ties never depend on input order", () => {
    const tied = { bids: [[100, 5], [99.5, 5], [99, 5]], asks: [[100.5, 5], [101, 5]] };
    const rev = { bids: [...tied.bids].reverse(), asks: [...tied.asks].reverse() };
    const a = buildBookView(tied, TICK, cfg({ bidSort: "size_desc" }))!, b = buildBookView(rev, TICK, cfg({ bidSort: "size_desc" }))!;
    expect(prices(a.bids)).toEqual(prices(b.bids));
    expect(prices(a.bids)).toEqual([100, 99.5, 99]); // equal size -> nearest first
    expect(comparator("near")({ ...a.bids[0] }, { ...a.bids[0] })).toBe(0);
  });

  it("returns null for an empty or one-sided book", () => {
    expect(buildBookView({ bids: [], asks: [[1, 1]] }, TICK, cfg())).toBeNull();
  });
});

describe("bookHealth", () => {
  const base = { hasBook: true, upstreamUp: true, ageMs: 100, staleMs: 3000 };
  it("covers every state", () => {
    expect(bookHealth(base)).toBe("live");
    expect(bookHealth({ ...base, ageMs: 9000 })).toBe("stale");
    expect(bookHealth({ ...base, hasBook: false })).toBe("loading");
    expect(bookHealth({ ...base, hasBook: false, state: "waiting_snapshot" })).toBe("loading");
    expect(bookHealth({ ...base, state: "waiting_snapshot" })).toBe("resyncing");
    expect(bookHealth({ ...base, hasBook: false, state: "waiting_snapshot", error: "HTTP 429" })).toBe("error");
    expect(bookHealth({ ...base, upstreamUp: false, error: "x" })).toBe("reconnecting");
  });
});
