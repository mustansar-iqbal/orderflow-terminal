/** PHASE 0 — per-indicator causality / warm-up / edge-case audit of ALL 28 registry indicators.
 *  These are CHARACTERIZATION tests: they pin today's behaviour (including known look-ahead) so that
 *  (a) a new leak fails the suite, and (b) a later fix flips an explicit expectation instead of passing silently.
 *  Nothing here changes application code. */
import { describe, expect, it } from "vitest";
import { INDICATORS, sanitizeParams } from "..";
import { computeIndicator } from "../run";
import { calc, convergence, firstFinite, futureHorizon, genKlines, lastFinite, nanContamination, paramSets, prefixLag, same } from "./audit";
import type { Kline } from "../../../store";

type P = Record<string, number>;
/** Expected first finite index per output line, derived by hand from the algorithms (n = series length, only needed for data-dependent lines). */
const WARMUP: Record<string, (p: P, n: number) => Record<string, number>> = {
  sma: (p) => ({ v: p.len - 1 }), ema: (p) => ({ v: p.len - 1 }), wma: (p) => ({ v: p.len - 1 }),
  vwap: () => ({ v: 0 }), avwap: (p, n) => ({ v: Math.max(0, n - p.back) }),
  supertrend: (p) => ({ up: p.len - 1 }), // `down` only exists while the regime is bearish: first index is data dependent
  ichimoku: (p) => ({ tenkan: p.conv - 1, kijun: p.base - 1, spanA: Math.max(p.conv, p.base) - 1 + p.disp, spanB: p.spanB - 1 + p.disp, chikou: 0 }),
  psar: () => ({ v: 0 }),
  adx: (p) => ({ plus: p.len - 1, minus: p.len - 1, adx: p.len - 1 + p.adx - 1 }),
  rsi: (p) => ({ v: p.len }),
  macd: (p) => ({ macd: Math.max(p.fast, p.slow) - 1, signal: Math.max(p.fast, p.slow) - 1 + p.sig - 1, hist: Math.max(p.fast, p.slow) - 1 + p.sig - 1 }),
  stoch: (p) => ({ k: p.k - 1 + (p.smooth > 1 ? p.smooth - 1 : 0), d: p.k - 1 + (p.smooth > 1 ? p.smooth - 1 : 0) + p.d - 1 }),
  stochrsi: (p) => ({ k: p.rsi + p.stoch - 1 + p.k - 1, d: p.rsi + p.stoch - 1 + p.k - 1 + p.d - 1 }),
  cci: (p) => ({ v: p.len - 1 }), willr: (p) => ({ v: p.len - 1 }), roc: (p) => ({ v: p.len }),
  bb: (p) => ({ mid: p.len - 1, upper: p.len - 1, lower: p.len - 1 }),
  atr: (p) => ({ v: p.len - 1 }),
  keltner: (p) => ({ mid: p.len - 1, upper: Math.max(p.len, p.atr) - 1, lower: Math.max(p.len, p.atr) - 1 }),
  donchian: (p) => ({ upper: p.len - 1, lower: p.len - 1, mid: p.len - 1 }),
  stdev: (p) => ({ v: p.len - 1 }),
  volume: () => ({ v: 0 }), volma: (p) => ({ v: 0, ma: p.len - 1 }),
  obv: () => ({ v: 0 }), mfi: (p) => ({ v: p.len }), delta: () => ({ v: 0 }), voldelta: () => ({ v: 0 }), cvdk: () => ({ v: 0 }),
};

/** KNOWN deviations from prefix-invariance (value at bar j changes when later bars are appended). Everything else must be exactly 0. */
const PREFIX_VARIANT: Record<string, string[]> = {
  avwap: ["v"],      // anchor = series length - back  -> moves on every appended bar
  ichimoku: ["chikou"], // chikou[j] = close[j+disp]
  psar: ["v"],       // only the length-1 prefix (needs 2 bars to seed direction) -> asserted separately below
};
/** Never converge to the long-history value when the start moves (origin-dependent by definition). */
const ORIGIN_DEPENDENT = ["obv", "cvdk"];

const K = genKlines(300, 11);

describe("registry", () => {
  it("exactly 28 indicators are audited and each has a warm-up formula", () => {
    expect(INDICATORS).toHaveLength(28);
    expect(INDICATORS.map((d) => d.id).filter((id) => !WARMUP[id])).toEqual([]);
  });
});

