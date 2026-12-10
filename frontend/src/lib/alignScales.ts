import type { IChartApi } from "lightweight-charts";

/** Candle charts and indicator panes are separate lightweight-charts instances kept in step by logical (bar-index) range. A bar index maps to the same
 *  pixel only if every chart's PLOT width is identical, but plot width = chart width - price-axis widths, and axis widths follow their labels
 *  ("47,498.40" vs "1.2K") and the pane-only left axis. Unequal axes shift a pane by several bars. This keeps every registered chart's left/right axis
 *  gutters at the widest one. Widths only grow until `resetScales()` (symbol/timeframe change, chart added or removed). */
type Side = "left" | "right";
const SIDES: Side[] = ["left", "right"];
interface Entry { main: boolean; ownLeft: boolean; min: Record<Side, number> }
const reg = new Map<IChartApi, Entry>();
let raf = 0;

/** A chart that is already disposed throws on any call (children clean up after their parent), so drop it. */
function guard(c: IChartApi, f: () => void): void {
  try { f(); } catch { reg.delete(c); }
}

/** `main` = the chart that owns the visible range; `ownLeft` = this chart shows a left price axis (the main chart then reserves an empty gutter of the same width). */
export function alignScales(c: IChartApi, o: { main?: boolean; ownLeft?: boolean } = {}): () => void {
  reg.set(c, { main: !!o.main, ownLeft: !!o.ownLeft, min: { left: 0, right: 0 } });
  resetScales();
  return () => { reg.delete(c); resetScales(); };
}

export function resetScales(): void {
  for (const [c, e] of reg) guard(c, () => {
    c.priceScale("right").applyOptions({ minimumWidth: 0 });
    c.priceScale("left").applyOptions({ minimumWidth: 0, visible: e.ownLeft });
    e.min = { left: 0, right: 0 };
  });
  schedule();
}

/** Measure after lightweight-charts has rendered (its own frame is queued before ours). */
export function schedule(): void {
  if (typeof requestAnimationFrame === "undefined") return;
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(alignNow);
}

export function alignNow(): void {
  const w: Record<Side, number> = { left: 0, right: 0 };
  for (const [c, e] of reg) guard(c, () => {
    w.right = Math.max(w.right, c.priceScale("right").width());
    if (e.ownLeft) w.left = Math.max(w.left, c.priceScale("left").width());
  });
  let changed = false;
  for (const [c, e] of reg) guard(c, () => {
    for (const side of SIDES) {
      if (w[side] <= e.min[side]) continue;
      c.priceScale(side).applyOptions(side === "left" ? { minimumWidth: w.left, visible: true } : { minimumWidth: w.right });
      e.min[side] = w[side]; changed = true;
    }
  });
  if (!changed) return;
  // Axis widths changed the plot width, so bar spacing differs: push the main chart's range to every follower again.
  const main = [...reg].find(([, e]) => e.main)?.[0], r = main?.timeScale().getVisibleLogicalRange();
  if (main && r) for (const c of reg.keys()) if (c !== main) guard(c, () => c.timeScale().setVisibleLogicalRange(r));
}
