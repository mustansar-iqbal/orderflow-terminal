/** Regression tests for Phase 1 fixes 1 (detectFlow `causal`) and 4 (marketContext `pointInTime`).
 *  Rule under test: both are additive and OFF by default — live behaviour must stay byte-identical to the pre-Phase-1 baseline. */
import { describe, expect, it } from "vitest";
import { DEFAULT_CTX, marketContext, type CtxInput } from "../../context";
import { DEFAULT_FLOW, detectFlow, type Signal } from "../../orderflow";
import { genKlines, hash53, MIN } from "./audit";
import type { Kline } from "../../../store";

const key = (s: Pick<Signal, "kind" | "i">) => `${s.kind}:${s.i}`;
const futureTail = (k: Kline[], n: number, vol: number): Kline[] =>
  Array.from({ length: n }, (_, j) => { const p = k[k.length - 1][4]; return [k[k.length - 1][0] + (j + 1) * MIN, p, p, p, p, vol, vol / 2] as Kline; });
const ONLY_DIV = { ...DEFAULT_FLOW, absorb: false };

describe("fix 1 — detectFlow: live (default) behaviour is unchanged", () => {
  // hash53 of detectFlow output for 40 seeded series x 2 configs (5959 signals), generated from the BASELINE commit 42e8cef before the change.
  const GOLDEN = "050b3203827b89";
  it("default and `causal:false` output is byte-identical to the baseline commit", () => {
    for (const extra of [{}, { causal: false }]) {
      let acc = "", n = 0;
      for (let seed = 1; seed <= 40; seed++) for (const cfg of [DEFAULT_FLOW, { ...DEFAULT_FLOW, deltaZ: 1, maxMoveAtr: 1, minCvdPct: 1 }]) {
        const a = detectFlow(genKlines(400, seed), { ...cfg, ...extra }); n += a.length; acc += JSON.stringify(a);
      }
      expect(n).toBe(5959); expect(hash53(acc)).toBe(GOLDEN);
    }
  });
  it("default mode still shows the documented leak (Phase 0 pin) — nothing was silently 'fixed' for live users", () => {
    const k = genKlines(500, 1), base = detectFlow(k, ONLY_DIV), E = new Set(detectFlow([...k, ...futureTail(k, 10, 5e6)], ONLY_DIV).map(key));
    expect(base.length).toBeGreaterThan(0); expect(base.filter((s) => !E.has(key(s)))).toHaveLength(base.length);
  });
});

describe("fix 1 — detectFlow({causal:true}) is point-in-time safe", () => {
  const C = { ...ONLY_DIV, causal: true };
  it("appending FUTURE bars (any volume) never changes earlier signals", () => {
    for (const seed of [1, 2, 3, 4]) for (const vol of [5e6, 1e-3]) {
      const k = genKlines(500, seed), base = detectFlow(k, C), E = new Set(detectFlow([...k, ...futureTail(k, 10, vol)], C).map(key));
      expect(base.length, `seed ${seed}`).toBeGreaterThan(0);
      expect(base.filter((s) => !E.has(key(s))), `seed ${seed} vol ${vol}`).toEqual([]);
    }
  });
  it("a signal at detectedAt=d equals what the ORIGINAL algorithm produced when only candles <= d existed (same decision a live user would have seen)", () => {
    for (const seed of [1, 2, 3]) {
      const k = genKlines(500, seed), full = detectFlow(k, { ...DEFAULT_FLOW, causal: true });
      expect(full.length).toBeGreaterThan(0);
      for (const s of full) {
        const live = detectFlow(k.slice(0, s.detectedAt + 2), DEFAULT_FLOW); // +1 closed candle d, +1 forming candle (ignored by the algorithm)
        expect(live.map(key), `${key(s)} @${s.detectedAt}`).toContain(key(s));
      }
    }
  });
  it("candles after a signal never alter it, except `status` and the prose `detail` (which embeds the hindsight outcome) — strategies must read neither", () => {
    const k = genKlines(500, 2), full = detectFlow(k, { ...DEFAULT_FLOW, causal: true });
    const core = (s: Signal) => ({ kind: s.kind, i: s.i, t: s.t, price: s.price, detectedAt: s.detectedAt });
    for (const s of full.slice(0, 15)) {
      const early = detectFlow(k.slice(0, s.detectedAt + 2), { ...DEFAULT_FLOW, causal: true }).find((x) => key(x) === key(s))!;
      expect(core(early)).toEqual(core(s));
    }
    expect(full.some((s) => /followed through|did not follow/i.test(s.detail) || s.status !== "potential")).toBe(true); // hindsight is present in the full run
  });
});

describe("fix 4 — marketContext({pointInTime:true})", () => {
  const NOW = 1_700_000_000_000;
  const series = (n = 120): Kline[] => Array.from({ length: n }, (_, i) => { const c = 100 + i * 0.5 + Math.sin(i / 2) * 1.5; return [NOW - (n - i) * 60000, c - 0.2, c + 1, c - 1, c, 100, 70] as Kline; });
  const k = series(), last = k.length - 2; // last CLOSED candle (final element is the forming candle)
  const sig = (kind: Signal["kind"], detectedAt: number, status: Signal["status"]): Signal => ({ kind, i: detectedAt, t: 0, price: 1, status, detail: "", detectedAt });
  const input = (signals: Signal[], extra: Partial<CtxInput> = {}): CtxInput => ({ klines: k, imbalance: null, bookFresh: false, zones: null, trades: [], liqs: [], signals, now: NOW, ...extra });
  const sigFactor = (i: CtxInput, pit: boolean) => marketContext(i, { ...DEFAULT_CTX, pointInTime: pit }).factors.find((x) => x.id === "signals")!;

  it("default: a `failed` signal is still excluded (unchanged live behaviour)", () => {
    expect(sigFactor(input([sig("bullDiv", last, "failed")]), false).reading).toBe("None in last 20 candles");
  });
  it("pointInTime: `failed` status is hindsight and is NOT consulted — the signal counts as observed at its detection", () => {
    const r = sigFactor(input([sig("bullDiv", last, "failed")]), true);
    expect(r.bias).toBe(1); expect(r.reading).toContain("bullDiv");
  });
  it("pointInTime: signals detected after the last closed candle are dropped", () => {
    expect(sigFactor(input([sig("bullDiv", last + 3, "potential")]), true).reading).toBe("None in last 20 candles");
  });
  it("pointInTime: trades / liquidations stamped after `now` are ignored", () => {
    const t = { id: 1, ts: NOW + 5000, price: 100, qty: 9, side: "buy" as const, usd: 5e6 };
    const withT = marketContext(input([], { trades: [t] }), { ...DEFAULT_CTX, pointInTime: true }).factors.find((x) => x.id === "trades")!;
    expect(withT.reading).not.toBe("Net aggressive buying");
  });
  it("pointInTime with clean inputs equals default output (no side effects on valid live data)", () => {
    const i = input([sig("sellAbsorb", last, "potential")]);
    expect(marketContext(i, { ...DEFAULT_CTX, pointInTime: true })).toEqual(marketContext(i, DEFAULT_CTX));
  });
});
