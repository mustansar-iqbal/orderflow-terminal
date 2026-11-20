import { describe, expect, it } from "vitest";
import type { Cell, FpCandle } from "./footprint";
import { DAY_MS, Developing, mergeProfile, nodes, profStats, rebin, sessionsOf, sessionStart } from "./profile";

const C = (t: number, lv: Record<number, Cell>): FpCandle => ({ t, levels: new Map(Object.entries(lv).map(([k, v]) => [+k, v])), ohlc: null, trades: 1 });
const sum = (p: Map<number, Cell>) => [...p.values()].reduce((s, [b, a]) => s + b + a, 0);

describe("mergeProfile / rebin", () => {
  it("adds levels across candles and conserves volume", () => {
    const p = mergeProfile([C(0, { 1: [1, 2], 2: [3, 0] }), C(1, { 2: [1, 1], 3: [0, 4] })]);
    expect(p.get(2)).toEqual([4, 1]); expect(sum(p)).toBe(12);
  });
  it("does not mutate source candles", () => {
    const c = C(0, { 1: [1, 1] }); mergeProfile([c], mergeProfile([c])); expect(c.levels.get(1)).toEqual([1, 1]);
  });
  it("rebin keeps total volume and buy/sell split", () => {
    const p = mergeProfile([C(0, { 0: [1, 2], 1: [3, 4], 2: [5, 6], 3: [7, 8] })]), r = rebin(p, 2);
    expect(r.size).toBe(2); expect(sum(r)).toBe(sum(p)); expect(r.get(0)).toEqual([4, 6]);
  });
  it("rebin floors negative levels consistently", () => { expect([...rebin(mergeProfile([C(0, { "-1": [1, 0], 0: [1, 0] })]), 2).keys()].sort()).toEqual([-1, 0]); });
});

describe("profStats", () => {
  it("empty / zero-volume profile -> null", () => { expect(profStats(new Map())).toBeNull(); expect(profStats(new Map([[1, [0, 0]]]))).toBeNull(); });
  it("POC is the highest-volume level; buy/sell totals reconcile", () => {
    const s = profStats(mergeProfile([C(0, { 10: [1, 1], 11: [5, 5], 12: [2, 0] })]))!;
    expect(s.poc).toBe(11); expect(s.buy).toBe(6); expect(s.sell).toBe(8); expect(s.total).toBe(14); expect(s.lo).toBe(10); expect(s.hi).toBe(12);
  });
  it("value area follows the two-row CME rule, hand computed", () => {
    // volumes by level 0..6: 1 2 5 10 6 3 1 (total 28); 70% = 19.6. POC=3 (10). up pair (6+3=9) > down pair (5+2=7) -> add 4,5 => 19 <19.6; then up (1)+none=1 vs down (5+2)=7 -> add 2,1 => 26
    const p = mergeProfile([C(0, Object.fromEntries([1, 2, 5, 10, 6, 3, 1].map((v, i) => [i, [v, 0] as Cell])))]);
    const s = profStats(p, 0.7)!; expect(s.poc).toBe(3); expect(s.vah).toBe(5); expect(s.val).toBe(1); expect(s.inVa).toBe(26);
  });
  it("value area always contains the POC and holds >= pct of volume", () => {
    const p = mergeProfile([C(0, Object.fromEntries(Array.from({ length: 40 }, (_, i) => [i, [(i * 7) % 11 + 1, (i * 3) % 5] as Cell])))]);
    for (const pct of [0.5, 0.7, 0.9, 1]) { const s = profStats(p, pct)!; expect(s.val).toBeLessThanOrEqual(s.poc); expect(s.vah).toBeGreaterThanOrEqual(s.poc); expect(s.inVa).toBeGreaterThanOrEqual(pct * s.total - 1e-9); }
  });
  it("100% value area spans the whole profile", () => { const s = profStats(mergeProfile([C(0, { 1: [1, 0], 5: [1, 0] })]), 1)!; expect([s.val, s.vah]).toEqual([1, 5]); });
  it("ties for POC resolve toward the middle, independent of insertion order", () => {
    const a = profStats(new Map<number, Cell>([[0, [5, 0]], [1, [1, 0]], [2, [5, 0]], [3, [5, 0]], [4, [1, 0]]]))!;
    const b = profStats(new Map<number, Cell>([[4, [1, 0]], [3, [5, 0]], [2, [5, 0]], [1, [1, 0]], [0, [5, 0]]]))!;
    expect(a.poc).toBe(b.poc); expect(a.poc).toBe(2);
  });
});

