/** lightweight-charts doubles for layer / chart component tests. Lives outside src/ so it is not a coverage target. */
import { vi } from "vitest";

type Fn = (...a: unknown[]) => unknown;

export interface FakeTimeScale {
  rangeCbs: Set<() => void>;
  subscribeVisibleLogicalRangeChange: ReturnType<typeof vi.fn>; unsubscribeVisibleLogicalRangeChange: ReturnType<typeof vi.fn>;
  logicalToCoordinate: ReturnType<typeof vi.fn>; coordinateToLogical: ReturnType<typeof vi.fn>; timeToCoordinate: ReturnType<typeof vi.fn>;
  getVisibleLogicalRange: ReturnType<typeof vi.fn>; setVisibleLogicalRange: ReturnType<typeof vi.fn>; setVisibleRange: ReturnType<typeof vi.fn>;
  scrollPosition: ReturnType<typeof vi.fn>; scrollToPosition: ReturnType<typeof vi.fn>; fitContent: ReturnType<typeof vi.fn>; applyOptions: ReturnType<typeof vi.fn>; height: ReturnType<typeof vi.fn>;
  fireRange: () => void;
}

/** Time scale: logical index i sits at x = i*10, the visible range is [0, 100]. */
export function fakeTimeScale(): FakeTimeScale {
  const rangeCbs = new Set<() => void>();
  return {
    rangeCbs,
    subscribeVisibleLogicalRangeChange: vi.fn((cb: () => void) => { rangeCbs.add(cb); }), unsubscribeVisibleLogicalRangeChange: vi.fn((cb: () => void) => { rangeCbs.delete(cb); }),
    logicalToCoordinate: vi.fn<(i: number) => number | null>((i) => i * 10), coordinateToLogical: vi.fn((x: number) => x / 10), timeToCoordinate: vi.fn<(t: number) => number | null>((t) => (t % 1000) * 10),
    getVisibleLogicalRange: vi.fn(() => ({ from: 0, to: 100 })), setVisibleLogicalRange: vi.fn(), setVisibleRange: vi.fn(), scrollPosition: vi.fn(() => 0), scrollToPosition: vi.fn(),
    fitContent: vi.fn(), applyOptions: vi.fn(), height: vi.fn(() => 20),
    fireRange: () => rangeCbs.forEach((cb) => cb()),
  };
}

/** Series: price p sits at y = 500 - p (so higher prices are higher on screen). */
export function fakeSeries() {
  const lines: { opts: Record<string, unknown> }[] = [];
  return {
    lines,
    priceToCoordinate: vi.fn<(p: number) => number | null>((p) => 500 - p), coordinateToPrice: vi.fn((y: number) => 500 - y), setData: vi.fn(), update: vi.fn(), setMarkers: vi.fn(), applyOptions: vi.fn(),
    createPriceLine: vi.fn((opts: Record<string, unknown>) => { const l = { opts }; lines.push(l); return l; }), removePriceLine: vi.fn(),
    priceScale: vi.fn(() => ({ applyOptions: vi.fn(), width: vi.fn(() => 50) })), attachPrimitive: vi.fn(), detachPrimitive: vi.fn(),
    dataByIndex: vi.fn(() => null), barsInLogicalRange: vi.fn(() => null),
  };
}
export type FakeSeries = ReturnType<typeof fakeSeries>;

export function fakeChart() {
  const ts = fakeTimeScale(), right = { width: vi.fn(() => 50), applyOptions: vi.fn() }, left = { width: vi.fn(() => 0), applyOptions: vi.fn() };
  const crosshair = new Set<Fn>(), clicks = new Set<Fn>(), series: FakeSeries[] = [];
  const chart = {
    ts, right, left, crosshair, clicks, series,
    timeScale: vi.fn(() => ts), priceScale: vi.fn((id: string) => (id === "left" ? left : right)), applyOptions: vi.fn(), resize: vi.fn(), remove: vi.fn(),
    subscribeCrosshairMove: vi.fn((cb: Fn) => { crosshair.add(cb); }), unsubscribeCrosshairMove: vi.fn((cb: Fn) => { crosshair.delete(cb); }),
    subscribeClick: vi.fn((cb: Fn) => { clicks.add(cb); }), unsubscribeClick: vi.fn((cb: Fn) => { clicks.delete(cb); }),
    addCandlestickSeries: vi.fn(() => { const s = fakeSeries(); series.push(s); return s; }), addHistogramSeries: vi.fn(() => { const s = fakeSeries(); series.push(s); return s; }),
    addLineSeries: vi.fn(() => { const s = fakeSeries(); series.push(s); return s; }), removeSeries: vi.fn(),
  };
  return chart;
}
export type FakeChart = ReturnType<typeof fakeChart>;

/** Run queued animation frames synchronously. Returns a restore function. */
export function syncRaf(): void {
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { cb(0); return 1; });
  vi.stubGlobal("cancelAnimationFrame", () => {});
}
