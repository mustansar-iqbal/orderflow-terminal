import type { IChartApi, ISeriesApi } from "lightweight-charts";
import { useEffect, useRef } from "react";

export const rgb = (hex: string) => `${parseInt(hex.slice(1, 3), 16)},${parseInt(hex.slice(3, 5), 16)},${parseInt(hex.slice(5, 7), 16)}`;
export const MONO = (px: number, bold = false) => `${bold ? "bold " : ""}${px}px ui-monospace, Menlo, monospace`;

/** Geometry handed to a layer's paint callback. `plotW/plotH` exclude the price/time axes. */
export interface Frame { w: number; h: number; plotW: number; plotH: number }
export type Paint = (g: CanvasRenderingContext2D, f: Frame) => void;

/** Redraw when the PRICE axis moves. The chart gives no event for a price-axis drag or wheel-scale, so after any pointer/wheel activity we compare where two
 *  reference prices land and repaint only if they moved (cheap enough to run on every pointermove). */
export function watchPriceAxis(chart: IChartApi, series: ISeriesApi<"Candlestick">, el: HTMLElement, redraw: () => void): () => void {
  let sig = "", q = 0;
  const check = () => {
    cancelAnimationFrame(q);
    q = requestAnimationFrame(() => { const s = `${series.priceToCoordinate(1000)}|${series.priceToCoordinate(100000)}|${chart.priceScale("right").width()}`; if (s !== sig) { sig = s; redraw(); } });
  };
  const evs = ["wheel", "pointermove", "pointerup"] as const;
  evs.forEach((e) => el.addEventListener(e, check, { passive: true }));
  return () => { evs.forEach((e) => el.removeEventListener(e, check)); cancelAnimationFrame(q); };
}

/** A transparent canvas layered over the chart. `paint` is re-run on time-range change, resize, price-axis change and whenever `deps` change (rev, settings…).
 *  `z` sits it between the candles (z-0..2) and the drawings/crosshair above it. */
export default function Layer({ chart, series, paint, deps, z = 3 }: { chart: IChartApi; series: ISeriesApi<"Candlestick">; paint: Paint; deps: unknown[]; z?: number }) {
  const cv = useRef<HTMLCanvasElement>(null), fn = useRef<() => void>(() => {}), pt = useRef(paint);
  pt.current = paint;
  fn.current = () => {
    const c = cv.current; if (!c) return;
    const w = c.clientWidth, h = c.clientHeight, dpr = devicePixelRatio || 1;
    if (c.width !== w * dpr || c.height !== h * dpr) { c.width = w * dpr; c.height = h * dpr; }
    const g = c.getContext("2d")!; g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
    const plotW = w - (chart.priceScale("right").width() || 0), plotH = h - (chart.timeScale().height() || 0);
    g.save(); g.beginPath(); g.rect(0, 0, plotW, plotH); g.clip();
    try { pt.current(g, { w, h, plotW, plotH }); } finally { g.restore(); }
  };
  useEffect(() => {
    let q = 0; const go = () => { cancelAnimationFrame(q); q = requestAnimationFrame(() => fn.current()); };
    chart.timeScale().subscribeVisibleLogicalRangeChange(go);
    const wrap = cv.current!.parentElement!, ro = new ResizeObserver(go); ro.observe(wrap);
    const off = watchPriceAxis(chart, series, wrap, go); go();
    return () => { chart.timeScale().unsubscribeVisibleLogicalRangeChange(go); ro.disconnect(); off(); cancelAnimationFrame(q); };
  }, [chart, series]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { const q = requestAnimationFrame(() => fn.current()); return () => cancelAnimationFrame(q); }, deps);
  return <canvas ref={cv} className="absolute inset-0 w-full h-full pointer-events-none" style={{ zIndex: z }} />;
}
