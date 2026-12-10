// @vitest-environment jsdom
import { render } from "@testing-library/react";
import type { IChartApi, ISeriesApi } from "lightweight-charts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeResizeObserver, installCanvas, sizeAll, type Ctx } from "../../test/dom";
import { fakeChart, type FakeChart, type FakeSeries, fakeSeries } from "../../test/chart";
import Layer, { MONO, rgb, watchPriceAxis, type Paint } from "./layerKit";

let queue: FrameRequestCallback[] = [];
const flush = () => { const q = queue; queue = []; q.forEach((cb) => cb(0)); };
let chart: FakeChart, series: FakeSeries, ctx: Ctx;
const asChart = () => chart as unknown as IChartApi, asSeries = () => series as unknown as ISeriesApi<"Candlestick">;

beforeEach(() => {
  queue = [];
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => queue.push(cb));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => { delete queue[id - 1]; });
  chart = fakeChart(); series = fakeSeries(); ctx = installCanvas(); sizeAll(200, 100);
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("helpers", () => {
  it("rgb splits a hex colour and MONO builds a font string", () => {
    expect(rgb("#0ecb81")).toBe("14,203,129");
    expect(MONO(10)).toBe("10px ui-monospace, Menlo, monospace"); expect(MONO(12, true)).toBe("bold 12px ui-monospace, Menlo, monospace");
  });
});

describe("watchPriceAxis", () => {
  it("repaints only when the price axis geometry changed, for wheel/pointer events, and stops after cleanup", () => {
    const el = document.createElement("div"), redraw = vi.fn();
    const off = watchPriceAxis(asChart(), asSeries(), el, redraw);
    el.dispatchEvent(new Event("wheel")); flush(); expect(redraw).toHaveBeenCalledTimes(1);
    el.dispatchEvent(new Event("pointermove")); flush(); expect(redraw).toHaveBeenCalledTimes(1); // same signature
    series.priceToCoordinate.mockImplementation((p: number) => p / 2);
    el.dispatchEvent(new Event("pointerup")); el.dispatchEvent(new Event("pointerup")); flush(); expect(redraw).toHaveBeenCalledTimes(2); // coalesced into one frame
    off(); el.dispatchEvent(new Event("wheel")); flush(); expect(redraw).toHaveBeenCalledTimes(2);
  });
});

describe("Layer", () => {
  const mount = (paint: Paint, deps: unknown[] = [1], z?: number) => render(<div><Layer chart={asChart()} series={asSeries()} paint={paint} deps={deps} z={z} /></div>);

  it("paints a clipped, DPR-scaled frame excluding the axes and restores the context", () => {
    vi.stubGlobal("devicePixelRatio", 2);
    const paint = vi.fn(), { container } = mount(paint);
    const cv = container.querySelector("canvas")!;
    expect(cv.style.zIndex).toBe("3");
    flush();
    expect(paint.mock.calls[0][0]).toBe(ctx); expect(paint.mock.calls[0][1]).toEqual({ w: 200, h: 100, plotW: 150, plotH: 80 });
    expect(cv.width).toBe(400); expect(cv.height).toBe(200);
    expect(ctx.setTransform).toHaveBeenCalledWith(2, 0, 0, 2, 0, 0); expect(ctx.rect).toHaveBeenCalledWith(0, 0, 150, 80); expect(ctx.clip).toHaveBeenCalled(); expect(ctx.restore).toHaveBeenCalled();
  });

  it("keeps the canvas size when unchanged, falls back to dpr 1 and to zero axis sizes, and honours z", () => {
    vi.stubGlobal("devicePixelRatio", 0);
    chart.right.width.mockReturnValue(0); chart.ts.height.mockReturnValue(0);
    const paint = vi.fn(), { container } = mount(paint, [1], 5);
    const cv = container.querySelector("canvas")!; cv.width = 200; cv.height = 100;
    const widthSet = vi.spyOn(cv, "width", "set");
    flush();
    expect(widthSet).not.toHaveBeenCalled(); expect(paint.mock.calls[0][1]).toEqual({ w: 200, h: 100, plotW: 200, plotH: 100 }); expect(cv.style.zIndex).toBe("5");
  });

  it("repaints on time-range changes, resizes and dep changes, and always restores the context when paint throws", () => {
    const paint = vi.fn(), view = mount(paint);
    flush(); const after = () => paint.mock.calls.length, n0 = after();
    chart.ts.fireRange(); flush(); expect(after()).toBe(n0 + 1);
    FakeResizeObserver.fireAll(); flush(); expect(after()).toBe(n0 + 2);
    view.rerender(<div><Layer chart={asChart()} series={asSeries()} paint={paint} deps={[2]} /></div>); flush(); expect(after()).toBe(n0 + 3);
    const boom = vi.fn(() => { throw new Error("paint failed"); });
    view.rerender(<div><Layer chart={asChart()} series={asSeries()} paint={boom} deps={[3]} /></div>);
    const restores = ctx.restore.mock.calls.length;
    expect(flush).toThrow("paint failed"); expect(ctx.restore.mock.calls.length).toBe(restores + 1);
  });

  it("subscribes once per chart/series and unsubscribes on unmount; a frame firing after unmount is a no-op", () => {
    const paint = vi.fn(), view = mount(paint);
    expect(chart.ts.rangeCbs.size).toBe(1);
    chart.ts.fireRange(); const pending = queue.filter(Boolean);
    view.unmount(); expect(chart.ts.rangeCbs.size).toBe(0);
    pending.forEach((cb) => cb(0)); expect(paint).not.toHaveBeenCalled();
  });
});
