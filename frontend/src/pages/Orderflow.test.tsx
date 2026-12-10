// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeStatus, resetStore } from "../../test/fixtures";
import "../../test/dom";
import { live, useStore, type Kline } from "../store";
import { subscribe } from "../ws";
import Orderflow from "./Orderflow";

vi.mock("../ws", () => ({ subscribe: vi.fn() }));
vi.mock("../components/FootprintCanvas", () => ({ default: () => <div>footprint-canvas</div> }));
vi.mock("../components/OrderFlowTable", () => ({ default: () => <div>orderflow-table</div> }));

const T = 1_700_000_000_000;
const kline = (t: number) => [t, 1, 2, 0, 1, 1, 1] as Kline;
const stat = (label: string) => screen.getByText(label).parentElement!.textContent!.slice(label.length);
const badges = () => ["full", "partial", "no trades"].map((k) => screen.getByText(new RegExp(`^${k} \\d+$`)).textContent);

beforeEach(() => { resetStore(); vi.mocked(subscribe).mockClear(); });

describe("Orderflow page", () => {
  it("hosts the footprint and the per-candle table under a header for the symbol", () => {
    useStore.setState({ symbol: "ETHUSDT" }); render(<Orderflow />);
    expect(screen.getByRole("heading").textContent).toBe("Orderflow / Footprint · ETHUSDT");
    expect(screen.getByText("footprint-canvas")).toBeTruthy(); expect(screen.getByText("orderflow-table")).toBeTruthy();
  });

  it("re-subscribes with the chosen timeframe or grouping, keeping the other", () => {
    useStore.setState({ symbol: "BTCUSDT", interval: "1m", group: 5 }); render(<Orderflow />);
    fireEvent.change(screen.getByLabelText(/Timeframe/), { target: { value: "15m" } }); expect(subscribe).toHaveBeenLastCalledWith("BTCUSDT", "15m", 5);
    fireEvent.change(screen.getByLabelText(/Group/), { target: { value: "20" } }); expect(subscribe).toHaveBeenLastCalledWith("BTCUSDT", "1m", 20);
    expect((screen.getByLabelText(/Timeframe/) as HTMLSelectElement).value).toBe("1m"); expect((screen.getByLabelText(/Group/) as HTMLSelectElement).value).toBe("5");
  });

  it("classifies each loaded candle as fully covered, partial or without trades, and recounts on a new revision", () => {
    live.klines = [kline(T), kline(T + 60_000), kline(T + 120_000)]; live.coverageStart = T + 60_000; live.fp = new Map([[T, { t: T, levels: new Map(), ohlc: null } as never], [T + 60_000, {} as never]]);
    useStore.setState({ snapshotReady: true }); render(<Orderflow />);
    expect(badges()).toEqual(["full 1", "partial 1", "no trades 1"]); expect(screen.getByText("of 3 loaded candles")).toBeTruthy(); expect(stat("Candles with trades")).toBe("2");
    live.klines = [...live.klines, kline(T + 180_000)]; live.fp.set(T + 180_000, {} as never); act(() => useStore.setState({ rev: 1 }));
    expect(badges()).toEqual(["full 2", "partial 1", "no trades 1"]);
  });

  it("explains partial and missing candles, an unknown coverage start, gaps and short higher-timeframe candles", () => {
    live.klines = [kline(T)]; live.coverageStart = null;
    useStore.setState({ snapshotReady: true, interval: "5m", footprintGaps: 2, partialKlines: [1, 2], status: makeStatus({ metrics: { ...makeStatus().metrics, gaps: 3, duplicates: 4 } }) }); render(<Orderflow />);
    expect(screen.getByText(/Trade coverage start is unknown/)).toBeTruthy(); expect(screen.getByText(/Footprint cells exist only for trades/)).toBeTruthy();
    expect(screen.getByText("Missing-trade gaps detected: footprint 2, backend session 3 (aggTrade ids skipped). Affected candles may under-report volume.")).toBeTruthy();
    expect(screen.getByText("2 5m candle(s) were built from fewer 1m candles than required (a source minute is missing).")).toBeTruthy();
    expect(stat("Coverage start")).toBe("unknown"); expect(stat("Trade gaps (session)")).toBe("3"); expect(stat("Duplicates ignored")).toBe("4"); expect(stat("History / backfill")).toBe("ok / ok");
  });

  it("flags backend-only gaps and shows the coverage start in UTC", () => {
    live.klines = [kline(T)]; live.coverageStart = T; live.fp = new Map([[T, {} as never]]);
    useStore.setState({ status: makeStatus({ metrics: { ...makeStatus().metrics, gaps: 1 } }) }); render(<Orderflow />);
    expect(screen.getByText(/footprint 0, backend session 1/)).toBeTruthy(); expect(stat("Coverage start")).toBe("11-14 22:13Z");
  });

  it("reports footprint gaps as 0 backend gaps before any status arrives", () => {
    useStore.setState({ footprintGaps: 1, status: null }); render(<Orderflow />);
    expect(screen.getByText(/footprint 1, backend session 0/)).toBeTruthy();
  });

  it("stays quiet and shows dashes with full coverage and no status yet", () => {
    live.klines = [kline(T)]; live.coverageStart = T; live.fp = new Map([[T, {} as never]]); useStore.setState({ snapshotReady: true, status: null }); render(<Orderflow />);
    expect(screen.queryByRole("status")).toBeNull();
    expect(stat("Trade gaps (session)")).toBe("—"); expect(stat("Duplicates ignored")).toBe("—"); expect(stat("History / backfill")).toBe("—");
  });

  it("does not warn about an unknown coverage start before the first snapshot", () => {
    live.coverageStart = null; useStore.setState({ snapshotReady: false }); render(<Orderflow />);
    expect(screen.queryByText(/Trade coverage start is unknown/)).toBeNull();
  });
});
