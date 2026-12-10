// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../../test/dom";
import { goLive, makeStatus, market, resetStore } from "../../test/fixtures";
import { useStore, type PriceBlock } from "../store";
import StatusBar from "./StatusBar";

const h = vi.hoisted(() => ({ subscribe: vi.fn() }));
vi.mock("../ws", () => ({ subscribe: h.subscribe }));

const price = (over: Partial<PriceBlock> = {}): PriceBlock => ({
  last: 100, last_trade_ms: 1, last_trade_recv_ms: 1, tick: 0.1, precision: 2, source: "aggTrade",
  mark: { mark: 100.5, index: 100.2, funding: 0, next_funding: 0, ts: 1 }, bbo: { bid: 99.9, bid_qty: 1, ask: 100.1, ask_qty: 1, ts: 1 }, stages: {}, ...over,
});
const dot = (label: string) => screen.getByText(label, { selector: "span" }).querySelector("i")!.className;
const line = (re: RegExp) => screen.getByText(re).textContent;
const marks = () => screen.getByTitle(/^Mark and index/).textContent;
const hover = (el: Element) => el.closest("[title]")!.getAttribute("title")!;

beforeEach(() => { resetStore(); h.subscribe.mockClear(); useStore.setState({ symbol: "BTCUSDT", interval: "5m", group: 2, view: "chart" }); localStorage.clear(); });

describe("controls", () => {
  it("changes timeframe, keeping symbol and grouping, and highlights the active one", () => {
    render(<StatusBar />);
    expect(screen.getByRole("button", { name: "5m" }).className).toContain("text-accent");
    fireEvent.click(screen.getByRole("button", { name: "1h" }));
    expect(h.subscribe).toHaveBeenCalledWith("BTCUSDT", "1h", 2);
    expect(screen.getAllByRole("button", { name: /^\d+[mhd]$/ })).toHaveLength(9);
  });

  it("switches the view, persisting it", () => {
    render(<StatusBar />);
    fireEvent.click(screen.getByRole("button", { name: "Footprint" }));
    expect(useStore.getState().view).toBe("footprint"); expect(localStorage.getItem("view")).toBe("footprint");
    expect(screen.getByRole("button", { name: "Footprint" }).className).toContain("text-accent");
    expect(screen.getByRole("button", { name: "Chart" }).className).not.toContain("text-accent");
  });

  it("changes the footprint grouping with a numeric multiplier", () => {
    render(<StatusBar />);
    const sel = screen.getByTitle("Footprint price grouping (× tick size)").querySelector("select")!;
    expect(sel.value).toBe("2");
    fireEvent.change(sel, { target: { value: "20" } });
    expect(h.subscribe).toHaveBeenCalledWith("BTCUSDT", "5m", 20);
  });
});

describe("price and feed", () => {
  it("shows a live price with a LIVE badge, no stale marker, and the header numbers", () => {
    goLive({ price: price(), metrics: { ...makeStatus().metrics, reconnects: { market: 2, public: 3 } } });
    useStore.setState({ lastPrice: 100.04, lastTradeTs: Date.now() - 1500, tradesReceived: 9, wsReconnects: 4, b2fMs: 7 });
    render(<StatusBar />);
    const p = screen.getByText("100.0"); expect(p.className).toContain("text-accent"); expect(hover(p)).toContain("LAST price · LIVE");
    expect(screen.queryByText(/stale/)).toBeNull();
    expect(screen.getByText("LIVE", { selector: "span.rounded" })).toBeTruthy();
    expect(marks()).toBe("mark 100.5 · index 100.2 · bid 99.9 ask 100.1");
    expect(line(/^last trade/)).toBe("last trade 1.5s ago");
    expect(line(/^trades/)).toBe("trades 9");
    expect(screen.getByText(/latency ex→be/).textContent).toBe("latency ex→be 5ms · be→ui 7ms");
    expect(line(/^reconnects/)).toBe("reconnects 4/5");
    expect(line(/^last event/)).toMatch(/^last event \d+\.\ds$/);
    expect(dot("Frontend")).toContain("bg-up");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("flags a stale price when the socket is down and shows dashes for missing data", () => {
    useStore.setState({ ws: "closed", lastPrice: 50 });
    render(<StatusBar />);
    const p = screen.getByText("50.0"); expect(p.className).toContain("line-through");
    expect(screen.getByText("DISCONNECTED · stale")).toBeTruthy();
    expect(screen.getByText("DISCONNECTED", { selector: "span.rounded" })).toBeTruthy();
    expect(line(/^last trade/)).toBe("last trade —");
    expect(line(/^last event/)).toBe("last event —");
    expect(screen.getByText(/latency ex→be/).textContent).toBe("latency ex→be —ms · be→ui —ms");
    expect(line(/^reconnects/)).toBe("reconnects 0/0");
    expect(marks()).toBe("mark — · index — · bid — ask —");
    expect(dot("WebSocket")).toContain("bg-down");
    expect(screen.queryByText(/^REST/)).toBeNull();
  });

  it("shows STALE for a live socket whose feed went quiet and marks Frontend red", () => {
    goLive({ last_event_ms: Date.now() - 60_000, sent_ms: Date.now() }); useStore.setState({ lastPrice: 100 });
    render(<StatusBar />);
    expect(screen.getByText("STALE DATA", { selector: "span.rounded" })).toBeTruthy(); expect(screen.getByText("STALE DATA", { selector: "span.text-black" })).toBeTruthy();
    expect(dot("Frontend")).toContain("bg-down");
  });

  it("reports DEGRADED when REST is failing while the stream is live, with the REST status code", () => {
    goLive({ market_data: market({ status: "DEGRADED", reasons: ["order_book: unsynced"], rest: { status: "unavailable", last_error: { classification: "upstream_restricted", upstream_status: 451, message: "x" } } }) });
    render(<StatusBar />);
    expect(screen.getByText("DEGRADED")).toBeTruthy();
    expect(dot("REST 451")).toContain("bg-down");
    expect(screen.getByRole("status").textContent).toBe("⚠ live trades/price OK · book/history unavailable");
    expect(dot("WebSocket")).toContain("bg-up");
  });

  it("uses upstream connectivity for the WebSocket dot on a backend that reports no market_data", () => {
    const m = makeStatus().metrics;
    goLive({ market_data: undefined, metrics: { ...m, upstream_connected: { market: true, public: false } } });
    render(<StatusBar />);
    expect(dot("WebSocket")).toContain("bg-down");
    act(() => goLive({ market_data: undefined }));
    expect(dot("WebSocket")).toContain("bg-up");
  });

  it("shows REST ok and a pluralised partial-candle warning", () => {
    goLive(); useStore.setState({ partialKlines: [1] });
    render(<StatusBar />);
    expect(dot("REST")).toContain("bg-up");
    expect(screen.getByText("⚠ 1 partial 5m candle")).toBeTruthy();
    act(() => useStore.setState({ partialKlines: [1, 2] }));
    expect(screen.getByText("⚠ 2 partial 5m candles")).toBeTruthy();
  });
});
