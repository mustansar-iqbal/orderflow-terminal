// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import "../../test/dom";
import { resetStore } from "../../test/fixtures";
import { ltIngest, ltNew, ltPause, ltRearm } from "../lib/largeFeed";
import { useSettings } from "../lib/settings/store";
import { live, useStore, type LargeTrade, type Stats } from "../store";
import { LargeTrades, TapePanel } from "./Feeds";

beforeEach(() => { resetStore(); useSettings.getState().resetAll(); });

describe("TapePanel", () => {
  it("shows dashes without stats/mark", () => {
    const { container } = render(<TapePanel />);
    expect(container.textContent).toContain("Speed of Tape (5s window)"); expect(container.textContent).toContain("trades/s—"); expect(container.textContent).toContain("mark—last − mark—funding—");
  });
  it("formats stats, mark, last-mark and funding with the live precision", () => {
    const stats: Stats = { trades_per_s: 12.34, vol_per_s: 1.23456, buy_per_s: 2, sell_per_s: 3, delta_per_s: -1, delta_accel: 0.5, window_s: 10 };
    live.precision = 2;
    useStore.setState({ stats, mark: { mark: 100.123, index: 100, funding: 0.0001, next_funding: 0 }, lastPrice: 101 });
    const { container } = render(<TapePanel />);
    const t = container.textContent!;
    expect(t).toContain("(10s window)"); expect(t).toContain("trades/s12.3"); expect(t).toContain("vol/s1.235"); expect(t).toContain("mark100.12"); expect(t).toContain("last − mark0.88"); expect(t).toContain("funding0.0100%");
    act(() => useStore.setState({ lastPrice: null })); expect(container.textContent).toContain("last − mark—");
  });
});

const trade = (id: number, side: "buy" | "sell", usd: number, over: Partial<LargeTrade> = {}): LargeTrade => ({ id, ts: Date.now(), price: 100 + id, qty: 1.5, side, usd, kind: "executed", ...over });

describe("LargeTrades", () => {
  it("live: waiting message, 'LIVE ONLY' banner, rows newest-first, filter by min USD and sides", () => {
    const f = ltRearm(ltNew("BTCUSDT", Date.now()), 0, Date.now());
    useStore.setState({ ltFeed: ltIngest(f, [trade(1, "buy", 2e6), trade(2, "sell", 5e5)], { max: 50, retentionMs: 3_600_000 }) });
    const { container, rerender } = render(<LargeTrades />);
    expect(container.textContent).toContain("LIVE ONLY"); expect(container.textContent).toContain("$2.00M"); expect(container.textContent).toContain("$500k"); expect(container.textContent).toContain("2 shown");
    act(() => useSettings.getState().set("lt.minUsd", 1e6)); expect(container.textContent).toContain("1 shown"); expect(container.textContent).not.toContain("$500k");
    act(() => useSettings.getState().set("lt.sides", ["sell"])); expect(container.textContent).toContain("Waiting for new executions…");
    rerender(<LargeTrades />);
  });
  it("live empty feed explains that nothing before activation is shown", () => {
    render(<LargeTrades />);
    expect(screen.getByText(/Waiting for new executions/).textContent).toContain("live only");
  });
  it("pause / resume / clear update the shared feed; paused shows missed count; notices (last 2) and disconnect warning render", () => {
    const f = ltRearm(ltNew("BTCUSDT", Date.now()), 0, Date.now(), "re-armed");
    useStore.setState({ ltFeed: ltIngest(f, [trade(1, "buy", 2e6)], { max: 50, retentionMs: 3_600_000 }), ws: "closed" });
    live.lastAggId = 10;
    render(<LargeTrades />);
    expect(screen.getByText(/Disconnected · live events are being missed/)).toBeTruthy(); expect(screen.getByText(/re-armed/)).toBeTruthy();
    fireEvent.click(screen.getByText("Pause")); expect(useStore.getState().ltFeed.paused).toBe(true); expect(screen.getByText(/PAUSED/)).toBeTruthy();
    act(() => useStore.setState({ ltFeed: { ...ltPause(useStore.getState().ltFeed), skipped: 3 } })); expect(screen.getByText(/3 missed while paused/)).toBeTruthy();
    fireEvent.click(screen.getByText("Resume (from now)")); expect(useStore.getState().ltFeed.paused).toBe(false); expect(useStore.getState().ltFeed.floorId).toBe(10);
    fireEvent.click(screen.getByText("Clear")); expect(useStore.getState().ltFeed.items).toHaveLength(0);
  });
  it("historical mode lists the backend cache oldest-last, dimmed and flagged, with its own empty message", () => {
    useStore.setState({ ltMode: "historical", largeTrades: [trade(1, "buy", 2e6, { kind: undefined }), trade(2, "sell", 3e6, { kind: undefined })] });
    const { container } = render(<LargeTrades />);
    expect(screen.getByText(/HISTORICAL · already executed · not live/)).toBeTruthy(); expect(container.querySelectorAll(".opacity-60")).toHaveLength(2);
    const rows = [...container.querySelectorAll(".opacity-60")].map((r) => r.textContent); expect(rows[0]).toContain("SELL"); expect(rows[1]).toContain("BUY");
    act(() => useStore.setState({ largeTrades: [] })); expect(screen.getByText(/no historical large trades recorded/)).toBeTruthy();
    fireEvent.click(screen.getByText("Live")); expect(useStore.getState().ltMode).toBe("live");
    fireEvent.click(screen.getByText("Historical")); expect(useStore.getState().ltMode).toBe("historical");
  });
});
