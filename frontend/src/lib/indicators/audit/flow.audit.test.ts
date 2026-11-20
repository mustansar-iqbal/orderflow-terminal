/** PHASE 0 — causality audit of lib/orderflow.ts (detectFlow / pivots). Characterization tests: pin today's behaviour, change no app code. */
import { describe, expect, it } from "vitest";
import { DEFAULT_FLOW, detectFlow, pivots, type Signal } from "../../orderflow";
import { genKlines, MIN } from "./audit";
import type { Kline } from "../../../store";

const key = (s: Pick<Signal, "kind" | "i">) => `${s.kind}:${s.i}`;
const futureTail = (k: Kline[], n: number, vol: number): Kline[] =>
  Array.from({ length: n }, (_, j) => { const p = k[k.length - 1][4]; return [k[k.length - 1][0] + (j + 1) * MIN, p, p, p, p, vol, vol / 2] as Kline; });
const DIV = DEFAULT_FLOW, ABS = { ...DEFAULT_FLOW, diverge: false }, ONLY_DIV = { ...DEFAULT_FLOW, absorb: false };
const SEEDS = [1, 2, 3];

describe("detectFlow — divergence signals", () => {
  it("LEAK: appending only FUTURE bars (huge volume) erases earlier divergence signals — the min-CVD threshold uses mean volume of ALL loaded candles", () => {
    for (const seed of SEEDS) {
      const k = genKlines(500, seed), base = detectFlow(k, ONLY_DIV);
      expect(base.length, `seed ${seed}`).toBeGreaterThan(0);
      const E = new Set(detectFlow([...k, ...futureTail(k, 10, 5e6)], ONLY_DIV).map(key));
      expect(base.filter((s) => !E.has(key(s))).length, `seed ${seed}: signals that vanished`).toBe(base.length);
    }
  });

  it("…and with CONSTANT volume (mean volume cannot change) the same experiment changes nothing => the volume mean is the only cause", () => {
    for (const seed of SEEDS) {
      const k = genKlines(500, seed).map((x) => [x[0], x[1], x[2], x[3], x[4], 10, x[6] % 10] as Kline);
      const base = detectFlow(k, ONLY_DIV), E = new Set(detectFlow([...k, ...futureTail(k, 10, 10)], ONLY_DIV).map(key));
      expect(base.length, `seed ${seed}`).toBeGreaterThan(0);
      expect(base.filter((s) => !E.has(key(s))), `seed ${seed}`).toEqual([]);
    }
  });

  it("every divergence is stamped detectedAt = i + pivot (the pivot needs `pivot` later bars) — the stamp is honest; a strategy MUST act at detectedAt, never at i", () => {
    for (const s of detectFlow(genKlines(500, 2), ONLY_DIV)) expect(s.detectedAt - s.i).toBe(DIV.pivot);
  });

  it("pivots() needs `strength` bars on BOTH sides: indices within `strength` of the end are never returned", () => {
    const k = genKlines(300, 4), n = k.length, { highs, lows } = pivots(k, 3);
    expect(Math.max(...highs, ...lows)).toBeLessThan(n - 3);
    const cut = pivots(k.slice(0, 200), 3);
    for (const i of [...cut.highs, ...cut.lows]) expect([...highs, ...lows]).toContain(i); // prefix pivots are a subset of full-series pivots (no repaint)
  });
});

describe("detectFlow — absorption / exhaustion signals", () => {
  const strip = (a: Signal[]) => a.map((s) => `${key(s)}@${s.detectedAt}@${s.price}`);

  it("causal: appending future bars never adds/removes/changes absorption or exhaustion signals (only `status` may change)", () => {
    for (const seed of SEEDS) {
      const k = genKlines(500, seed), full = detectFlow(k, ABS), keep = (s: Signal) => s.i < k.length - 1 - 4;
      const ext = detectFlow([...k, ...futureTail(k, 10, 5e6), ...genKlines(30, 99, k[k.length - 1][0] + 20 * MIN, k[k.length - 1][4])], ABS);
      expect(strip(ext.filter(keep)), `seed ${seed}`).toEqual(strip(full.filter(keep)));
      expect(full.length).toBeGreaterThan(0);
    }
  });

  it("HINDSIGHT: `status` (confirmed/failed) is computed from candles AFTER the signal — it must never be used as an entry condition", () => {
    let flips = 0;
    for (const seed of SEEDS) {
      const k = genKlines(500, seed), full = detectFlow(k, ABS);
      for (const s of full.filter((x) => x.status !== "potential" && x.kind.endsWith("Absorb"))) {
        const early = detectFlow(k.slice(0, s.i + 2), ABS).find((x) => key(x) === key(s)); // signal bar closed, no confirm candles yet
        expect(early, `${key(s)} must exist at its own bar`).toBeDefined();
        expect(early!.status).toBe("potential");
        flips++;
      }
    }
    expect(flips).toBeGreaterThan(0);
  });

  it("the forming (last) candle never affects any signal", () => {
    const k = genKlines(400, 5), a = detectFlow(k, DIV), m = k.slice() as Kline[];
    m[m.length - 1] = [m[m.length - 1][0], 1, 1e9, 1e-9, 1e9, 1e12, 5e11];
    expect(detectFlow(m, DIV)).toEqual(a);
  });
});

describe("detectFlow — warm-up / insufficient data", () => {
  it("returns [] below max(20, lookback/2) closed candles and never throws on tiny input", () => {
    const need = Math.max(20, DEFAULT_FLOW.lookback / 2);
    for (const n of [0, 1, 2, need - 1, need]) expect(() => detectFlow(genKlines(n, 1), DEFAULT_FLOW)).not.toThrow();
    expect(detectFlow(genKlines(need, 1), DEFAULT_FLOW)).toEqual([]); // `all` includes the forming candle, so need-1 closed < need
  });
  it("absorption cannot fire before the statistical lookback (index >= lookback) is available", () => {
    for (const s of detectFlow(genKlines(500, 1), ABS).filter((x) => x.kind.endsWith("Absorb"))) expect(s.i).toBeGreaterThanOrEqual(DEFAULT_FLOW.lookback);
  });
});