describe("nodes", () => {
  const prof = mergeProfile([C(0, Object.fromEntries([1, 2, 9, 2, 1, 1, 2, 8, 3, 1].map((v, i) => [i, [v, 0] as Cell])))]);
  it("finds the two peaks as HVN", () => { expect(nodes(prof, 1.5, 0.5).hvn).toEqual([2, 7]); });
  it("a thin row between peaks is an LVN; edges never are", () => { const n = nodes(prof, 1.5, 0.5); expect(n.lvn).toContain(4); expect(n.lvn).not.toContain(0); expect(n.lvn).not.toContain(9); });
  it("empty profile -> none", () => { expect(nodes(new Map())).toEqual({ hvn: [], lvn: [] }); });
});

describe("sessions + developing", () => {
  it("groups by UTC day and honours the open offset", () => {
    const h = 3_600_000, cs = [C(0, { 1: [1, 1] }), C(23 * h, { 1: [1, 1] }), C(DAY_MS, { 1: [1, 1] })];
    expect(sessionsOf(cs).map((s) => s.candles.length)).toEqual([2, 1]);
    expect(sessionsOf(cs, 22 * h).map((s) => s.candles.length)).toEqual([1, 2]);
    expect(sessionStart(DAY_MS + 5)).toBe(DAY_MS);
  });
  it("developing stats after each candle equal a from-scratch computation; last point tracks in-place changes", () => {
    const cs = [C(0, { 1: [2, 1], 2: [1, 1] }), C(60_000, { 2: [3, 3], 3: [1, 0] }), C(120_000, { 2: [1, 0], 4: [5, 5] })];
    const d = new Developing(), sess = sessionsOf(cs)[0];
    const out = d.of(sess, 0.7, "a");
    cs.forEach((_, i) => { const s = profStats(mergeProfile(cs.slice(0, i + 1)), 0.7)!; expect(out[i]).toEqual({ t: cs[i].t, poc: s.poc, vah: s.vah, val: s.val }); });
    cs[2].levels.set(9, [100, 100]); // forming candle keeps trading
    expect(d.of(sess, 0.7, "a")[2].poc).toBe(9);
    cs.push(C(180_000, { 3: [1, 1] })); // new candle appended: earlier points unchanged
    const out2 = d.of(sessionsOf(cs)[0], 0.7, "a"); expect(out2).toHaveLength(4); expect(out2[2].poc).toBe(9);
  });
  it("salt change drops the cache (snapshot replaced)", () => {
    const cs = [C(0, { 1: [1, 0] }), C(60_000, { 1: [1, 0] })], d = new Developing(); d.of(sessionsOf(cs)[0], 0.7, "a");
    const cs2 = [C(0, { 7: [1, 0] }), C(60_000, { 7: [1, 0] })];
    expect(d.of(sessionsOf(cs2)[0], 0.7, "b")[0].poc).toBe(7);
  });
});

import { sourceProfile } from "./profileSource";
describe("sourceProfile memo", () => {
  it("reuses the merge while trades are unchanged and recomputes when a candle gains a trade", () => {
    const c = { t: 0, trades: 1, ohlc: null, levels: new Map([[10, [1, 2] as [number, number]]]) };
    const k = [[0, 1, 1, 1, 1, 3, 2]] as never, fp = new Map([[0, c]]), o = { offsetMs: 0, compositeDays: 1, fixedFrom: 0, fixedTo: 0 }, vis = { i0: 0, i1: 0 };
    const a = sourceProfile("visible", k, fp, vis, o)!, b = sourceProfile("visible", k, fp, vis, o)!;
    expect(b).toBe(a);
    c.levels.set(10, [2, 2]); c.trades++;
    expect(sourceProfile("visible", k, fp, vis, o)).not.toBe(a);
  });
});
