import { describe, expect, it } from "vitest";
import { DEFAULT_CLUSTER, detectClusters, mergeLiqs, type Liq } from "./liq";

const mk = (id: string, side: "LONG" | "SHORT", usd: number, ts: number): Liq => ({ id, ts, symbol: "BTCUSDT", side, price: 100, qty: usd / 100, usd, ev_ts: ts, recv: ts, src: "t" });

describe("liq edge cases", () => {
  it("mergeLiqs trims the de-dup set once it outgrows twice the history size", () => {
    const seen = new Set<string>();
    const out = mergeLiqs([], [mk("a", "LONG", 1, 1), mk("b", "LONG", 1, 2), mk("c", "LONG", 1, 3)], 1, seen);
    expect(out.map((x) => x.id)).toEqual(["c"]);
    expect([...seen]).toEqual(["c"]);
  });
  it("classifies a cluster as SHORT / MIXED by its USD split (LONG and SHORT need over 70%)", () => {
    const shorts = [mk("1", "SHORT", 2e5, 1000), mk("2", "SHORT", 2e5, 2000), mk("3", "LONG", 5e4, 3000)];
    expect(detectClusters(shorts, DEFAULT_CLUSTER)[0].kind).toBe("SHORT");
    const mixed = [mk("1", "SHORT", 2e5, 1000), mk("2", "LONG", 2e5, 2000), mk("3", "LONG", 5e4, 3000)];
    expect(detectClusters(mixed, DEFAULT_CLUSTER)[0].kind).toBe("MIXED");
  });
});
