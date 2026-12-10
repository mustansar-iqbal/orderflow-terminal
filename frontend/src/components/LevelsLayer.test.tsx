// @vitest-environment jsdom
import { act, render } from "@testing-library/react";
import type { IChartApi, ISeriesApi } from "lightweight-charts";
import { beforeEach, describe, expect, it } from "vitest";
import { fakeChart, fakeSeries, syncRaf, type FakeChart, type FakeSeries } from "../../test/chart";
import { installCanvas, sizeAll, type Ctx } from "../../test/dom";
import { resetStore } from "../../test/fixtures";
import { useSettings } from "../lib/settings/store";
import { live, useStore, type Kline } from "../store";
import LevelsLayer from "./LevelsLayer";

const DAY = 86_400_000, HOUR = 3_600_000, START = Date.UTC(2024, 0, 1); // Monday
/** Ten days (minus a few hours) of hourly candles from Monday 2024-01-01 00:00 UTC: every level window starts inside the loaded history. */
const hourly = (n = 236): Kline[] => Array.from({ length: n }, (_, i) => { const o = 100 + (i % 24), c = o + 0.5; return [START + i * HOUR, o, o + 2, o - 2, c, 10, 5] as Kline; });

let chart: FakeChart, series: FakeSeries, ctx: Ctx;
const mount = (rev = 0) => render(<LevelsLayer chart={chart as unknown as IChartApi} series={series as unknown as ISeriesApi<"Candlestick">} rev={rev} />);
const set = (v: Record<string, unknown>) => act(() => { Object.entries(v).forEach(([k, x]) => useSettings.getState().set(k, x)); });
const texts = () => ctx.fillText.mock.calls.map((c) => String(c[0]));
const dashes = () => ctx.setLineDash.mock.calls.map((c) => JSON.stringify(c[0]));

beforeEach(() => {
  syncRaf(); resetStore(); chart = fakeChart(); series = fakeSeries(); ctx = installCanvas(); sizeAll(800, 600);
  useSettings.getState().resetAll();
  live.klines = hourly(); live.precision = 2; useStore.setState({ interval: "1h" });
});

describe("LevelsLayer", () => {
  it("draws nothing when there are no candles or no level is switched on", () => {
    mount(); expect(ctx.stroke).not.toHaveBeenCalled();
    live.klines = []; set({ "lv.pd": true }); mount(); expect(ctx.stroke).not.toHaveBeenCalled();
  });

  it("draws labelled previous-day/week, session, IB and OR levels with their own dash style", () => {
    set({ "lv.pd": true, "lv.pw": true, "lv.sess": true, "lv.ib": true, "lv.or": true });
    mount();
    const t = texts();
    for (const l of ["PD H", "PD L", "PW H", "PW L", "Sess H", "IB H", "OR L"]) expect(t.some((x) => x.startsWith(`${l} `))).toBe(true);
    expect(t.find((x) => x.startsWith("PD H"))).toMatch(/^PD H \d+\.\d{2}$/);
    expect(t.some((x) => x.endsWith(" …"))).toBe(true); // the current session is still forming
    expect(dashes()).toEqual(expect.arrayContaining(["[]", "[6,3]", "[2,3]"]));
    expect(ctx.moveTo).toHaveBeenCalled(); expect(ctx.lineTo).toHaveBeenCalledWith(750, expect.any(Number)); // right edge = plot width (axis excluded)
  });

  it("omits labels when switched off and skips levels the price axis cannot place or that are off-screen", () => {
    set({ "lv.pd": true, "lv.labels": false }); mount(); expect(ctx.stroke).toHaveBeenCalled(); expect(ctx.fillText).not.toHaveBeenCalled();
    ctx.stroke.mockClear(); series.priceToCoordinate.mockReturnValue(null as never); mount(); expect(ctx.stroke).not.toHaveBeenCalled();
    series.priceToCoordinate.mockReturnValue(-5); mount(); expect(ctx.stroke).not.toHaveBeenCalled();
    series.priceToCoordinate.mockReturnValue(9999); mount(); expect(ctx.stroke).not.toHaveBeenCalled();
  });

  it("starts a level at the left edge when its start is off the time axis", () => {
    set({ "lv.pd": true }); chart.ts.logicalToCoordinate.mockReturnValue(null as never); mount();
    expect(ctx.moveTo.mock.calls[0][0]).toBe(0);
  });

  it("draws the anchored VWAP polyline (skipping unplaceable points) and its label", () => {
    set({ "lv.avwap": true, "lv.avwapFrom": START + 2 * DAY });
    series.priceToCoordinate.mockImplementation((p: number) => (p < 103 ? null : 500 - p));
    mount();
    expect(ctx.lineTo).toHaveBeenCalled(); expect(texts().some((x) => x.startsWith("AVWAP "))).toBe(true);
  });

  it("skips VWAP points before the anchor and unplaceable x, and its label when the last value is off-screen or labels are off", () => {
    set({ "lv.avwap": true, "lv.avwapFrom": START + 2 * DAY });
    chart.ts.logicalToCoordinate.mockImplementation((i: number) => (i % 2 ? null : i * 10)); mount();
    expect(ctx.moveTo).toHaveBeenCalled();
    ctx.fillText.mockClear(); series.priceToCoordinate.mockReturnValue(-1); mount(); expect(texts().some((x) => x.startsWith("AVWAP"))).toBe(false);
    series.priceToCoordinate.mockImplementation((p: number) => 500 - p); set({ "lv.labels": false }); mount(); expect(texts()).toEqual([]);
  });

  it("an anchor after the last candle yields no line and no label", () => {
    set({ "lv.avwap": true, "lv.avwapFrom": START + 30 * DAY }); mount();
    expect(ctx.lineTo).not.toHaveBeenCalled(); expect(ctx.fillText).not.toHaveBeenCalled();
  });

  it("ignores VWAP while no anchor has been set", () => {
    set({ "lv.avwap": true }); mount(); expect(ctx.stroke).not.toHaveBeenCalled();
  });

  it("repaints when a setting changes", () => {
    const view = mount(); expect(ctx.stroke).not.toHaveBeenCalled();
    set({ "lv.pd": true }); view.rerender(<LevelsLayer chart={chart as unknown as IChartApi} series={series as unknown as ISeriesApi<"Candlestick">} rev={1} />);
    expect(ctx.stroke).toHaveBeenCalled();
  });
});
