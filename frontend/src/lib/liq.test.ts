import { describe, expect, it } from "vitest";
import { detectClusters, DEFAULT_CLUSTER, filterLiqs, Heatmap, Liq, liqFeedState, liqStats, mergeLiqs } from "./liq";

let n = 0;
const L = (side: "LONG" | "SHORT", price: number, usd: number, ts: number, symbol = "BTCUSDT"): Liq =>
  ({ id: `${n++}`, ts, symbol, side, price, qty: usd / price, usd, ev_ts: ts, recv: ts, src: "t" });
const F = { q: "", side: "ALL" as const, minUsd: 0, sort: "newest" as const };

describe("filter/sort", () => {
  const l = [L("LONG", 100, 50e3, 3), L("SHORT", 100, 20e3, 2, "ETHUSDT"), L("LONG", 100, 5e3, 1)];
  it("threshold, side, search", () => {
    expect(filterLiqs(l, { ...F, minUsd: 25e3 })).toHaveLength(1);
    expect(filterLiqs(l, { ...F, side: "SHORT" }).map((x) => x.symbol)).toEqual(["ETHUSDT"]);
    expect(filterLiqs(l, { ...F, q: "eth" })).toHaveLength(1);
  });
  it("sorts", () => {
    expect(filterLiqs(l, { ...F, sort: "largest" })[0].usd).toBe(50e3);
    expect(filterLiqs(l, { ...F, sort: "symbol" })[0].symbol).toBe("BTCUSDT");
  });
});

it("mergeLiqs dedupes by id and bounds history", () => {
  const seen = new Set<string>(), a = L("LONG", 1, 1, 1), b = L("LONG", 1, 1, 2), c = L("LONG", 1, 1, 3);
  let cur = mergeLiqs([], [a, b], 2, seen);
  expect(mergeLiqs(cur, [b], 2, seen)).toBe(cur);
  cur = mergeLiqs(cur, [c], 2, seen);
  expect(cur.map((x) => x.ts)).toEqual([3, 2]);
});

it("stats use only received events within time windows", () => {
  const now = 10_000_000;
  const s = liqStats([L("LONG", 1, 100, now - 30e3), L("SHORT", 1, 50, now - 200e3), L("LONG", 1, 10, now - 2000e3)], now);
  expect(s).toMatchObject({ total: 160, long: 110, short: 50, nLong: 2, nShort: 1 });
  expect(s.win).toEqual({ "1m": 100, "5m": 150, "15m": 150, "1h": 160 });
  expect(s.largest?.usd).toBe(100); expect(s.ratio).toBeCloseTo(2.2);
  expect(liqStats([], now).ratio).toBeNull();
});

describe("heatmap", () => {
  it("aggregates by time bucket and price tick, incrementally equal to rebuild", () => {
    const ev = [L("LONG", 100.4, 10, 61e3), L("SHORT", 100.9, 5, 62e3), L("LONG", 100.4, 7, 130e3), L("LONG", 105, 1, 61e3)];
    const h = Heatmap.build(ev.slice(0, 2), { tf: "1m", tick: 1 });
    ev.slice(2).forEach((x) => h.add(x));
    const full = Heatmap.build(ev, { tf: "1m", tick: 1 });
    expect([...h.cells.entries()]).toEqual([...full.cells.entries()]);
    expect(h.cells.get("60000|100")).toMatchObject({ long: 10, short: 5, n: 2 });
    expect(h.cells.size).toBe(3); expect(h.max).toBe(15);
  });
  it("larger timeframe merges buckets", () => {
    const h = Heatmap.build([L("LONG", 100, 1, 1e3), L("LONG", 100, 1, 200e3)], { tf: "5m", tick: 1 });
    expect(h.cells.size).toBe(1);
  });
});

describe("clusters", () => {
  const cfg = { ...DEFAULT_CLUSTER, minUsd: 100e3, minEvents: 3 };
  it("groups nearby events, classifies side, ignores small/distant ones", () => {
    const ev = [L("LONG", 100, 50e3, 1e3), L("LONG", 100.05, 40e3, 5e3), L("LONG", 99.95, 30e3, 9e3), L("SHORT", 120, 500e3, 9e3), L("LONG", 100, 90e3, 99e6)];
    const c = detectClusters(ev, cfg);
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ n: 3, usd: 120e3, kind: "LONG", first: 1e3, last: 9e3 });
    expect(c[0].lo).toBe(99.95); expect(c[0].hi).toBe(100.05); expect(c[0].center).toBeCloseTo(100, 1);
  });
  it("respects min events and min notional", () => {
    expect(detectClusters([L("LONG", 100, 500e3, 1), L("LONG", 100, 500e3, 2)], cfg)).toHaveLength(0);
    expect(detectClusters([L("LONG", 100, 1, 1), L("LONG", 100, 1, 2), L("LONG", 100, 1, 3)], cfg)).toHaveLength(0);
  });
  it("time window splits clusters", () => {
    const ev = [1, 2, 3].map((i) => L("SHORT", 100, 50e3, i * 1e3)).concat([4, 5, 6].map((i) => L("SHORT", 100, 50e3, 3600e3 + i * 1e3)));
    expect(detectClusters(ev, cfg)).toHaveLength(2);
  });
});

describe("feed state", () => {
  const b = { wsOpen: true, upstreamUp: true, processed: 5, rejected: 0, lastErrorMs: 0, lastEventMs: 1e6, now: 1e6 + 1000 };
  it("never conflates failure modes", () => {
    expect(liqFeedState({ ...b, wsOpen: false })).toBe("BACKEND_DOWN");
    expect(liqFeedState({ ...b, upstreamUp: false })).toBe("UPSTREAM_DOWN");
    expect(liqFeedState({ ...b, rejected: 2, lastErrorMs: b.now - 1000 })).toBe("PROCESSING_ERRORS");
    expect(liqFeedState({ ...b, processed: 0 })).toBe("NO_EVENTS_YET");
    expect(liqFeedState({ ...b, now: b.lastEventMs + 300e3 })).toBe("CONNECTED_IDLE");
    expect(liqFeedState(b)).toBe("LIVE");
  });
});
