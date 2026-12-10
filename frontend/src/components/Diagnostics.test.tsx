// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../test/dom";
import { goLive, makeStatus, resetStore } from "../../test/fixtures";
import { useSettings } from "../lib/settings/store";
import { useStore, type PriceBlock, type Status } from "../store";
import Diagnostics from "./Diagnostics";

const NOW = 1_700_000_000_000;
const price = (over: Partial<PriceBlock> = {}): PriceBlock => ({
  last: 100, last_trade_ms: NOW - 2000, last_trade_recv_ms: NOW - 1900, tick: 0.1, precision: 2, source: "aggTrade",
  mark: { mark: 100.5, index: 100.2, funding: 0, next_funding: 0, ts: NOW }, bbo: { bid: 99.9, bid_qty: 1, ask: 100.1, ask_qty: 1, ts: NOW },
  stages: { aggTrade: { exch_ms: NOW - 2000, recv_ms: NOW - 1900, count: 7 }, kline: { exch_ms: 0, recv_ms: 0, count: 0 } }, ...over,
});
const live = (over: Partial<Status> = {}) => { goLive(over); useStore.setState({ symbol: "BTCUSDT" }); };
/** The value cell next to a label. */
const val = (label: string) => screen.getByText(label).nextElementSibling!.textContent;

beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(NOW); resetStore();
  useSettings.getState().set("price.source", "last");
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("Diagnostics rows", () => {
  it("shows dashes / defaults before any status arrives", () => {
    useStore.setState({ ws: "connecting", wsError: "" });
    render(<Diagnostics />);
    expect(val("Feed status")).toContain("CONNECTING");
    expect(val("Displayed price / state")).toContain("— · DISCONNECTED");
    expect(val("Last traded price (aggTrade)")).toBe("—");
    expect(val("Last trade — exchange time")).toBe("—"); expect(val("Last trade — backend receive")).toBe("—");
    expect(val("Mark − index")).toBe("—"); expect(val("Last − mid")).toBe("—"); expect(val("Frontend − backend price")).toBe("—");
    expect(val("Binance aggTrade")).toBe("no event yet");
    expect(val("Binance market WS")).toBe("—"); expect(val("Binance public (depth) WS")).toBe("—");
    expect(val("Active symbols")).toBe("—"); expect(val("Trades in (backend)")).toBe("—");
    expect(val("Data gaps (agg id)")).toBe("— (symbol: 0)");
    expect(val("Upstream reconnects (mkt/pub)")).toBe("—"); expect(val("Latency exchange→backend p50/p95")).toBe("—");
    expect(val("Backend processing p50/p95")).toBe("—"); expect(val("Backend→UI last batch")).toBe("—");
    expect(val("Queue utilisation")).toBe("—"); expect(val("Book state")).toBe("—"); expect(val("Backend uptime")).toBe("—");
    expect(val("Last error")).toBe("none");
    expect(val("Price validation")).toContain("DISCONNECTED:");
    expect(screen.queryByTestId("price-check")).toBeNull();
  });

  it("falls back to the socket error when the backend reports no error", () => {
    useStore.setState({ ws: "closed", wsError: "boom" });
    render(<Diagnostics />);
    expect(val("Last error")).toBe("boom"); expect(val("Feed status")).toContain("DISCONNECTED");
  });

  it("renders the full live picture: price pipeline, stages, connection and latency", () => {
    live({ price: price(), metrics: { ...makeStatus().metrics, last_error: "upstream hiccup" } });
    useStore.setState({ lastPrice: 100.04, lastTradeTs: NOW - 1500, b2fMs: 12, partialKlines: [1, 2], footprintGaps: 4, wsReconnects: 2, tradesReceived: 55, mismatched: 3 });
    render(<Diagnostics />);
    expect(val("Feed status")).toContain("LIVE");
    expect(val("Selected price source")).toBe("LAST (last executed aggTrade)");
    expect(val("Displayed price / state")).toBe("100.0 · LIVE");
    expect(val("Last traded price (aggTrade)")).toBe("100.0");
    expect(val("Last trade — exchange time")).toMatch(/^\d\d:\d\d:\d\d\.\d{3} \(2\.0s ago\)$/);
    expect(val("Last trade — backend receive")).toMatch(/^\d\d:\d\d:\d\d\.\d{3}$/);
    expect(val("Mark price")).toBe("100.5"); expect(val("Index price")).toBe("100.2"); expect(val("Mark − index")).toBe("0.3");
    expect(val("Best bid / ask")).toBe("99.9 / 100.1"); expect(val("Last − mid")).toBe("4.00 bps");
    expect(val("Frontend − backend price")).toBe("0.0");
    expect(val("Price validation")).toBe("OK: fresh events, no divergence");
    expect(val("Binance aggTrade")).toMatch(/^1\.9s ago · exch \d\d:\d\d:\d\d\.\d{3} · n=7$/);
    expect(val("Binance kline")).toMatch(/^never · exch 00:00:00\.000 · n=0$/);
    expect(val("Binance depth")).toBe("no event yet");
    expect(val("Partial candles (missing 1m source)")).toBe("2");
    expect(val("Binance market WS")).toBe("connected"); expect(val("Binance public (depth) WS")).toBe("connected");
    expect(val("Backend WS")).toBe("open"); expect(val("Frontend reconnects")).toBe("2");
    expect(val("Active symbols")).toBe("BTCUSDT, ETHUSDT"); expect(val("Trades in (backend)")).toBe("10"); expect(val("Trades received (UI)")).toBe("55");
    expect(val("Data gaps (agg id)")).toBe("3 (symbol: 4)"); expect(val("Upstream reconnects (mkt/pub)")).toBe("1/2");
    expect(val("Latency exchange→backend p50/p95")).toBe("5/9 ms"); expect(val("Backend processing p50/p95")).toBe("1/2 ms");
    expect(val("Backend→UI last batch")).toBe("12 ms"); expect(val("Queue utilisation")).toBe("25.0%");
    expect(val("Wrong-symbol msgs discarded")).toBe("3"); expect(val("Book state")).toBe("synced"); expect(val("Backend uptime")).toBe("99s");
    expect(val("Last error")).toBe("upstream hiccup");
  });

  it("flags a last/mid divergence and reports DOWN upstream sockets", () => {
    const st = makeStatus();
    live({ price: price(), metrics: { ...st.metrics, upstream_connected: { market: true, public: true } } });
    useStore.setState({ lastPrice: 101, lastTradeTs: NOW });
    render(<Diagnostics />);
    expect(val("Price validation")).toMatch(/^DIVERGED: last vs mid differ by 100\.0 bps$/);
    expect(val("Frontend − backend price")).toBe("1.0");
  });

  it("describes mark / mid sources and an unavailable value", () => {
    live({ price: price() }); useStore.setState({ lastPrice: 100 });
    useSettings.getState().set("price.source", "mark");
    const r = render(<Diagnostics />);
    expect(val("Selected price source")).toBe("MARK (markPrice stream)"); expect(val("Displayed price / state")).toBe("100.5 · LIVE");
    expect(val("Frontend − backend price")).toBe("—"); // only comparable for the last-trade source
    r.unmount();
    useSettings.getState().set("price.source", "mid");
    render(<Diagnostics />);
    expect(val("Selected price source")).toBe("MID (bookTicker mid)"); expect(val("Displayed price / state")).toBe("100.0 · LIVE");
  });

  it("marks upstream DOWN and non-LIVE validation states", () => {
    const m = makeStatus().metrics;
    live({ price: price({ mark: null, bbo: null }), metrics: { ...m, upstream_connected: { market: false, public: false } } });
    useStore.setState({ lastPrice: 100 });
    render(<Diagnostics />);
    expect(val("Binance market WS")).toBe("DOWN"); expect(val("Binance public (depth) WS")).toBe("DOWN");
    expect(val("Mark − index")).toBe("—"); expect(val("Best bid / ask")).toBe("— / —");
    expect(val("Price validation")).toMatch(/^DISCONNECTED: Binance upstream down/);
  });
});

