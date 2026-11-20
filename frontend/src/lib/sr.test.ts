import { describe, expect, it } from "vitest";
import { displayZones, listZones, topSources, Zone } from "./sr";

const comp = (score: number | null, w: number, eff: number) => ({ available: score !== null, score, weight: w, eff_weight: eff, contrib: score === null ? 0 : eff * score });
const z = (id: string, kind: Zone["kind"], score: number, dist: number, over: Partial<Zone> = {}): Zone => ({
  id, lo: 1, hi: 2, center: 1.5, kind, label: "", bias: 0, score, coverage: 1, strength: "weak", dist_pct: dist, flagged_by: [], created_ms: 0, updated_ms: 0,
  invalidated_ms: null, status: "intact", prev_kind: null,
  components: { book: comp(80, 0.3, 0.5), trades: comp(null, 0.25, 0), liq: comp(10, 0.2, 0.3), history: comp(60, 0.15, 0.2), profile: comp(null, 0.1, 0) },
  evidence: { book: { bid_usd: 0, ask_usd: 0, total_usd: 0, rel_size: 1, persist_ms: 0, added_usd: 0, removed_usd: 0, stacks: 0, pulls: 0 }, trades: null, liq: null, history: null, profile: null }, ...over,
});

describe("S/R panel list", () => {
  const zs = [z("a", "S", 40, -1.0), z("b", "R", 80, 0.2), z("c", "S", 60, -0.1), z("d", "L", 70, 0.5)];
  it("sorts by confluence, distance, liquidity and reaction", () => {
    expect(listZones([...zs], "score", "all").map((x) => x.id)).toEqual(["b", "d", "c", "a"]);
    expect(listZones([...zs], "near", "all").map((x) => x.id)).toEqual(["c", "b", "d", "a"]);
    const liq = [z("x", "S", 10, 1, { evidence: { ...zs[0].evidence, book: { ...zs[0].evidence.book!, total_usd: 5e6 } } }), z("y", "S", 90, 1)];
    expect(listZones(liq, "liquidity", "all").map((v) => v.id)).toEqual(["x", "y"]);
    const hist = (n: number) => ({ ...zs[0].evidence, history: { touches: n, swing_highs: 0, swing_lows: 0, rejections: 0, retests: 0, consolidations: 0, last_touch_ms: null } });
    expect(listZones([z("p", "S", 50, 1, { evidence: hist(2) }), z("q", "S", 20, 1, { evidence: hist(7) })], "reaction", "all").map((v) => v.id)).toEqual(["q", "p"]);
  });
  it("filters support / resistance", () => {
    expect(listZones([...zs], "score", "support").map((x) => x.id)).toEqual(["c", "a"]);
    expect(listZones([...zs], "score", "resistance").map((x) => x.id)).toEqual(["b"]);
  });
  it("lists only available contributing sources, strongest first", () => {
    expect(topSources(zs[0])).toEqual(["book", "history", "liq"]);
  });
});

describe("displayZones", () => {
  const z = (id: string, kind: "S" | "R" | "L" | "M", dist: number, score: number) => ({ id, kind, dist_pct: dist, score }) as unknown as Zone;
  const zs = [z("s1", "S", -0.1, 50), z("s2", "S", -0.5, 90), z("s3", "S", -0.9, 80), z("s4", "S", -1.5, 99), z("r1", "R", 0.2, 40), z("r2", "R", 0.4, 70), z("l1", "L", 0.3, 20)];
  it("keeps the N nearest support and resistance", () => {
    expect(displayZones(zs, 2, 1, 0).map((x) => x.id).sort()).toEqual(["l1", "r1", "s1", "s2"]);
  });
  it("applies min score and zero limits", () => {
    expect(displayZones(zs, 3, 3, 60).map((x) => x.id).sort()).toEqual(["r2", "s2", "s3", "s4"]);
    expect(displayZones(zs, 0, 0, 0).map((x) => x.id)).toEqual(["l1"]);
  });
  it("always keeps the selected zone", () => { expect(displayZones(zs, 0, 0, 100, "s1").map((x) => x.id)).toContain("s1"); });
});
