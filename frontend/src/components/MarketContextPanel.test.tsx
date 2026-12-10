// @vitest-environment jsdom
import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../../test/dom";
import { klines, resetStore, zoneMsg } from "../../test/fixtures";
import type { Signal } from "../lib/orderflow";
import { useSettings } from "../lib/settings/store";
import { live, useStore } from "../store";
import MarketContextPanel from "./MarketContextPanel";

const h = vi.hoisted(() => ({ sigs: [] as Signal[] }));
vi.mock("../lib/useFlow", () => ({ useFlowSignals: () => h.sigs }));

beforeEach(() => { resetStore(); useSettings.getState().resetAll(); h.sigs = []; });

describe("MarketContextPanel", () => {
  it("says so when the calculation is switched off", () => {
    useSettings.getState().set("ctx.calc", false);
    render(<MarketContextPanel />);
    expect(screen.getByText(/switched off/)).toBeTruthy();
  });
  it("with no data every factor is excluded (grey ring) and the verdict is Insufficient data", () => {
    const { container } = render(<MarketContextPanel />);
    expect(screen.getByText("Insufficient data")).toBeTruthy(); expect(container.querySelectorAll("i.border-slate-600").length).toBeGreaterThan(0);
    expect(container.textContent).not.toContain("Latest flow signals");
  });
  it("with klines, a fresh book, zones and signals it explains each factor and lists the latest signals", () => {
    live.klines = klines(80);
    const sigs: Signal[] = ["bullDiv", "bearDiv", "buyAbsorb", "sellAbsorb"].map((kind, i) => ({ kind: kind as Signal["kind"], i, t: i, price: 100, status: "confirmed", detail: "", detectedAt: i }));
    h.sigs = sigs;
    useStore.setState({ book: { bids: [], asks: [], spread: 1, imbalance: 0.6, u: 1, resyncs: 0, gaps: 0, dups: 0, ts: Date.now(), tick: 0.1 }, zones: zoneMsg(), rev: 1 });
    const { container } = render(<MarketContextPanel />);
    expect(container.textContent).toContain("Latest flow signals: Bearish CVD divergence (confirmed) · Aggressive buying");
    const titles = [...container.querySelectorAll("i")].map((i) => i.getAttribute("title"));
    expect(titles.some((t) => t === "bullish reading" || t === "bearish reading" || t === "neutral / informational")).toBe(true);
    expect(container.textContent).toContain("not a LONG/SHORT recommendation");
    act(() => useStore.setState({ zones: zoneMsg({ symbol: "ETHUSDT" }) })); // other symbol's zones are ignored, panel still renders
    expect(container.querySelector(".text-xl")).toBeTruthy();
  });
  it("covers each tone class and bias title across bullish / bearish data", () => {
    live.klines = klines(80); // uptrend
    const { container } = render(<MarketContextPanel />);
    const titles = new Set([...container.querySelectorAll("i")].map((i) => i.getAttribute("title")));
    expect(titles.size).toBeGreaterThan(0);
    act(() => { live.klines = klines(80).map((k) => [k[0], 300 - (k[1] - 100), 300 - (k[3] - 100), 300 - (k[2] - 100), 300 - (k[4] - 100), k[5], k[6]]); useStore.setState({ rev: 2 }); });
    expect(container.querySelector(".text-xl")!.textContent).toBeTruthy();
  });
});