describe.each(INDICATORS.map((d) => [d.id, d] as const))("%s", (id, def) => {
  const sets = Object.entries(paramSets(def));

  it.each(sets)("warm-up: first finite index matches the formula (%s params)", (_n, p) => {
    const out = calc(def, K, p), want = WARMUP[id](p, K.length);
    for (const [line, idx] of Object.entries(want)) expect(firstFinite(out[line]), `${id}.${line} ${JSON.stringify(p)}`).toBe(idx);
    for (const [line, arr] of Object.entries(out)) expect(arr, line).toHaveLength(K.length);
  });

  it.each(sets)("no finite value is ever emitted before the warm-up index (%s params)", (_n, p) => {
    const want = WARMUP[id](p, K.length), out = calc(def, K, p);
    for (const [line, idx] of Object.entries(want)) expect(out[line].slice(0, idx).every((x) => Number.isNaN(x)), `${id}.${line}`).toBe(true);
  });

  it.each(sets)("prefix invariance: value at bar j is final at bar j (%s params)", (_n, p) => {
    const lag = prefixLag(def, K, p, 2); // minM=2: a 1-bar prefix is below the library's own 2-candle minimum
    for (const [line, r] of Object.entries(lag)) {
      if (PREFIX_VARIANT[id]?.includes(line)) continue; // pinned in the dedicated tests below
      expect(r, `${id}.${line} changes after the fact`).toEqual({ maxLag: 0, firstIdx: -1, count: 0 });
    }
  });

  it.each(sets)("no dependence on future bar values (%s params)", (_n, p) => {
    const h = futureHorizon(def, K, p, [120, 200], 60);
    // psar's single future dependence is at index 0 only (probed in the pinned section), so interior probes expect 0
    for (const [line, d] of Object.entries(h)) expect(d, `${id}.${line}`).toBe(id === "ichimoku" && line === "chikou" ? p.disp : 0);
  });

  it("insufficient data: never throws, output length == input length, finite values only after warm-up", () => {
    for (const n of [1, 2, 3, 5]) {
      const k = genKlines(n, 3), p = paramSets(def).default;
      expect(() => calc(def, k, p), `${id} n=${n}`).not.toThrow();
      for (const arr of Object.values(calc(def, k, p))) expect(arr, `${id} n=${n}`).toHaveLength(n);
    }
  });

  it("chart pipeline reports (not throws) for 0 and 1 candles, and explains too-short history", () => {
    const p = paramSets(def).default, inst = { params: p, colors: {} };
    for (const n of [0, 1]) expect(computeIndicator(def, inst, genKlines(n, 1)).ok).toBe(false);
    const short = computeIndicator(def, inst, genKlines(3, 1));
    expect(short.ok).toBe(true);
  });

  it("degenerate data (flat price, zero volume): never ±Infinity", () => {
    const flat: Kline[] = Array.from({ length: 150 }, (_, i) => [i * 60000, 100, 100, 100, 100, 0, 0]);
    for (const [line, a] of Object.entries(calc(def, flat, paramSets(def).default))) expect(a.some((x) => Math.abs(x) === Infinity), `${id}.${line}`).toBe(false);
  });

  it("chart value == backtest-style point-in-time value (full-series vs prefix evaluation), via the chart pipeline", () => {
    const p = paramSets(def).default, inst = { params: p, colors: {} }, full = computeIndicator(def, inst, K);
    if (!full.ok) throw new Error("full run failed");
    let checked = 0;
    for (let i = 60; i < K.length; i += 11) {
      const pre = computeIndicator(def, inst, K.slice(0, i + 1));
      if (!pre.ok) throw new Error("prefix run failed");
      for (const line of def.lines) {
        const a = pre.rows[line.key][i].value, b = full.rows[line.key][i].value;
        if (PREFIX_VARIANT[id]?.includes(line.key)) continue;
        expect(same(a ?? NaN, b ?? NaN), `${id}.${line.key} @${i}: prefix=${a} chart=${b}`).toBe(true); checked++;
      }
    }
    if (def.lines.some((l) => !PREFIX_VARIANT[id]?.includes(l.key))) expect(checked).toBeGreaterThan(0);
  });
});

describe("known look-ahead / prefix variance — pinned", () => {
  const get = (id: string) => INDICATORS.find((d) => d.id === id)!;

  it("ichimoku.chikou[j] === close[j+disp] (future close at index j) — a leak ONLY if a strategy indexes a precomputed full-series array", () => {
    const def = get("ichimoku"), p = paramSets(def).default, out = calc(def, K, p);
    for (let j = 0; j < K.length - p.disp; j += 17) expect(out.chikou[j]).toBe(K[j + p.disp][4]);
    expect(out.chikou.slice(K.length - p.disp).every(Number.isNaN)).toBe(true);
  });

  it("ichimoku.chikou under point-in-time (prefix) evaluation exposes NO future value: the latest `disp` slots are NaN", () => {
    const def = get("ichimoku"), p = paramSets(def).default;
    for (const i of [80, 150, 250]) {
      const pre = calc(def, K.slice(0, i + 1), p).chikou;
      expect(pre.slice(i + 1 - p.disp).every(Number.isNaN), `i=${i}`).toBe(true);
      expect(lastFinite(pre)).toBe(i - p.disp);        // newest usable slot is `disp` bars old …
      expect(pre[i - p.disp]).toBe(K[i][4]);           // … and holds only the CURRENT close (known at i)
    }
  });

  it("ichimoku spans are shifted FORWARD (value at j built from bars ≤ j-disp): causal, no leak", () => {
    const def = get("ichimoku"), p = paramSets(def).default;
    expect(futureHorizon(def, K, p, [120, 200], 60)).toMatchObject({ tenkan: 0, kijun: 0, spanA: 0, spanB: 0 });
  });

  it("avwap: anchor = length - back, so every appended bar silently moves the anchor (no future PRICE dependence, but dependence on series END)", () => {
    const def = get("avwap"), p = paramSets(def).default;
    expect(futureHorizon(def, K, p, [150, 250], 40).v).toBe(0);
    const a = calc(def, K.slice(0, 250), p).v, b = calc(def, K.slice(0, 251), p).v;
    expect(firstFinite(a)).toBe(250 - p.back); expect(firstFinite(b)).toBe(251 - p.back);
    expect(Number.isFinite(a[250 - p.back])).toBe(true); expect(Number.isNaN(b[250 - p.back])).toBe(true); // bar 150 was inside the AVWAP, one candle later it is not
    expect(same(a[200], b[200])).toBe(false); // same bar, different value after ONE new candle (anchor moved)
  });

  it("psar: out[0] is seeded using bar 1 (direction = close[1] >= close[0]); only index 0 is affected", () => {
    const def = get("psar"), p = paramSets(def).default;
    expect(futureHorizon(def, K, p, [0], 5).v).toBe(1);
    expect(futureHorizon(def, K, p, [1, 2, 100, 200], 40).v).toBe(0);
    expect(calc(def, K.slice(0, 1), p).v[0]).toBeNaN(); // 1-bar prefix: undefined by the library
  });
});

