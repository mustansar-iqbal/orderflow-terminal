import type { Kline } from "../../store";
import { toOhlcv, type IndicatorDef, type IndicatorInstance } from ".";

/** Chart-ready point. A row without `value` is a whitespace point (warm-up / non-finite) — it keeps the time axis aligned and is always legal. */
export interface Row { time: number; value?: number; color?: string }
export type Computed = { ok: true; rows: Record<string, Row[]>; note?: string; ms: number } | { ok: false; error: string };

const NEG = "#f6465d";

/** Strict, chart-independent indicator pipeline: validate params -> validate data -> calculate -> validate output -> build rows.
 *  It never throws and never returns partial output, so a caller can commit the result to a chart or leave the chart untouched. */
export function computeIndicator(def: IndicatorDef, inst: Pick<IndicatorInstance, "params" | "colors">, k: readonly Kline[]): Computed {
  const t0 = performance.now();
  for (const p of def.params) {
    const v = inst.params?.[p.key];
    if (typeof v !== "number" || !Number.isFinite(v) || v < p.min || v > p.max) return { ok: false, error: `Invalid ${p.label}: ${String(v)} (allowed ${p.min}–${p.max})` };
  }
  if (k.length < 2) return { ok: false, error: `Not enough candles (${k.length} loaded)` };
  for (let i = 0; i < k.length; i++) { // the chart itself rejects unsorted/duplicate times; refuse before we get there
    const x = k[i];
    if (!Number.isFinite(x[0]) || (i && x[0] <= k[i - 1][0])) return { ok: false, error: `Candle ${i} has an invalid or non-ascending time` };
    if (!Number.isFinite(x[1] + x[2] + x[3] + x[4] + x[5] + x[6])) return { ok: false, error: `Candle ${i} contains a non-finite value` };
  }
  let out: Record<string, unknown>;
  try { out = def.calc(toOhlcv(k), inst.params) as Record<string, unknown>; } catch (e) { return { ok: false, error: `Calculation failed: ${e instanceof Error ? e.message : String(e)}` }; }
  const signed = !!def.levels?.includes(0), rows: Record<string, Row[]> = {};
  let finite = 0;
  for (const l of def.lines) {
    const a = out?.[l.key];
    if (!Array.isArray(a) || a.length !== k.length) return { ok: false, error: `Calculation returned a bad "${l.label}" series (${Array.isArray(a) ? `length ${a.length}, expected ${k.length}` : "not an array"})` };
    const col = inst.colors?.[l.key] ?? l.color;
    rows[l.key] = a.map((v, i) => {
      const time = k[i][0] / 1000;
      if (typeof v !== "number" || !Number.isFinite(v)) return { time };
      finite++;
      return l.kind === "hist" ? { time, value: v, color: signed && v < 0 ? NEG : col } : { time, value: v };
    });
  }
  return { ok: true, rows, ms: performance.now() - t0, note: finite ? undefined : `No values yet: needs more history than the ${k.length} candles loaded` };
}

const fmt = (v: number) => { const a = Math.abs(v); return a >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : a >= 1e4 ? `${(v / 1e3).toFixed(1)}K` : v.toFixed(a < 1 ? 4 : 2); };
/** Latest finite value of each line, e.g. "70.12" or "0.5 0.4 0.1" — for legend labels. */
export function lastValues(rows: Record<string, Row[]>): string {
  return Object.values(rows).map((r) => { for (let i = r.length - 1; i >= Math.max(0, r.length - 3); i--) if (Number.isFinite(r[i].value)) return fmt(r[i].value as number); return "–"; }).join(" ");
}
