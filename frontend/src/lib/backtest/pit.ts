/** Point-in-time (PIT) evaluation + input validation + warm-up planning for the backtester.
 *  Nothing in the live app imports this module. It REUSES the registry's `calc` (no indicator maths is duplicated).
 *
 *  Design: every indicator flagged `causal` is prefix-invariant (proven by lib/indicators/audit), so ONE full-series calculation
 *  is equivalent to evaluating each bar on its own prefix — O(n) instead of O(n²). `verifyPit` re-proves that on samples at run time.
 *  Non-causal indicators and display-only lines are refused/masked, so a future-dependent value cannot reach a strategy. */
import type { Kline } from "../../store";
import { INDICATOR_BY_ID, toOhlcv, type IndicatorDef } from "../indicators";
import { INDICATOR_META, type IndicatorMeta, type P } from "../indicators/meta";
import { vwap } from "../indicators/trend";

/** Initial warm-up for recursive indicators (EMA/RMA family). Configurable per run; 350 > worst measured convergence (~245 bars at defaults). */
export const DEFAULT_WARMUP_BARS = 350;

export interface Issue { index: number; code: string; message: string }

/** Strict feed validation. The chart pipeline rejects bad candles; a backtest data feed must be at least as strict (one NaN poisons EMA/RMA-based indicators forever). */
export function validateKlines(k: readonly Kline[], intervalMs?: number): { ok: boolean; errors: Issue[]; gaps: { index: number; missing: number }[] } {
  const errors: Issue[] = [], gaps: { index: number; missing: number }[] = [];
  const bad = (index: number, code: string, message: string) => { if (errors.length < 50) errors.push({ index, code, message }); };
  for (let i = 0; i < k.length; i++) {
    const [t, o, h, l, c, v, tb] = k[i];
    if (![t, o, h, l, c, v, tb].every(Number.isFinite)) { bad(i, "non_finite", "candle contains NaN/Infinity"); continue; }
    if (o <= 0 || h <= 0 || l <= 0 || c <= 0) bad(i, "non_positive_price", "price <= 0");
    if (h < Math.max(o, c, l) || l > Math.min(o, c, h)) bad(i, "ohlc_inconsistent", "high/low do not bound open/close");
    if (v < 0 || tb < 0 || tb > v * (1 + 1e-9)) bad(i, "volume_inconsistent", "negative volume or taker-buy volume exceeds total volume");
    if (i) {
      if (t <= k[i - 1][0]) bad(i, "time_order", "time not strictly ascending");
      else if (intervalMs && (t - k[i - 1][0]) % intervalMs !== 0) bad(i, "off_grid", "time not aligned to the interval");
      else if (intervalMs && t - k[i - 1][0] > intervalMs) gaps.push({ index: i, missing: (t - k[i - 1][0]) / intervalMs - 1 });
    }
  }
  return { ok: errors.length === 0, errors, gaps };
}

const checkParams = (def: IndicatorDef, p: P): string | null => {
  for (const d of def.params) { const v = p?.[d.key]; if (typeof v !== "number" || !Number.isFinite(v) || v < d.min || v > d.max) return `invalid ${d.label}: ${String(v)} (allowed ${d.min}–${d.max})`; }
  return null;
};

export interface PitSeries { id: string; params: P; lines: Record<string, number[]>; meta: IndicatorMeta; masked: string[] }
export type PitResult = { ok: true; value: PitSeries } | { ok: false; error: string };

/** Causal series for strategy use. `masked` lists display-only lines that were replaced by NaN. Never throws. */
export function pitSeries(id: string, params: P, k: readonly Kline[]): PitResult {
  const def = INDICATOR_BY_ID[id], meta = INDICATOR_META[id];
  if (!def || !meta) return { ok: false, error: `unknown indicator "${id}"` };
  if (!meta.causal) return { ok: false, error: `indicator "${id}" is not point-in-time safe: ${meta.note ?? "see meta"}` };
  const pe = checkParams(def, params); if (pe) return { ok: false, error: `${id}: ${pe}` };
  const v = validateKlines(k); if (!v.ok) return { ok: false, error: `invalid candles: ${v.errors[0].message} @${v.errors[0].index}` };
  let out: Record<string, number[]>;
  try { out = def.calc(toOhlcv(k), params) as Record<string, number[]>; } catch (e) { return { ok: false, error: `${id}: calculation failed: ${e instanceof Error ? e.message : String(e)}` }; }
  const lines: Record<string, number[]> = {};
  for (const l of def.lines) {
    const a = out[l.key];
    if (!Array.isArray(a) || a.length !== k.length) return { ok: false, error: `${id}.${l.key}: bad output length` };
    lines[l.key] = meta.displayOnly.includes(l.key) ? a.map(() => NaN) : a;
  }
  return { ok: true, value: { id, params, lines, meta, masked: meta.displayOnly } };
}

