import type { Kline } from "../../store";
import type { IndicatorDef, IndicatorInstance } from ".";
import type { Row } from "./run";

/** The slice of lightweight-charts we use, so the lifecycle can be exercised against a strict fake in tests. */
export interface SeriesLike { setData(d: Row[]): void; update(r: Row): void; createPriceLine(o: Record<string, unknown>): unknown }
export interface ChartLike { addLineSeries(o: Record<string, unknown>): SeriesLike; addHistogramSeries(o: Record<string, unknown>): SeriesLike; removeSeries(s: SeriesLike): void }

const LS = [0, 2, 1]; // our style index (solid/dashed/dotted) -> lightweight-charts LineStyle (Solid=0, Dotted=1, Dashed=2)

/** Owns the chart series of ONE indicator instance. Construction is all-or-nothing; `apply` is a full rewrite when anything structural
 *  changed and otherwise touches only the live candle — never an older point (lightweight-charts throws "Cannot update oldest data"). */
export class IndicatorSeries {
  private series: Record<string, SeriesLike> = {};
  private len = 0; private firstT = 0; private lastT = 0; private gen = -1; private pkey = ""; lastApplied = 0; costMs = 0;

  /** `lastValue`: show the latest value on the price scale — for the primary line only (first non-histogram), so multi-line indicators don't stack axis tags. */
  constructor(private chart: ChartLike, def: IndicatorDef, inst: IndicatorInstance, lastValue = false, ignoreForScale?: () => boolean) {
    const primary = (def.lines.find((l) => l.kind !== "hist") ?? def.lines[0]).key;
    try {
      for (const l of def.lines) {
        const common = { color: inst.colors[l.key] ?? l.color, lastValueVisible: lastValue && l.key === primary, priceLineVisible: false, ...(ignoreForScale ? { autoscaleInfoProvider: (base: () => unknown) => (ignoreForScale() ? null : base()) } : {}) };
        this.series[l.key] = l.kind === "hist" ? chart.addHistogramSeries({ ...common, priceFormat: { type: "volume" } })
          : chart.addLineSeries({ ...common, lineWidth: Math.max(1, inst.width), lineStyle: LS[inst.style], crosshairMarkerVisible: false, ...(l.kind === "dots" ? { lineVisible: false, pointMarkersVisible: true, pointMarkersRadius: 2 } : {}) });
      }
      for (const lv of def.levels ?? []) this.series[def.lines[0].key].createPriceLine({ price: lv, color: "#475569", lineWidth: 1, lineStyle: 2, axisLabelVisible: false, title: "" });
    } catch (e) { this.dispose(); throw e; } // roll back: never leave half the series on the chart
  }

  needsFull(k: readonly Kline[], gen: number, pkey: string): boolean {
    const n = k.length;
    if (this.len === 0 || this.gen !== gen || this.pkey !== pkey || this.firstT !== k[0][0] || n < this.len || n - this.len > 1) return true;
    return n === this.len ? k[n - 1][0] !== this.lastT : k[n - 2][0] !== this.lastT; // tail must line up with what the series already holds
  }

  apply(rows: Record<string, Row[]>, k: readonly Kline[], gen: number, pkey: string): void {
    const full = this.needsFull(k, gen, pkey);
    try { this.write(rows, k, full); } catch (e) {
      if (full) throw e;
      console.warn("indicator incremental update rejected; rewriting series", e);
      this.write(rows, k, true);
    }
    this.len = k.length; this.firstT = k[0][0]; this.lastT = k[k.length - 1][0]; this.gen = gen; this.pkey = pkey;
  }

  private write(rows: Record<string, Row[]>, k: readonly Kline[], full: boolean): void {
    const n = k.length, grew = n > this.len;
    for (const [key, s] of Object.entries(this.series)) {
      const r = rows[key];
      if (full) s.setData(r);
      else { if (grew) s.update(r[n - 2]); s.update(r[n - 1]); } // the previous candle gets its final value only when a new one opens
    }
  }

  dispose(): void {
    for (const s of Object.values(this.series)) { try { this.chart.removeSeries(s); } catch { /* chart was disposed first: its series are already gone */ } }
    this.series = {}; this.len = 0;
  }
}