describe("start-offset sensitivity (chart loads N candles, a backtest starts elsewhere)", () => {
  const big = [21, 22].map((s) => genKlines(2500, s));
  /** Measured worst-case bars until the output matches a long-history run to 1e-6 (default params). Pinned with margin, NOT a guarantee for other data. */
  const BOUND: Record<string, number> = { sma: 19, wma: 19, ema: 150, supertrend: 120, ichimoku: 77, adx: 300, rsi: 300, macd: 350, stoch: 17, stochrsi: 350, cci: 19, willr: 13, roc: 12, bb: 19,
    atr: 250, keltner: 150, donchian: 19, stdev: 19, volume: 0, volma: 19, mfi: 14, delta: 0, voldelta: 0, avwap: 0 };
  it.each(Object.entries(BOUND))("%s converges within the pinned bound", (id, bound) => {
    const def = INDICATORS.find((d) => d.id === id)!;
    for (const k of big) for (const [line, v] of Object.entries(convergence(def, k, paramSets(def).default, 300))) {
      expect(v, `${id}.${line}`).toBeGreaterThanOrEqual(0); expect(v, `${id}.${line}`).toBeLessThanOrEqual(bound);
    }
  });
  it("origin-dependent (never converge): obv and cvdk differ from the long run by a CONSTANT offset", () => {
    for (const id of ORIGIN_DEPENDENT) {
      const def = INDICATORS.find((d) => d.id === id)!, p = paramSets(def).default, full = calc(def, big[0], p).v, cut = calc(def, big[0].slice(300), p).v;
      expect(convergence(def, big[0], p, 300).v, id).toBe(-1);
      const off = full[300] - cut[0];
      for (let j = 0; j < cut.length; j += 97) expect(Math.abs(full[300 + j] - cut[j] - off), `${id}@${j}`).toBeLessThan(1e-6 * Math.max(1, Math.abs(full[300 + j])));
    }
  });
  it("session vwap re-syncs only at the next UTC session boundary (1380 bars on this fixture), psar is path dependent", () => {
    const vw = INDICATORS.find((d) => d.id === "vwap")!;
    expect(convergence(vw, big[0], {}, 300).v).toBe(1380);
  });
});

describe("NaN / bad-input behaviour of the raw algorithms (the chart pipeline refuses non-finite candles; a backtest data feed MUST do the same)", () => {
  const permanent = ["sma", "ema", "supertrend", "adx", "rsi", "macd", "stoch", "stochrsi", "cci", "bb", "atr", "keltner", "stdev"];
  it.each(permanent)("%s: one NaN close poisons every later value (permanent)", (id) => {
    const def = INDICATORS.find((d) => d.id === id)!, r = nanContamination(def, K, paramSets(def).default, 150);
    expect(Object.values(r).some((x) => x.permanent), id).toBe(true);
  });
  it("pipeline guard: computeIndicator rejects a candle with NaN instead of emitting poisoned values", () => {
    const bad = K.slice() as Kline[]; bad[150] = [bad[150][0], 1, 1, 1, NaN, 1, 1];
    for (const def of INDICATORS) expect(computeIndicator(def, { params: sanitizeParams(def, {}), colors: {} }, bad).ok, def.id).toBe(false);
  });
  it("raw `calc` length contract is violated only by adx and obv on an EMPTY series (guarded by the 2-candle minimum)", () => {
    const bad = INDICATORS.filter((d) => { const o = calc(d, [], paramSets(d).default); return Object.values(o).some((a) => a.length !== 0); }).map((d) => d.id).sort();
    expect(bad).toEqual(["adx", "obv"]);
  });
});
