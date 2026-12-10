import type { IChartApi } from "lightweight-charts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { alignNow, alignScales, resetScales, schedule } from "./alignScales";

interface FakeChart { api: IChartApi; widths: { left: number; right: number }; opts: Record<string, unknown[]>; range: ReturnType<typeof vi.fn>; setRange: ReturnType<typeof vi.fn> }
function fake(widths: { left: number; right: number }, range: { from: number; to: number } | null = null, dead = false): FakeChart {
  const opts: Record<string, unknown[]> = { left: [], right: [] };
  const setRange = vi.fn(), getRange = vi.fn(() => range);
  const boom = () => { if (dead) throw new Error("disposed"); };
  const api = {
    priceScale: (side: "left" | "right") => ({ applyOptions: (o: unknown) => { boom(); opts[side].push(o); }, width: () => { boom(); return widths[side]; } }),
    timeScale: () => ({ getVisibleLogicalRange: getRange, setVisibleLogicalRange: (r: unknown) => { boom(); setRange(r); } }),
  } as unknown as IChartApi;
  return { api, widths, opts, range: getRange, setRange };
}

let raf: Array<() => void>;
beforeEach(() => {
  raf = [];
  vi.stubGlobal("requestAnimationFrame", (f: () => void) => raf.push(f));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
});
afterEach(() => vi.unstubAllGlobals());

describe("alignScales", () => {
  it("grows every registered chart's gutters to the widest, then re-syncs the visible range from the main chart", () => {
    const main = fake({ left: 0, right: 40 }, { from: 1, to: 9 }), pane = fake({ left: 30, right: 60 });
    const off1 = alignScales(main.api, { main: true }), off2 = alignScales(pane.api, { ownLeft: true });
    expect(raf.length).toBeGreaterThan(0);
    alignNow();
    expect(main.opts.right.at(-1)).toEqual({ minimumWidth: 60 });
    expect(main.opts.left.at(-1)).toEqual({ minimumWidth: 30, visible: true });
    expect(pane.setRange).toHaveBeenCalledWith({ from: 1, to: 9 });
    expect(main.setRange).not.toHaveBeenCalled();
    const before = main.opts.right.length;
    alignNow(); // nothing wider: no further option writes, no range push
    expect(main.opts.right.length).toBe(before);
    off1(); off2();
  });
  it("skips the range push when there is no main chart or it has no range yet", () => {
    const a = fake({ left: 0, right: 50 }), b = fake({ left: 0, right: 10 }, null);
    const offA = alignScales(a.api), offB = alignScales(b.api, { main: true });
    alignNow(); expect(a.setRange).not.toHaveBeenCalled(); expect(b.setRange).not.toHaveBeenCalled();
    offA(); offB();
  });
  it("drops a disposed chart instead of throwing, in reset and align", () => {
    const dead = fake({ left: 0, right: 10 }, null, true), live = fake({ left: 0, right: 20 }, { from: 0, to: 1 });
    const offDead = alignScales(dead.api), offLive = alignScales(live.api, { main: true }); // register + reset: dead throws and is evicted
    expect(() => alignNow()).not.toThrow();
    const dead2 = fake({ left: 0, right: 5 }, null, true);
    const off2 = alignScales(dead2.api);
    expect(() => resetScales()).not.toThrow();
    offDead(); offLive(); off2();
  });
  it("evicts a chart that throws only during align and during range push", () => {
    let blow = false;
    const c = fake({ left: 0, right: 10 }, { from: 0, to: 1 }), m = fake({ left: 0, right: 90 }, { from: 2, to: 3 });
    const origScale = c.api.priceScale.bind(c.api);
    c.api.priceScale = ((s: "left" | "right") => { if (blow) throw new Error("late"); return origScale(s); }) as IChartApi["priceScale"];
    const o1 = alignScales(m.api, { main: true }), o2 = alignScales(c.api);
    blow = true; expect(() => alignNow()).not.toThrow();
    o1(); o2();
  });
  it("schedule is a no-op without requestAnimationFrame and cancels the pending frame otherwise", () => {
    schedule(); expect(cancelAnimationFrame).toHaveBeenCalled();
    vi.stubGlobal("requestAnimationFrame", undefined);
    const n = (cancelAnimationFrame as unknown as ReturnType<typeof vi.fn>).mock.calls.length;
    schedule(); expect((cancelAnimationFrame as unknown as ReturnType<typeof vi.fn>).mock.calls.length).toBe(n);
  });
});
