// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import type { ISeriesApi, ISeriesPrimitive, ISeriesPrimitiveAxisView } from "lightweight-charts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeSeries, type FakeSeries } from "../../test/chart";
import { resetStore } from "../../test/fixtures";
import { useSettings } from "../lib/settings/store";
import { live, useStore, type Kline } from "../store";
import CandleTimer, { fmtRemain } from "./CandleTimer";

const OPEN = Date.UTC(2024, 0, 1);
let series: FakeSeries, requestUpdate: ReturnType<typeof vi.fn>;
const mount = () => render(<CandleTimer series={series as unknown as ISeriesApi<"Candlestick">} rev={0} />);
/** The axis label the chart would draw: attaches like the library does and hands back the single price-axis view. */
const view = (): ISeriesPrimitiveAxisView => {
  const prim = series.attachPrimitive.mock.calls[0][0] as ISeriesPrimitive; prim.attached?.({ requestUpdate } as never);
  return prim.priceAxisViews!()[0];
};

beforeEach(() => {
  vi.useFakeTimers(); resetStore(); useSettings.getState().resetAll(); series = fakeSeries(); requestUpdate = vi.fn();
  live.klines = [[OPEN, 100, 101, 99, 100.5, 1, 1] as Kline]; useStore.setState({ interval: "1m" });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("fmtRemain", () => {
  it("formats mm:ss under an hour, h:mm:ss above, and clamps at zero", () => {
    expect(fmtRemain(59_001)).toBe("01:00"); expect(fmtRemain(5_000)).toBe("00:05"); expect(fmtRemain(3_600_000)).toBe("1:00:00");
    expect(fmtRemain(14_399_000)).toBe("3:59:59"); expect(fmtRemain(-5)).toBe("00:00");
  });
});

describe("CandleTimer", () => {
  it("is a neutral price-axis label counting down to the candle close, right under the last price", () => {
    vi.setSystemTime(OPEN + 15_000); mount(); const v = view();
    expect(v.text()).toBe("00:45"); expect(v.fixedCoordinate!()).toBe(500 - 100.5 + 19); expect(v.coordinate()).toBeLessThan(0);
    expect(v.textColor()).toBe("#ffffff"); expect(v.backColor()).toBe("#475569"); expect(v.tickVisible!()).toBe(false); expect(v.visible!()).toBe(true);
    vi.setSystemTime(OPEN + 16_000); expect(v.text()).toBe("00:44");
  });

  it("asks the chart to redraw every second and on interval / setting changes", () => {
    mount(); view(); requestUpdate.mockClear(); act(() => { vi.advanceTimersByTime(1000); }); expect(requestUpdate).toHaveBeenCalled();
    requestUpdate.mockClear(); act(() => useSettings.getState().set("chart.candleTimer", false)); expect(requestUpdate).toHaveBeenCalled();
  });

  it("is hidden when switched off, without candles, with an unknown interval, or when the price is off the scale", () => {
    mount(); const v = view();
    useSettings.getState().set("chart.candleTimer", false); expect(v.visible!()).toBe(false); useSettings.getState().set("chart.candleTimer", true);
    useStore.setState({ interval: "7m" }); expect(v.visible!()).toBe(false); useStore.setState({ interval: "1m" });
    series.priceToCoordinate.mockReturnValueOnce(null); expect(v.visible!()).toBe(false);
    series.priceToCoordinate.mockReturnValueOnce(null); expect(v.fixedCoordinate!()).toBe(19);
    live.klines = []; expect(v.visible!()).toBe(false); expect(v.text()).toBe(""); expect(v.fixedCoordinate!()).toBe(19);
  });

  it("detaches on unmount", () => {
    const view = mount(); view.unmount(); expect(series.detachPrimitive).toHaveBeenCalledWith(series.attachPrimitive.mock.calls[0][0]);
  });
});
