// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { IChartApi, ISeriesApi } from "lightweight-charts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeChart, fakeSeries, syncRaf, type FakeChart, type FakeSeries } from "../../test/chart";
import { FakeResizeObserver, installCanvas, sizeAll, type Ctx } from "../../test/dom";
import { resetStore, zone, zoneMsg } from "../../test/fixtures";
import { ltNew } from "../lib/largeFeed";
import { useSettings } from "../lib/settings/store";
import { live, useStore, type Kline, type LargeTrade } from "../store";
import SrOverlay from "./SrOverlay";

let chart: FakeChart, series: FakeSeries, ctx: Ctx;
const tree = (rev = 0) => <div><SrOverlay chart={chart as unknown as IChartApi} series={series as unknown as ISeriesApi<"Candlestick">} rev={rev} /></div>;
let current: ReturnType<typeof render> | null = null;
const mount = () => { current?.unmount(); current = render(tree()); return current; };
const texts = () => [...new Set(ctx.fillText.mock.calls.map((c) => String(c[0])))];
const click = (x: number, y: number) => act(() => { [...chart.clicks].forEach((cb) => cb({ point: { x, y } })); });
const move = (p?: { x: number; y: number }) => act(() => { [...chart.crosshair].forEach((cb) => cb({ point: p })); });
const set = (store: Record<string, unknown>) => act(() => { Object.entries(store).forEach(([k, v]) => useSettings.getState().set(k, v)); });
const lt = (over: Partial<LargeTrade> = {}): LargeTrade => ({ id: 10, ts: Date.now(), price: 100, qty: 1, side: "buy", usd: 5e5, kind: "executed", ...over });
const feed = (items: LargeTrade[]) => ({ ...ltNew("BTCUSDT", Date.now() - 1000), floorId: 0, items });

beforeEach(() => {
  current = null; syncRaf(); resetStore(); chart = fakeChart(); series = fakeSeries(); ctx = installCanvas(); sizeAll(800, 600);
  useSettings.getState().resetAll();
  chart.ts.timeToCoordinate.mockReturnValue(100);
  live.klines = [[0, 100, 101, 99, 100, 1, 1] as Kline]; live.precision = 2;
});

