import { describe, expect, it } from "vitest";
import type { IChartApi } from "lightweight-charts";
import { alignNow, alignScales } from "./alignScales";

/** Fake chart: axis width = max(label width, minimumWidth), like lightweight-charts. */
function fake(label: { left: number; right: number }) {
  const opt = { left: { minimumWidth: 0, visible: false }, right: { minimumWidth: 0, visible: true } };
  const ranges: unknown[] = [];
  const chart = {
    priceScale: (s: "left" | "right") => ({
      width: () => (s === "left" && !opt.left.visible ? 0 : Math.max(label[s], opt[s].minimumWidth)),
      applyOptions: (o: Partial<typeof opt.left>) => Object.assign(opt[s], o),
    }),
    timeScale: () => ({ getVisibleLogicalRange: () => ({ from: 0, to: 100 }), setVisibleLogicalRange: (r: unknown) => ranges.push(r) }),
  } as unknown as IChartApi;
  return { chart, opt, ranges };
}

describe("alignScales", () => {
  it("gives every chart the widest left/right gutter and re-syncs followers", () => {
    const main = fake({ left: 0, right: 70 }), cvd = fake({ left: 55, right: 40 }), pane = fake({ left: 0, right: 30 });
    const off = [alignScales(main.chart, { main: true }), alignScales(cvd.chart, { ownLeft: true }), alignScales(pane.chart)];
    alignNow();
    for (const f of [main, cvd, pane]) expect(f.opt.right.minimumWidth).toBe(70);
    expect(main.opt.left).toEqual({ minimumWidth: 55, visible: true }); // empty gutter mirrors the CVD pane's left axis
    expect(pane.opt.left.minimumWidth).toBe(55);
    expect(main.ranges).toHaveLength(0); // the main chart is the source of the range
    expect(cvd.ranges).toHaveLength(1);
    alignNow(); expect(cvd.ranges).toHaveLength(1); // stable: nothing changed, no re-sync loop
    off.forEach((o) => o());
  });
});
