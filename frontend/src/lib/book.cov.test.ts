import { describe, expect, it } from "vitest";
import { comparator, type BookLevel, type SortMode } from "./book";

const lv = (price: number, qty: number, notional: number, distTicks: number): BookLevel =>
  ({ side: "bid", price, qty, notional, distTicks, distPct: 0, large: false, n: 1, maxLevel: { price, qty } });
const order = (mode: SortMode, levels: BookLevel[]) => [...levels].sort(comparator(mode)).map((l) => l.price);

describe("comparator tie-breakers (stable order when primary keys are equal)", () => {
  const sameQty = [lv(103, 5, 1, 3), lv(101, 5, 1, 1), lv(99, 5, 1, -1)]; // qty/notional equal; 101 and 99 equidistant
  it("size and notional modes fall back to distance from market, then price", () => {
    for (const m of ["size_desc", "size_asc", "notional_desc", "notional_asc"] as const) expect(order(m, sameQty), m).toEqual([99, 101, 103]);
  });
  it("near / far break distance ties by price", () => {
    expect(order("near", sameQty)).toEqual([99, 101, 103]);
    expect(order("far", sameQty)).toEqual([103, 99, 101]);
  });
  it("price modes need no tie-break", () => {
    expect(order("price_asc", sameQty)).toEqual([99, 101, 103]);
    expect(order("price_desc", sameQty)).toEqual([103, 101, 99]);
  });
});