describe("Verify price vs Binance REST", () => {
  const verifyBtn = () => screen.getByText("Verify price vs Binance REST");
  const okBody = { verdict: "MATCH", last: { stream: 100, rest: 100.1, diff_ticks: 1, diff_bps: 10, stream_age_ms: 5 }, mark: { mark_diff: 0.2, index_diff: null }, bbo: { bid_diff: 0.1, ask_diff: null }, rest_latency_ms: 42 };
  const click = async () => { await act(async () => { fireEvent.click(verifyBtn()); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); }); };

  it("requests the current symbol and renders a MATCH verdict", async () => {
    const f = vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(okBody) }); vi.stubGlobal("fetch", f);
    live(); render(<Diagnostics />);
    await click();
    expect(f).toHaveBeenCalledWith("/api/price-check?symbol=BTCUSDT");
    const r = screen.getByTestId("price-check");
    expect(r.textContent).toContain("MATCH"); expect(r.querySelector("b")!.className).toBe("text-up");
    expect(r.textContent).toContain("stream 100.0 vs REST 100.1 (1 ticks, 10 bps) · mark Δ 0.2 · index Δ — · bid Δ 0.1 · ask Δ — · REST 42ms");
  });

  it("shows a non-matching verdict in red with a missing stream price", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve({ ...okBody, verdict: "MISMATCH", last: { ...okBody.last, stream: null }, mark: { mark_diff: null, index_diff: 0.3 }, bbo: { bid_diff: null, ask_diff: 0.4 } }) }));
    live(); render(<Diagnostics />);
    await click();
    expect(screen.getByTestId("price-check").querySelector("b")!.className).toBe("text-down");
    expect(screen.getByTestId("price-check").textContent).toContain("stream  vs REST 100.1 (1 ticks, 10 bps) · mark Δ — · index Δ 0.3 · bid Δ — · ask Δ 0.4");
  });

  it("shows an HTTP error, then clears it after a later success", async () => {
    const f = vi.fn().mockResolvedValueOnce({ ok: false, status: 502, json: () => Promise.resolve({}) }).mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(okBody) });
    vi.stubGlobal("fetch", f);
    live(); render(<Diagnostics />);
    await click();
    expect(screen.getByText("Error: HTTP 502")).toBeTruthy(); expect(screen.queryByTestId("price-check")).toBeNull();
    await click();
    expect(screen.queryByText("Error: HTTP 502")).toBeNull(); expect(screen.getByTestId("price-check")).toBeTruthy();
  });

  it("surfaces network failures", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
    live(); render(<Diagnostics />);
    await click();
    expect(screen.getByText("TypeError: offline")).toBeTruthy();
  });
});
