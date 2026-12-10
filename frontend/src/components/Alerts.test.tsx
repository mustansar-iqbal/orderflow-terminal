// @vitest-environment jsdom
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../test/dom";
import { resetStore } from "../../test/fixtures";
import type { Liq } from "../lib/liq";
import type { Signal } from "../lib/orderflow";
import { useSettings } from "../lib/settings/store";
import { useStore } from "../store";
import Alerts from "./Alerts";

const h = vi.hoisted(() => ({ sigs: [] as Signal[] }));
vi.mock("../lib/useFlow", () => ({ useFlowSignals: () => h.sigs }));

const sig = (t: number, over: Partial<Signal> = {}): Signal => ({ kind: "bullDiv", i: 1, t, price: 100, status: "confirmed", detail: "", detectedAt: t, ...over });
const liq = (id: string, usd: number, over: Partial<Liq> = {}): Liq => ({ id, ts: 1, symbol: "BTCUSDT", side: "LONG", price: 50_000, qty: 1, usd, ev_ts: 1, recv: 1, src: "t", ...over });
const set = (k: string, v: unknown) => useSettings.getState().set(k, v);

beforeEach(() => { vi.useFakeTimers(); resetStore(); h.sigs = []; set("abs.alert", true); set("alert.kinds", ["toast"]); set("liq.alertUsd", 100_000); });
afterEach(() => vi.useRealTimers());

const rerenderWith = (r: ReturnType<typeof render>, sigs: Signal[]) => { h.sigs = sigs; r.rerender(<Alerts />); };

describe("flow signal alerts", () => {
  it("does not alert for signals already present at load, then alerts once for a NEW confirmed signal and expires the toast", () => {
    h.sigs = [sig(1)];
    const r = render(<Alerts />);
    expect(screen.queryAllByRole("status")).toHaveLength(0);
    rerenderWith(r, [sig(1), sig(2), sig(3, { status: "forming" as Signal["status"] })]);
    const toasts = screen.getAllByRole("status");
    expect(toasts).toHaveLength(1); expect(toasts[0].textContent).toContain("BTCUSDT 1m: Bullish CVD divergence @ 100 (confirmed)");
    rerenderWith(r, [sig(1), sig(2), sig(3, { status: "forming" as Signal["status"] })]); expect(screen.getAllByRole("status")).toHaveLength(1); // known id: no repeat
    act(() => { vi.advanceTimersByTime(8001); });
    expect(screen.queryAllByRole("status")).toHaveLength(0);
  });
  it("stays silent when the abs.alert setting is off", () => {
    set("abs.alert", false);
    const r = render(<Alerts />); rerenderWith(r, [sig(5)]);
    expect(screen.queryAllByRole("status")).toHaveLength(0);
  });
  it("a symbol/timeframe switch re-baselines instead of alerting about the new scope's history", () => {
    render(<Alerts />);
    h.sigs = [sig(9)]; // arrives together with the switch: it is the new scope's history
    act(() => useStore.setState({ symbol: "ETHUSDT" }));
    expect(screen.queryAllByRole("status")).toHaveLength(0);
  });
  it("keeps at most 5 toasts", () => {
    const r = render(<Alerts />);
    for (let i = 1; i <= 7; i++) rerenderWith(r, Array.from({ length: i }, (_, k) => sig(k + 1)));
    expect(screen.getAllByRole("status")).toHaveLength(5);
  });
  it("alert channels: no toast when only sound is selected; beep plays; a failing AudioContext is logged, not thrown", () => {
    const osc = { connect: vi.fn(), start: vi.fn(), stop: vi.fn(), frequency: { value: 0 }, onended: null as null | (() => void) }, close = vi.fn();
    const Ctx = vi.fn(() => ({ createOscillator: () => osc, destination: {}, currentTime: 1, close }));
    vi.stubGlobal("AudioContext", Ctx);
    set("alert.kinds", ["sound"]);
    const r = render(<Alerts />); rerenderWith(r, [sig(1)]);
    expect(screen.queryAllByRole("status")).toHaveLength(0); expect(osc.start).toHaveBeenCalled(); expect(osc.frequency.value).toBe(880);
    osc.onended!(); expect(close).toHaveBeenCalled();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal("AudioContext", vi.fn(() => { throw new Error("no audio"); }));
    rerenderWith(r, [sig(1), sig(2)]);
    expect(warn).toHaveBeenCalledWith("alert beep unavailable", expect.any(Error));
    set("alert.kinds", []); rerenderWith(r, [sig(1), sig(2), sig(3)]); expect(Ctx).toHaveBeenCalledTimes(1);
  });
});

describe("liquidation alerts", () => {
  it("alerts for a new large liquidation of the selected symbol only; baseline, small, other-symbol, duplicate and threshold-off events are silent", () => {
    useStore.setState({ liqs: [liq("old", 900_000)] });
    render(<Alerts />);
    expect(screen.queryAllByRole("status")).toHaveLength(0);
    act(() => useStore.setState({ liqs: [liq("old", 900_000), liq("small", 5_000), liq("eth", 900_000, { symbol: "ETHUSDT" }), liq("big", 250_000, { side: "SHORT" })] }));
    const t = screen.getAllByRole("status"); expect(t).toHaveLength(1); expect(t[0].textContent).toBe("BTCUSDT observed SHORT liquidation $250K @ 50000");
    act(() => useStore.setState({ liqs: [liq("big", 250_000)] })); expect(screen.getAllByRole("status")).toHaveLength(1);
    set("liq.alertUsd", 0);
    act(() => useStore.setState({ liqs: [liq("huge", 9e9)] })); expect(screen.getAllByRole("status")).toHaveLength(1);
  });
});
