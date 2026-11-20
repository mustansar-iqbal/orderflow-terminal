/** Backtest-facing metadata for every registry indicator (additive: the chart pipeline never reads this file).
 *  - causal:      every non-displayOnly line is prefix-invariant (value at bar j never changes when later bars arrive) — proven by audit/indicators.audit.test.ts.
 *  - displayOnly: lines that exist for chart positioning and must NEVER feed a decision when read from a precomputed series.
 *  - firstValid:  first finite index per line (warm-up). Lines omitted are data-dependent (supertrend.down exists only in a bearish regime).
 *  - converge:    bars after an arbitrary start until recursive state matches a long-history run to 1e-6 (conservative, validated empirically by tests).
 *  Bump `version` whenever an indicator's maths changes: run manifests record it. */
import { INDICATOR_BY_ID } from ".";

export type P = Record<string, number>;
export interface IndicatorMeta {
  version: string;
  causal: boolean;
  displayOnly: string[];
  firstValid: (p: P) => Record<string, number>;
  /** bars needed after the start for 1e-6 agreement with long history (finite-memory indicators: their window). Not meaningful for originDependent. */
  converge: (p: P) => number;
  /** cumulative from the first loaded bar (obv, cvd): absolute level depends on the start; only differences are comparable across runs. */
  originDependent?: boolean;
  /** resets at a calendar boundary (UTC day): converges at the next boundary, so warm-up is time based. */
  sessionMs?: number;
  note?: string;
}

const EMA = (n: number) => 5 * (n + 1), RMA = (n: number) => 16 * n;
const win = (n: number) => n; // finite memory
const same = (n: number, lines: string[]) => Object.fromEntries(lines.map((l) => [l, n]));
const one = (f: (p: P) => number) => (p: P) => ({ v: f(p) });

export const INDICATOR_META: Record<string, IndicatorMeta> = {
  sma: { version: "1", causal: true, displayOnly: [], firstValid: one((p) => p.len - 1), converge: (p) => win(p.len) },
  ema: { version: "1", causal: true, displayOnly: [], firstValid: one((p) => p.len - 1), converge: (p) => EMA(p.len) },
  wma: { version: "1", causal: true, displayOnly: [], firstValid: one((p) => p.len - 1), converge: (p) => win(p.len) },
  vwap: { version: "1", causal: true, displayOnly: [], firstValid: one(() => 0), converge: () => 0, sessionMs: 86_400_000, note: "session VWAP resets 00:00 UTC; only equal across runs after the first boundary" },
  avwap: { version: "1", causal: false, displayOnly: [], firstValid: () => ({}), converge: () => 0,
    note: "registry calc anchors `back` bars before the SERIES END (moves with every new bar). Not usable in backtests — use anchoredVwap(k, anchorTime) from backtest/pit.ts" },
  supertrend: { version: "1", causal: true, displayOnly: [], firstValid: (p) => ({ up: p.len - 1 }), converge: (p) => RMA(p.len), note: "`down` exists only in a bearish regime" },
  ichimoku: { version: "1", causal: true, displayOnly: ["chikou"],
    firstValid: (p) => ({ tenkan: p.conv - 1, kijun: p.base - 1, spanA: Math.max(p.conv, p.base) - 1 + p.disp, spanB: p.spanB - 1 + p.disp }),
    converge: (p) => Math.max(p.spanB - 1 + p.disp, 0), note: "chikou[j] = close[j+disp]: display positioning, reads the future when indexed from a full series. spans are shifted FORWARD (causal)" },
  psar: { version: "1", causal: true, displayOnly: [], firstValid: one(() => 0), converge: () => 300,
    note: "index 0 is seeded from bar 1 (not point-in-time, but always inside warm-up and never measured); path dependent: no closed-form convergence bound, 300 is empirical" },
  adx: { version: "1", causal: true, displayOnly: [], firstValid: (p) => ({ plus: p.len - 1, minus: p.len - 1, adx: p.len + p.adx - 2 }), converge: (p) => RMA(p.len) + 8 * p.adx },
  rsi: { version: "1", causal: true, displayOnly: [], firstValid: one((p) => p.len), converge: (p) => RMA(p.len) },
  macd: { version: "1", causal: true, displayOnly: [], converge: (p) => 8 * (Math.max(p.fast, p.slow) + 1) + 8 * (p.sig + 1),
    firstValid: (p) => { const m = Math.max(p.fast, p.slow) - 1; return { macd: m, signal: m + p.sig - 1, hist: m + p.sig - 1 }; } },
  stoch: { version: "1", causal: true, displayOnly: [], converge: (p) => p.k + p.smooth + p.d,
    firstValid: (p) => { const k = p.k - 1 + (p.smooth > 1 ? p.smooth - 1 : 0); return { k, d: k + p.d - 1 }; } },
  stochrsi: { version: "1", causal: true, displayOnly: [], converge: (p) => RMA(p.rsi) + p.stoch + p.k + p.d,
    firstValid: (p) => { const k = p.rsi + p.stoch + p.k - 2; return { k, d: k + p.d - 1 }; } },
  cci: { version: "1", causal: true, displayOnly: [], firstValid: one((p) => p.len - 1), converge: (p) => win(p.len) },
  willr: { version: "1", causal: true, displayOnly: [], firstValid: one((p) => p.len - 1), converge: (p) => win(p.len) },
  roc: { version: "1", causal: true, displayOnly: [], firstValid: one((p) => p.len), converge: (p) => win(p.len) },
  bb: { version: "1", causal: true, displayOnly: [], firstValid: (p) => same(p.len - 1, ["mid", "upper", "lower"]), converge: (p) => win(p.len) },
  atr: { version: "1", causal: true, displayOnly: [], firstValid: one((p) => p.len - 1), converge: (p) => RMA(p.len) },
  keltner: { version: "1", causal: true, displayOnly: [], converge: (p) => Math.max(EMA(p.len), RMA(p.atr)),
    firstValid: (p) => ({ mid: p.len - 1, upper: Math.max(p.len, p.atr) - 1, lower: Math.max(p.len, p.atr) - 1 }) },
  donchian: { version: "1", causal: true, displayOnly: [], firstValid: (p) => same(p.len - 1, ["upper", "lower", "mid"]), converge: (p) => win(p.len) },
  stdev: { version: "1", causal: true, displayOnly: [], firstValid: one((p) => p.len - 1), converge: (p) => win(p.len) },
  volume: { version: "1", causal: true, displayOnly: [], firstValid: one(() => 0), converge: () => 0 },
  volma: { version: "1", causal: true, displayOnly: [], firstValid: (p) => ({ v: 0, ma: p.len - 1 }), converge: (p) => win(p.len) },
  obv: { version: "1", causal: true, displayOnly: [], firstValid: one(() => 0), converge: () => 0, originDependent: true },
  mfi: { version: "1", causal: true, displayOnly: [], firstValid: one((p) => p.len), converge: (p) => win(p.len) },
  delta: { version: "1", causal: true, displayOnly: [], firstValid: one(() => 0), converge: () => 0 },
  voldelta: { version: "1", causal: true, displayOnly: [], firstValid: one(() => 0), converge: () => 0 },
  cvdk: { version: "1", causal: true, displayOnly: [], firstValid: one(() => 0), converge: () => 0, originDependent: true },
};

/** Registry and metadata must stay in lock-step: an indicator without metadata is not usable by the backtester. */
export const missingMeta = (): string[] => Object.keys(INDICATOR_BY_ID).filter((id) => !INDICATOR_META[id]);
