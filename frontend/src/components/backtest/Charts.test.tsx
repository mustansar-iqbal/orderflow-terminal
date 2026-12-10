// @vitest-environment jsdom
import { act, render, screen } from "@testing-library/react";
import { createChart } from "lightweight-charts";
import { beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { fakeChart, type FakeChart } from "../../../test/chart";
import { runResult, trade } from "../../../test/backtest";
import "../../../test/dom";
import { api } from "../../lib/backtest/api";
import { useSettings } from "../../lib/settings/store";
import { Bars, LineChart, TradeChart } from "./Charts";

vi.mock("lightweight-charts", () => ({ createChart: vi.fn() }));

const T0 = 1_700_000_000_000;
const rows = [[T0, 100, 102, 99, 101, 5], [T0 + 60_000, 101, 103, 100, 102, 6]];

describe("LineChart", () => {
  it("explains itself when there are fewer than two points", () => {
    render(<LineChart t={[T0]} y={[1]} />);
    expect(screen.getByRole("status").textContent).toBe("Not enough points.");
  });

  it("plots the polyline with its range labels, unit and date span", () => {
    const { container } = render(<LineChart t={[T0, T0 + 86_400_000]} y={[1000, 1010]} unit="$" />);
    expect(container.querySelector("polyline")!.getAttribute("points")!.split(" ")).toHaveLength(2);
    expect(container.querySelector("line")).toBeNull(); expect(container.querySelector("polygon")).toBeNull();
    expect(container.textContent).toContain("1010.00$"); expect(container.textContent).toContain("1000.00$");
    expect(container.textContent).toContain("11-14"); expect(container.textContent).toContain("11-15");
  });

  it("draws a dashed baseline and a filled area, stretching the range to include the baseline", () => {
    const { container } = render(<LineChart t={[T0, T0 + 1000]} y={[2, 3]} baseline={0} area color="#f00" />);
    expect(container.querySelector("line")).not.toBeNull();
    expect(container.querySelector("polygon")!.getAttribute("fill")).toBe("#f00");
    expect(container.textContent).toContain("0.00");
  });

  it("survives a flat series (zero span)", () => {
    const { container } = render(<LineChart t={[T0, T0 + 1000]} y={[5, 5]} />);
    expect(container.querySelector("polyline")!.getAttribute("points")).not.toContain("NaN");
  });
});

describe("Bars", () => {
  it("shows an empty state without items", () => {
    render(<Bars items={[]} />);
    expect(screen.getByRole("status").textContent).toBe("No data.");
  });

  it("colours bars by sign, titles them with the value and labels every bar when few", () => {
    const { container } = render(<Bars items={[{ label: "a", value: 2 }, { label: "b", value: -1 }, { label: "c", value: 0 }]} unit="$" />);
    const rects = [...container.querySelectorAll("rect")];
    expect(rects.map((r) => r.getAttribute("fill"))).toEqual(["#26a69a", "#ef5350", "#26a69a"]);
    expect(rects[0].textContent).toBe("a: 2.00$"); expect(rects[2].getAttribute("height")).toBe("0.5"); // a zero bar stays visible
    expect([...container.querySelectorAll("span")].map((s) => s.textContent)).toEqual(["a", "b", "c"]);
  });

  it("only labels the first and last bar when there are many", () => {
    const items = Array.from({ length: 20 }, (_, i) => ({ label: `m${i}`, value: i }));
    const { container } = render(<Bars items={items} />);
    expect([...container.querySelectorAll("span")].map((s) => s.textContent)).toEqual(["m0", "m19"]);
  });
});

describe("TradeChart", () => {
  let chart: FakeChart;
  let candles: MockInstance<typeof api.candles>;
  const run = runResult();
  const mount = async (props: Partial<Parameters<typeof TradeChart>[0]> = {}, r = run) => {
    const view = render(<TradeChart run={r} selected={null} trades={r.trades} {...props} />);
    await act(async () => {});
    return view;
  };
  const rerender = async (view: ReturnType<typeof render>, props: Partial<Parameters<typeof TradeChart>[0]>, r = run) => {
    view.rerender(<TradeChart run={r} selected={null} trades={r.trades} {...props} />);
    await act(async () => {});
  };
  const series = () => chart.series[0];
  const longRun = runResult({ start: 0, end: 1e12 }); // far longer than the initial 90k-candle window

  beforeEach(() => {
    chart = fakeChart();
    vi.mocked(createChart).mockReturnValue(chart as never);
    candles = vi.spyOn(api, "candles").mockResolvedValue(rows);
    useSettings.getState().resetAll();
  });

  it("creates the chart, loads the run's candles, fits them and removes the chart on unmount", async () => {
    const view = await mount();
    expect(candles).toHaveBeenCalledWith("BTCUSDT", "1m", run.start, run.end + 1);
    expect(series().setData).toHaveBeenCalledWith([{ time: T0 / 1000, open: 100, high: 102, low: 99, close: 101 }, { time: T0 / 1000 + 60, open: 101, high: 103, low: 100, close: 102 }]);
    expect(chart.ts.fitContent).toHaveBeenCalled();
    expect(screen.queryByText("Loading candles…")).toBeNull();
    view.unmount(); expect(chart.remove).toHaveBeenCalled();
  });

  it("shows a loading state until the candles arrive", async () => {
    let done!: (r: number[][]) => void; candles.mockReturnValue(new Promise((res) => { done = res; }));
    await mount(); expect(screen.getByText("Loading candles…")).toBeTruthy();
    await act(async () => { done(rows); }); expect(screen.queryByText("Loading candles…")).toBeNull();
  });

  it("reports a failed candle request", async () => {
    candles.mockRejectedValue(new Error("boom"));
    await mount();
    expect(screen.getByRole("alert").textContent).toBe("Candles unavailable: boom");
    expect(series().setData).not.toHaveBeenCalled(); expect(screen.queryByText("Loading candles…")).toBeNull();
  });

  it("ignores a response, or an error, that lands after the chart is gone", async () => {
    let done!: (r: number[][]) => void; candles.mockReturnValueOnce(new Promise((res) => { done = res; }));
    (await mount()).unmount(); const s = series();
    await act(async () => { done(rows); }); expect(s.setData).not.toHaveBeenCalled();
    let fail!: (e: Error) => void; candles.mockReturnValueOnce(new Promise((_, rej) => { fail = rej; }));
    (await mount()).unmount(); await act(async () => { fail(new Error("late")); });
  });

  it("falls back to 5m candles for an unknown interval and tolerates a chart without a series", async () => {
    chart.addCandlestickSeries.mockReturnValue(undefined as never);
    await mount({ selected: trade() }, runResult({ interval: "7x" }));
    expect(candles).toHaveBeenCalledWith("BTCUSDT", "7x", expect.any(Number), expect.any(Number));
    expect(chart.ts.fitContent).not.toHaveBeenCalled();
  });

  it("marks every entry and exit inside the window, in time order, coloured by side and result", async () => {
    const outside = trade({ id: 9, entry_t: run.start - 1000, exit_t: run.start + 1000 });
    await mount({ trades: [run.trades[1], run.trades[0], outside] });
    const markers = series().setMarkers.mock.calls.at(-1)![0] as { time: number; position: string; shape: string; color: string; text: string }[];
    expect(markers.map((m) => m.text)).toEqual(["#1", "tp", "#2", "sl"]);
    expect(markers.map((m) => m.time)).toEqual([...markers.map((m) => m.time)].sort((a, b) => a - b));
    expect(markers[0]).toMatchObject({ position: "belowBar", shape: "arrowUp", color: "#26a69a" }); expect(markers[1]).toMatchObject({ position: "aboveBar", shape: "circle", color: "#26a69a" });
    expect(markers[2]).toMatchObject({ position: "aboveBar", shape: "arrowDown", color: "#ef5350" }); expect(markers[3]).toMatchObject({ position: "belowBar", shape: "circle", color: "#ef5350" });
  });

  it("draws entry / stop / target lines for the selected trade and zooms to it", async () => {
    const view = await mount({ selected: run.trades[0] });
    expect(series().lines.map((l) => l.opts.title)).toEqual(["entry", "SL", "TP"]);
    expect(series().createPriceLine).toHaveBeenCalledWith(expect.objectContaining({ price: 100, title: "entry" }));
    const sel = run.trades[0], pad = Math.max(40 * 60_000, (sel.exit_t - sel.entry_t) * 2);
    expect(chart.ts.setVisibleRange).toHaveBeenCalledWith({ from: (sel.entry_t - pad) / 1000, to: (sel.exit_t + pad) / 1000 });
    await rerender(view, { selected: run.trades[1] }); // no take-profit: only entry and stop; the old lines go first
    expect(series().removePriceLine).toHaveBeenCalledTimes(3); expect(series().createPriceLine).toHaveBeenCalledTimes(5);
    await rerender(view, { selected: null }); expect(series().removePriceLine).toHaveBeenCalledTimes(5);
  });

  it("fits all content when the zoom range is rejected", async () => {
    chart.ts.setVisibleRange.mockImplementation(() => { throw new Error("no data"); });
    await mount({ selected: run.trades[0] }); expect(chart.ts.fitContent).toHaveBeenCalledTimes(2);
  });

  it("draws no lines without candles", async () => {
    candles.mockResolvedValue([]);
    await mount({ selected: run.trades[0] }); expect(series().createPriceLine).not.toHaveBeenCalled();
  });

  it("starts at the most recent window of a long run", async () => {
    await mount({}, longRun);
    expect(candles).toHaveBeenCalledWith("BTCUSDT", "1m", 1e12 - 90_000 * 60_000, 1e12 + 1);
  });

  it("loads a window around a selected trade that is before the loaded range", async () => {
    const early = trade({ entry_t: 5e11, exit_t: 5e11 + 600_000 });
    const view = await mount({}, longRun); candles.mockClear(); await rerender(view, { selected: early }, longRun);
    expect(candles).toHaveBeenCalledWith("BTCUSDT", "1m", 5e11 - 5_000 * 60_000, 5e11 + 600_000 + 5_000 * 60_000 + 1);
    expect(series().createPriceLine).toHaveBeenCalled();
  });

  it("loads a window for a trade that exits after the loaded range", async () => {
    const late = trade({ entry_t: 1e12 - 1000, exit_t: 1e12 + 5000 });
    const view = await mount({}, longRun); candles.mockClear(); await rerender(view, { selected: late }, longRun);
    expect(candles).toHaveBeenCalledWith("BTCUSDT", "1m", 1e12 - 1000 - 5_000 * 60_000, 1e12 + 1);
  });

  it("re-centres on the new run's window when the run changes", async () => {
    const view = await mount(); candles.mockClear();
    await rerender(view, {}, runResult({ id: "run2", start: 5, end: 10 * 60_000 }));
    expect(candles).toHaveBeenLastCalledWith("BTCUSDT", "1m", 5, 10 * 60_000 + 1);
  });

  it("re-applies the chart theme when the colours change", async () => {
    await mount(); expect(chart.applyOptions).not.toHaveBeenCalled();
    act(() => useSettings.getState().set("chart.bg", "#123456"));
    expect(chart.applyOptions).toHaveBeenCalledWith(expect.objectContaining({ layout: expect.objectContaining({ background: expect.anything() }) }));
  });
});
