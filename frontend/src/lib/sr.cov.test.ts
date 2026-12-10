import { describe, expect, it } from "vitest";
import { liquidityOf, listZones, reactionOf, zoneLines, type ZoneMsg, type Zone } from "./sr";
import { makeAnchor, restoreRange, viewRange } from "./viewport";

const comp = (score: number | null) => ({ available: score !== null, score, weight: 0.2, eff_weight: 0.5, contrib: score === null ? 0 : score / 2 });
const zone = (over: Partial<Zone> = {}, ev: Partial<Zone["evidence"]> = {}): Zone => ({
  id: "z", lo: 1, hi: 2, center: 1.5, kind: "S", label: "Support", bias: 0, score: 50, coverage: 0.8, strength: "strong", dist_pct: 0.5, flagged_by: [],
  created_ms: 0, updated_ms: 1000, invalidated_ms: null, status: "intact", prev_kind: null,
  components: { book: comp(80), trades: comp(null), liq: comp(null), history: comp(null), profile: comp(null) },
  evidence: { book: null, trades: null, liq: null, history: null, profile: null, ...ev }, ...over,
});

describe("sr ordering", () => {
  it("equal sort keys fall back to higher score, then nearer to price", () => {
    const zs = [zone({ id: "far", score: 50, dist_pct: 2 }), zone({ id: "near", score: 50, dist_pct: 1 }), zone({ id: "best", score: 70, dist_pct: 3 })];
    expect(listZones(zs, "reaction", "all").map((x) => x.id)).toEqual(["best", "near", "far"]);
  });
  it("liquidity / reaction measures are 0 without the matching evidence and add trades / retests when present", () => {
    expect(liquidityOf(zone())).toBe(0); expect(reactionOf(zone())).toBe(0);
    const trades = { buy_usd: 3, sell_usd: 4, net_delta_usd: 0, n: 1, repeated: false, reaction_bps: null, reaction_n: 0 };
    expect(liquidityOf(zone({}, { trades }))).toBe(7);
    expect(reactionOf(zone({}, { history: { touches: 2, swing_highs: 0, swing_lows: 0, rejections: 0, retests: 3, consolidations: 0, last_touch_ms: null } }))).toBe(5);
  });
});

describe("zoneLines", () => {
  const src = { book: { available: false, reason: "book offline" } } as unknown as ZoneMsg["sources"];
  it("explains excluded sources (with or without a reason) and a changed classification", () => {
    const L = zoneLines(zone({ prev_kind: "R", dist_pct: -0.25 }), src, 2);
    expect(L.join("\n")).toContain("was Potential Resistance"); expect(L.join("\n")).toContain("-0.25% from price");
    expect(L.join("\n")).toContain("Order book: 80 × 50% = 40.0");
    expect(L.join("\n")).toContain("Large trades: n/a — excluded (unavailable)"); // source map has no entry
    const withReason = zoneLines(zone({ components: { ...zone().components, book: comp(null) } }), src, 2).join("\n");
    expect(withReason).toContain("excluded (book offline)");
    expect(zoneLines(zone(), undefined, 2).join("\n")).toContain("excluded (unavailable)");
  });
  it("renders every evidence block, with the optional parts present or absent", () => {
    const ev = (reaction: number | null, lastMs: number | null): Partial<Zone["evidence"]> => ({
      book: { bid_usd: 2e6, ask_usd: 5e3, total_usd: 0, rel_size: 2, persist_ms: 90e3, added_usd: 10, removed_usd: 20, stacks: 1, pulls: 2 },
      trades: { buy_usd: 1, sell_usd: 2, net_delta_usd: 3, n: 4, repeated: false, reaction_bps: reaction, reaction_n: 5 },
      liq: { long_usd: 1, short_usd: 2, total_usd: 3, n: 4, n_clusters: 1, price_lo: null, price_hi: null, first_ms: null, last_ms: lastMs, center: null },
      history: { touches: 1, swing_highs: 2, swing_lows: 3, rejections: 4, retests: 5, consolidations: 0, last_touch_ms: null },
      profile: { volume: 1, peak_window_volume: 1, share_of_total: 0.123, coverage_ms: 30e3 },
    });
    const a = zoneLines(zone({}, ev(null, null)), undefined, 2).join("\n"), b = zoneLines(zone({}, ev(12.34, 5000)), undefined, 2).join("\n");
    expect(a).toContain("reaction n/a yet"); expect(a).not.toContain(" · last ");
    expect(b).toContain("reaction 12.3bps/60s (n=5)"); expect(b).toContain("last 00:00:05Z");
    expect(b).toContain("$2.00M"); expect(b).toContain("$5.0K"); expect(b).toContain("2m"); expect(b).toContain("12.3% of window volume"); expect(b).toContain("coverage 30s");
  });
  it("invalidated zones show when (if known)", () => {
    expect(zoneLines(zone({ status: "invalidated", invalidated_ms: 2000 }), undefined, 2).join("\n")).toContain("invalidated 00:00:02Z (price crossed through)");
    expect(zoneLines(zone({ status: "invalidated" }), undefined, 2).join("\n")).toContain("invalidated  (price crossed through)");
  });
});

describe("viewport anchors", () => {
  it("no anchor without candles", () => { expect(makeAnchor({ from: 0, to: 10 }, 0, () => 0, 60, "BTC", true)).toBeNull(); });
  it("an away anchor beyond the newest candle is projected forward by whole steps", () => {
    const times = Array.from({ length: 100 }, (_, i) => i * 60);
    const a = makeAnchor({ from: 110, to: 130 }, 200, (i) => i * 60, 60, "BTC", true)!; // centre at candle 120, but only 100 candles are now loaded
    const r = restoreRange(a, "BTC", times, 60, 50, 5);
    expect(r).toEqual({ from: 99 + 21 - 10, to: 99 + 21 + 10 });
    expect(r).not.toEqual(viewRange(100, 50, 5));
  });
});