describe("SrOverlay painting", () => {
  it("draws nothing without a zones message", () => {
    mount(); expect(ctx.clearRect).toHaveBeenCalled(); expect(ctx.strokeRect).not.toHaveBeenCalled(); expect(ctx.fillRect).not.toHaveBeenCalled();
  });

  it("draws filled, outlined and labelled zones by kind, dashing invalidated ones", () => {
    useStore.setState({ zones: zoneMsg({ zones: [
      zone({ id: "s", kind: "S", score: 80 }), zone({ id: "r", kind: "R", score: 60, lo: 129, hi: 131, status: "invalidated", dist_pct: 10 }),
      zone({ id: "l", kind: "L", score: 40, lo: 60, hi: 70, dist_pct: -2 }), zone({ id: "m", kind: "M", score: 20, lo: 159, hi: 161 }),
    ], walls: [], trades: [] }) });
    set({ "ov.labelGap": 10 }); mount();
    expect(ctx.strokeRect).toHaveBeenCalledTimes(4);
    expect(texts()).toEqual(expect.arrayContaining(["S 80", "R 60 ⚠", "L 40", "M 20"]));
    expect(JSON.stringify(ctx.setLineDash.mock.calls)).toContain("[4,3]");
  });

  it("skips zones the axis cannot place or that are off-screen, and honours the fill/label settings", () => {
    useStore.setState({ zones: zoneMsg({ zones: [zone()], walls: [], trades: [] }) });
    series.priceToCoordinate.mockReturnValue(null as never); mount(); expect(ctx.strokeRect).not.toHaveBeenCalled();
    series.priceToCoordinate.mockReturnValue(9999); mount(); expect(ctx.strokeRect).not.toHaveBeenCalled();
    series.priceToCoordinate.mockReturnValue(-50); mount(); expect(ctx.strokeRect).not.toHaveBeenCalled();
    series.priceToCoordinate.mockImplementation((p: number) => 500 - p); set({ "sr.zoneFills": false, "sr.zoneLabels": false }); mount();
    expect(ctx.strokeRect).toHaveBeenCalled(); expect(ctx.fillRect).not.toHaveBeenCalled(); expect(ctx.fillText).not.toHaveBeenCalled();
  });

  it("starts a zone at the left edge when its creation time is off the time axis, and emphasises the selected zone", () => {
    useStore.setState({ zones: zoneMsg({ zones: [zone({ lo: 50, hi: 150 })], walls: [], trades: [] }), srSel: "z1" });
    chart.ts.timeToCoordinate.mockReturnValue(null as never); mount();
    expect(ctx.strokeRect.mock.calls[0][0]).toBe(0.5); expect(ctx.lineWidth).toBe(1.5);
  });

  it("draws wall lines with labels, hiding walls that are too small, too far or unplaceable", () => {
    const walls = [{ side: "bid" as const, lo: 90, hi: 91, usd: 2e6, persist_ms: 120_000 }, { side: "ask" as const, lo: 110, hi: 110, usd: 5e5, persist_ms: 60_000 }];
    set({ "liqty.maxDistPct": 20, "ov.labelGap": 10 });
    useStore.setState({ zones: zoneMsg({ zones: [], walls, trades: [] }) });
    mount(); expect(texts()).toEqual(expect.arrayContaining(["bid $2.0M 2m", "ask $500K 1m"])); expect(ctx.lineTo).toHaveBeenCalledWith(750, expect.any(Number));
    ctx.fillText.mockClear(); set({ "liqty.minWallUsd": 1e6 }); mount(); expect(texts()).toEqual(["bid $2.0M 2m"]);
    set({ "liqty.minWallUsd": 0, "liqty.maxDistPct": 0.5 }); ctx.fillText.mockClear(); live.klines = [[0, 100, 101, 99, 200, 1, 1] as Kline]; mount(); expect(ctx.fillText).not.toHaveBeenCalled();
    set({ "liqty.maxDistPct": 20 }); live.klines = []; series.priceToCoordinate.mockReturnValue(null as never); mount(); expect(ctx.fillText).not.toHaveBeenCalled();
    series.priceToCoordinate.mockImplementation((p: number) => 500 - p); set({ "sr.wallLabels": false }); ctx.fillText.mockClear(); mount(); expect(ctx.fillText).not.toHaveBeenCalled(); expect(ctx.stroke).toHaveBeenCalled();
  });

  it("hides crowded labels beyond the limit and says how many", () => {
    const zones = Array.from({ length: 3 }, (_, i) => zone({ id: `z${i}`, score: 50 + i, lo: 99 + i * 0.1, hi: 100 + i * 0.1, kind: "L" }));
    useStore.setState({ zones: zoneMsg({ zones, walls: [], trades: [] }) }); set({ "ov.maxLabels": 1 }); mount();
    expect(texts().some((t) => /^\+\d+ labels hidden/.test(t))).toBe(true);
  });

  it("draws live large-trade markers filled, historical ones hollow, per the large-trades mode", () => {
    useStore.setState({ zones: zoneMsg({ zones: [], walls: [], trades: [{ ts: 1_000, price: 100, usd: 1e5, side: "sell" }, { ts: Date.now() + 5_000, price: 100, usd: 1e5, side: "buy" }] }),
      srOverlays: { zones: true, walls: true, trades: true }, ltFeed: feed([lt({ side: "buy" }), lt({ id: 11, side: "sell", usd: 1e9 })]) });
    mount(); expect(ctx.fill).toHaveBeenCalledTimes(2); expect(ctx.stroke).not.toHaveBeenCalled(); // live mode: live feed only
    set({ "lt.markerHist": true }); ctx.fill.mockClear(); ctx.stroke.mockClear(); mount();
    expect(ctx.fill).toHaveBeenCalledTimes(2); expect(ctx.stroke).toHaveBeenCalledTimes(1); // + the one pre-activation history trade, hollow (the later one is not "before activation")
    useStore.setState({ ltMode: "historical" }); ctx.fill.mockClear(); ctx.stroke.mockClear(); mount(); expect(ctx.stroke).toHaveBeenCalledTimes(2); expect(ctx.fill).not.toHaveBeenCalled();
  });

  it("skips markers off the axis, off the plot or without a price", () => {
    useStore.setState({ zones: zoneMsg({ zones: [], walls: [], trades: [] }), srOverlays: { zones: true, walls: true, trades: true }, ltFeed: feed([lt()]) });
    chart.ts.timeToCoordinate.mockReturnValue(null as never); mount(); expect(ctx.fill).not.toHaveBeenCalled();
    chart.ts.timeToCoordinate.mockReturnValue(-5); mount(); expect(ctx.fill).not.toHaveBeenCalled();
    chart.ts.timeToCoordinate.mockReturnValue(790); mount(); expect(ctx.fill).not.toHaveBeenCalled();
    chart.ts.timeToCoordinate.mockReturnValue(100); series.priceToCoordinate.mockReturnValue(null as never); mount(); expect(ctx.fill).not.toHaveBeenCalled();
  });

  it("falls back to a 1x pixel ratio and a zero-width price scale, and ignores a frame that lands after unmount", () => {
    useStore.setState({ zones: zoneMsg({ zones: [zone()], walls: [], trades: [] }) });
    vi.stubGlobal("devicePixelRatio", 0); chart.right.width.mockReturnValue(0 as never); mount();
    expect(ctx.setTransform).toHaveBeenCalledWith(1, 0, 0, 1, 0, 0); expect(ctx.strokeRect).toHaveBeenCalled();
    ctx.strokeRect.mockClear(); const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { frames.push(cb); return frames.length; });
    mount().unmount(); frames.forEach((cb) => cb(0)); expect(ctx.strokeRect).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("repaints on range changes, wheel and pointer moves, and tears down its listeners", () => {
    useStore.setState({ zones: zoneMsg({ zones: [zone()], walls: [], trades: [] }) });
    const view = mount(), n = () => ctx.strokeRect.mock.calls.length, n0 = n();
    chart.ts.fireRange(); expect(n()).toBeGreaterThan(n0);
    const wrap = view.container.firstElementChild!, n1 = n();
    fireEvent.wheel(wrap); fireEvent.pointerMove(wrap); FakeResizeObserver.fireAll(); expect(n()).toBeGreaterThan(n1);
    view.unmount(); expect(chart.ts.rangeCbs.size).toBe(0); expect(chart.clicks.size).toBe(0); expect(chart.crosshair.size).toBe(0);
  });

  it("repaints when the store data changes", () => {
    const view = mount(); const n0 = ctx.strokeRect.mock.calls.length;
    act(() => useStore.setState({ zones: zoneMsg({ zones: [zone()], walls: [], trades: [] }) })); view.rerender(tree(1));
    expect(ctx.strokeRect.mock.calls.length).toBeGreaterThan(n0);
  });
});

describe("SrOverlay interaction", () => {
  const withZones = () => useStore.setState({ zones: zoneMsg({ zones: [zone({ id: "big", lo: 90, hi: 110, score: 30 }), zone({ id: "small", lo: 99, hi: 101, score: 70, dist_pct: -0.3 })], walls: [
    { side: "bid", lo: 95, hi: 96, usd: 3e6, persist_ms: 300_000 }, { side: "ask", lo: 105, hi: 105, usd: 1e6, persist_ms: 60_000 }], trades: [] }) });

  it("a click selects the smallest zone under the pointer and opens its details; clicking elsewhere closes them", () => {
    withZones(); mount();
    click(300, 100); expect(screen.queryByText("click to close")).toBeNull();
    click(300, 400); expect(useStore.getState().srSel).toBe("small");
    const pop = screen.getByTitle("click to close"); expect(pop.textContent).toContain("Support zone");
    click(300, 5000); expect(screen.queryByTitle("click to close")).toBeNull();
    click(300, 400); fireEvent.click(screen.getByTitle("click to close")); expect(screen.queryByTitle("click to close")).toBeNull();
    act(() => { [...chart.clicks].forEach((cb) => cb({})); }); // a click without a point is ignored
  });

  it("hovering a wall or marker shows its details, several together are separated and capped", () => {
    withZones(); useStore.setState({ srOverlays: { zones: true, walls: true, trades: true }, ltFeed: feed(Array.from({ length: 8 }, (_, i) => lt({ id: 100 + i, price: 100 }))) });
    mount();
    move({ x: 700, y: 395 }); expect(screen.getByText(/ASK wall 105/)).toBeTruthy(); expect(screen.getByText(/source: Binance L2 book/)).toBeTruthy();
    move({ x: 100, y: 400 }); expect(screen.getAllByText("—").length).toBe(5); expect(screen.getByText("+2 more")).toBeTruthy(); expect(screen.getAllByText(/LIVE · BUY aggressor/).length).toBe(6);
    move({ x: 10, y: 10 }); expect(screen.queryByText(/wall|LIVE/)).toBeNull();
    move({ x: 100, y: 400 }); move(undefined); expect(screen.queryByText(/LIVE/)).toBeNull();
  });

  it("labels historical markers and does not show the hover box while a zone popup is open", () => {
    useStore.setState({ zones: zoneMsg({ zones: [zone({ id: "small", lo: 99, hi: 101 })], walls: [], trades: [{ ts: 1_000, price: 100, usd: 1e5, side: "sell" }] }), ltMode: "historical", srOverlays: { zones: true, walls: true, trades: true } });
    mount(); move({ x: 100, y: 400 }); expect(screen.getByText(/HISTORICAL · SELL/)).toBeTruthy(); expect(screen.getByText(/already executed before activation/)).toBeTruthy();
    click(300, 400); expect(screen.queryByText(/HISTORICAL · SELL/)).toBeNull();
  });
});