/** AVWAP with an EXPLICIT anchor time (replaces the registry's "N bars before the series end" anchor, which moves with every new bar).
 *  Reuses the existing `vwap` maths; the anchor is looked up by timestamp so the value at bar j never changes when later bars arrive. */
export function anchoredVwap(k: readonly Kline[], anchorTime: number): number[] {
  const idx = k.findIndex((x) => x[0] >= anchorTime);
  return idx < 0 ? k.map(() => NaN) : vwap(toOhlcv(k), idx, false);
}

/** Run-time proof that a series really is point-in-time: recompute on prefixes at sampled bars and compare. Returns the first violation. */
export function verifyPit(id: string, params: P, k: readonly Kline[], samples = 12): { ok: true } | { ok: false; line: string; index: number } {
  const full = pitSeries(id, params, k); if (!full.ok) return { ok: false, line: full.error, index: -1 };
  const step = Math.max(1, Math.floor(k.length / samples));
  for (let i = Math.min(k.length - 1, 2); i < k.length; i += step) {
    const pre = pitSeries(id, params, k.slice(0, i + 1)); if (!pre.ok) continue; // prefix shorter than the library minimum
    for (const [line, a] of Object.entries(full.value.lines)) {
      const x = pre.value.lines[line][i], y = a[i];
      if (!(Number.isNaN(x) && Number.isNaN(y)) && Math.abs(x - y) > 1e-9 * Math.max(1, Math.abs(y))) return { ok: false, line, index: i };
    }
  }
  return { ok: true };
}

export interface WarmupPlan { configured: number; required: number; sufficient: boolean; warnings: string[]; perIndicator: Record<string, { firstValid: number; converge: number }> }

/** What the strategy needs before its first decision. `configured` is a user setting (default 350); a shortfall is reported, never silently accepted. */
export function planWarmup(instances: { id: string; params: P }[], warmupBars = DEFAULT_WARMUP_BARS): WarmupPlan {
  const perIndicator: WarmupPlan["perIndicator"] = {}, warnings: string[] = [];
  let required = 0;
  for (const { id, params } of instances) {
    const m = INDICATOR_META[id];
    if (!m) { warnings.push(`unknown indicator "${id}"`); continue; }
    const fv = Math.max(0, ...Object.values(m.firstValid(params))), cv = Math.max(fv, m.converge(params));
    perIndicator[id] = { firstValid: fv, converge: cv }; required = Math.max(required, cv);
    if (m.originDependent) warnings.push(`${id}: cumulative from the first loaded bar — absolute level depends on the start; use differences/slopes only`);
    if (m.sessionMs) warnings.push(`${id}: resets every UTC session — values before the first session boundary are partial`);
  }
  const sufficient = warmupBars >= required;
  if (!sufficient) warnings.push(`warm-up ${warmupBars} bars < ${required} needed for these indicators to match a long-history run (they emit values earlier, but those are not converged)`);
  return { configured: warmupBars, required, sufficient, warnings, perIndicator };
}

export interface BacktestWindow { ok: true; warmupFrom: number; startIdx: number; endIdx: number; warmupBars: number }
export type WindowResult = BacktestWindow | { ok: false; error: string; available: number; required: number };

/** Locate the evaluation window inside loaded candles. Bars before `startIdx` feed indicators but are NEVER traded or counted in statistics.
 *  Fails loudly when fewer than `warmupBars` bars precede the requested start. `endTime` is exclusive. */
export function backtestWindow(k: readonly Kline[], startTime: number, endTime: number, warmupBars = DEFAULT_WARMUP_BARS): WindowResult {
  const startIdx = k.findIndex((x) => x[0] >= startTime), after = k.findIndex((x) => x[0] >= endTime), endIdx = after < 0 ? k.length : after;
  if (!Number.isFinite(startTime) || !Number.isFinite(endTime) || endTime <= startTime) return { ok: false, error: "invalid time range", available: 0, required: warmupBars };
  if (startIdx < 0 || startIdx >= endIdx) return { ok: false, error: "no candles inside the requested range", available: 0, required: warmupBars };
  if (startIdx < warmupBars) return { ok: false, error: `insufficient history: ${startIdx} bars before the start, ${warmupBars} required for warm-up`, available: startIdx, required: warmupBars };
  return { ok: true, warmupFrom: startIdx - warmupBars, startIdx, endIdx, warmupBars };
}

/** The only legal way to ask "is this bar part of the measured result?" — keeps warm-up bars out of every statistic. */
export const isMeasured = (w: BacktestWindow, i: number): boolean => i >= w.startIdx && i < w.endIdx;
