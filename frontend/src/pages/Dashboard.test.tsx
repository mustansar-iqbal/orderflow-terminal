// @vitest-environment jsdom
import { act, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../test/dom";
import { fpCandle, goLive, klines, makeStatus, market, resetStore } from "../../test/fixtures";
import { MOCK_LONG, MOCK_SHORT, MOCK_WAIT_GATED } from "../lib/ai/fixtures";
import { useAi } from "../lib/ai/store";
import type { AiHealth } from "../lib/ai/types";
import { marketDataView } from "../lib/feedStatus";
import { computeIndicator } from "../lib/indicators/run";
import type { Liq } from "../lib/liq";
import { live, useStore, type BookMsg, type Stats } from "../store";
import Dashboard from "./Dashboard";

// Delegating wrappers: real behaviour by default, overridable for states the real modules cannot produce.
vi.mock("../lib/indicators/run", async (orig) => ({ computeIndicator: vi.fn((await orig<typeof import("../lib/indicators/run")>()).computeIndicator) }));
vi.mock("../lib/feedStatus", async (orig) => { const m = await orig<typeof import("../lib/feedStatus")>(); return { ...m, marketDataView: vi.fn(m.marketDataView) }; });

const INITIAL_AI = useAi.getState();
const NOW = Date.UTC(2026, 10, 25, 12, 0, 0);
const TICKER = { c: 110, o: 100, h: 120, l: 90, q: 2.5e9 };
const health = (state: AiHealth["provider"]["state"] = "configured"): AiHealth => ({ status: "ok", service: "s", execution_mode: "PAPER", symbol: "BTCUSDT", server_ms: 1, provider: { provider: "bedrock", state, detail: "" } });
const liq = (id: string, side: Liq["side"], usd: number, symbol = "BTCUSDT"): Liq => ({ id, ts: NOW - 1000, symbol, side, price: 100, qty: 1, usd, ev_ts: NOW - 1000, recv: NOW - 1000, src: "t" });
const book = (over: Partial<BookMsg> = {}): BookMsg => ({ bids: [], asks: [], spread: 0.1, imbalance: 0.25, u: 1, resyncs: 2, gaps: 3, dups: 0, ts: NOW - 1500, tick: 0.1, ...over });
const stats = (over: Partial<Stats> = {}): Stats => ({ trades_per_s: 12.34, vol_per_s: 1, buy_per_s: 1, sell_per_s: 1, delta_per_s: 1.5, delta_accel: 0, window_s: 10, ...over });
const card = (title: string) => screen.getByText(title).closest("section")!;
const stat = (c: HTMLElement, label: string) => within(c).getByText(label).parentElement!.textContent!.slice(label.length);
const ticker = (body: unknown = { BTCUSDT: TICKER }, ok = true) => vi.fn(async () => ({ ok, status: ok ? 200 : 503, json: async () => body }) as Response);
const mount = () => render(<Dashboard />);
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "Date"] }); vi.setSystemTime(NOW);
  resetStore(); useAi.setState(INITIAL_AI, true); vi.stubGlobal("fetch", ticker());
});
afterEach(() => vi.useRealTimers());

describe("Dashboard market card", () => {
  it("shows the live price, 24h change and volume from /api/tickers", async () => {
    goLive(); useStore.setState({ lastPrice: 105.56, lastTradeTs: NOW }); live.klines = klines(3); mount(); await flush();
    const c = card("Market"); expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Dashboard · BTCUSDT");
    expect(stat(c, "LAST price")).toBe("105.6LIVE"); expect(stat(c, "24h change")).toBe("+10.00%"); expect(stat(c, "24h volume (quote)")).toBe("2.50BH 120 · L 90"); expect(stat(c, "Timeframe")).toBe("1m3 candles loaded");
    expect(within(c).getByText("+10.00%").className).toContain("text-up"); expect(within(c).getByText("105.6").className).toContain("text-accent"); expect(fetch).toHaveBeenCalledWith("/api/tickers", expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(screen.queryByText(/^Price is /)).toBeNull();
  });

  it("shows a negative change in the down colour", async () => {
    goLive(); vi.stubGlobal("fetch", ticker({ BTCUSDT: { ...TICKER, c: 90 } })); mount(); await flush();
    expect(within(card("Market")).getByText("-10.00%").className).toContain("text-down");
  });

  it("warns and dashes the price while the feed is down, and says when the ticker has no entry for the symbol", async () => {
    vi.stubGlobal("fetch", ticker({ ETHUSDT: TICKER })); mount(); await flush();
    const c = card("Market"); expect(stat(c, "LAST price")).toBe("—DISCONNECTED"); expect(stat(c, "24h change")).toBe("—no ticker yet"); expect(stat(c, "24h volume (quote)")).toBe("—");
    expect(screen.getByText(/^Price is DISCONNECTED: /)).toBeTruthy();
  });

  it("reports an unavailable tickers endpoint, for HTTP errors and for network failures, but ignores an aborted request", async () => {
    vi.stubGlobal("fetch", ticker({}, false)); const a = mount(); await flush(); expect(stat(card("Market"), "24h change")).toBe("—tickers endpoint unavailable"); a.unmount();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("offline"); })); const b = mount(); await flush(); expect(stat(card("Market"), "24h change")).toBe("—tickers endpoint unavailable"); b.unmount();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new DOMException("aborted", "AbortError"); })); mount(); await flush(); expect(stat(card("Market"), "24h change")).toBe("—no ticker yet");
  });

  it("polls every 10 s, re-fetches for a new symbol and stops after unmount", async () => {
    const f = ticker(); vi.stubGlobal("fetch", f); const { unmount } = mount(); await flush(); expect(f).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); }); expect(f).toHaveBeenCalledTimes(2);
    act(() => useStore.setState({ symbol: "ETHUSDT" })); await flush(); expect(f).toHaveBeenCalledTimes(3); expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Dashboard · ETHUSDT");
    unmount(); await act(async () => { await vi.advanceTimersByTimeAsync(20_000); }); expect(f).toHaveBeenCalledTimes(3);
  });
});

describe("Dashboard connections card", () => {
  const row = (label: string) => within(card("Connections")).getByText(label).parentElement!.lastElementChild as HTMLElement;

  it("shows a healthy system", () => {
    goLive(); useAi.setState({ health: health(), healthChecked: true }); mount();
    expect(row("Market feed").textContent).toBe("LIVE"); expect(row("Backend (WebSocket)").textContent).toBe("open"); expect(row("AI service").textContent).toBe("reachable"); expect(row("Bedrock").textContent).toBe("enabled");
    expect(row("Execution mode").textContent).toBe("PAPER"); expect(row("Execution mode").className).toContain("text-up"); expect(row("Last backend event").textContent).toBe("12:00:00Z");
  });

  it("shows DEGRADED when the live feed has REST problems", () => {
    goLive({ market_data: market({ status: "DEGRADED", reasons: ["REST failing"] }) }); mount(); expect(row("Market feed").textContent).toBe("DEGRADED"); expect(row("Market feed").getAttribute("title")).toContain("REST failing");
  });

  it("explains a missing AI service and an unchecked one, with dashes for unknown details", () => {
    useStore.setState({ ws: "closed" }); useAi.setState({ health: null, healthChecked: false }); const a = mount();
    expect(row("AI service").textContent).toBe("checking"); expect(row("Bedrock").textContent).toBe("unknown"); expect(row("Execution mode").textContent).toBe("—"); expect(row("Execution mode").className).toContain("text-slate-500");
    expect(row("Last backend event").textContent).toBe("—"); expect(row("Backend (WebSocket)").textContent).toBe("closed"); expect(row("Market feed").textContent).toBe("DISCONNECTED"); a.unmount();
    useAi.setState({ healthChecked: true }); mount(); expect(row("AI service").textContent).toBe("unreachable");
  });

  it("shows a status without any event time as a dash and a disabled Bedrock as a warning", () => {
    goLive({ last_event_ms: 0 }); useAi.setState({ health: health("disabled"), healthChecked: true }); mount(); expect(row("Last backend event").textContent).toBe("—"); expect(row("Bedrock").textContent).toBe("disabled");
  });

  it("shows the connecting-error state with the backend's reason", () => {
    useStore.setState({ ws: "open", feedReady: false, status: makeStatus(), statusAt: NOW, wsError: "boom" }); mount(); expect(row("Market feed").textContent).toBe("ERROR"); expect(row("Market feed").getAttribute("title")).toBe("boom");
  });

  it("falls back to a neutral badge for a feed label without a known tone", () => {
    vi.mocked(marketDataView).mockReturnValue({ ...marketDataView("LIVE", undefined), badge: "SOMETHING NEW", note: "" }); mount(); expect(row("Market feed").textContent).toBe("SOMETHING NEW");
  });
});

describe("Dashboard trend card", () => {
  it("asks for candles when fewer than two are loaded", () => {
    mount(); expect(within(card("Trend & indicators")).getByText("No candles loaded yet.")).toBeTruthy();
  });

  it("shows RSI and EMA with the price relative to the EMA", () => {
    goLive(); live.klines = klines(60, NOW - 60 * 60_000); useStore.setState({ lastPrice: 1000 }); mount(); const c = card("Trend & indicators");
    expect(stat(c, "RSI (14)")).toMatch(/^\d+\.\d(overbought zone|oversold zone|neutral zone)$/); expect(stat(c, "EMA (21)")).toMatch(/^\d+\.\d{1,2}price above EMA$/);
  });

  it("flags a price below the EMA", () => {
    goLive(); live.klines = klines(60, NOW - 60 * 60_000); useStore.setState({ lastPrice: 1 }); mount(); expect(stat(card("Trend & indicators"), "EMA (21)")).toMatch(/price below EMA$/);
  });

  it.each([["overbought zone", 1, 2], ["oversold zone", -1, 2]] as const)("labels a trend as %s", (zone, dir, step) => {
    goLive(); live.klines = Array.from({ length: 60 }, (_, i) => { const c = 100 + dir * i * step; return [NOW - (60 - i) * 60_000, c, c + 1, c - 1, c, 1, 1]; }); mount();
    expect(stat(card("Trend & indicators"), "RSI (14)")).toMatch(new RegExp(`${zone}$`));
  });

  it("labels a sideways market as a neutral zone", () => {
    goLive(); live.klines = Array.from({ length: 60 }, (_, i) => { const c = 100 + (i % 2); return [NOW - (60 - i) * 60_000, c, c + 1, c - 1, c, 1, 1]; }); mount(); expect(stat(card("Trend & indicators"), "RSI (14)")).toMatch(/neutral zone$/);
  });

  it("treats an indicator result without values as unavailable", () => {
    live.klines = klines(60, NOW - 60 * 60_000); vi.mocked(computeIndicator).mockReturnValue({ ok: true, rows: {}, ms: 0 }); mount(); expect(stat(card("Trend & indicators"), "RSI (14)")).toBe("—needs more candles");
  });

  it("keeps dashes while too few candles exist for the indicators", () => {
    live.klines = klines(5, NOW - 5 * 60_000); mount(); const c = card("Trend & indicators"); expect(stat(c, "RSI (14)")).toBe("—needs more candles"); expect(stat(c, "EMA (21)")).toBe("—needs more candles");
  });

  it("shows dashes when the candles are invalid for the indicator library", () => {
    live.klines = [[NOW, 1, 1, 1, 1, 1, 1], [NOW, 1, 1, 1, 1, 1, 1]]; mount(); expect(stat(card("Trend & indicators"), "RSI (14)")).toBe("—needs more candles");
  });
});

describe("Dashboard latest AI analysis and history", () => {
  it("invites a first run when the browser has none", () => {
    mount(); expect(within(card("Latest AI analysis")).getByText("No analysis run from this browser yet.")).toBeTruthy(); expect(within(card("Recent AI analyses")).getByText(/^None yet\./)).toBeTruthy();
  });

  it.each([[MOCK_LONG, "LONG", "text-up"], [MOCK_SHORT, "SHORT", "text-down"], [MOCK_WAIT_GATED, "WAIT", "text-amber-400"]] as const)("summarises the newest run (%#)", (run, decision, colour) => {
    useAi.setState({ runs: [run] }); mount(); const c = card("Latest AI analysis");
    expect(c.querySelector("b")!.textContent).toBe(decision); expect(c.querySelector("b")!.className).toContain(colour); expect(within(c).getByText(run.analysis_run_id).getAttribute("title")).toBe(run.analysis_run_id); expect(within(c).getByText(new RegExp(`${run.model_calls} model calls`))).toBeTruthy();
  });

  it("flags an incomplete run with a warning badge", () => {
    useAi.setState({ runs: [{ ...MOCK_LONG, status: "WAIT" }] }); mount(); expect(card("Latest AI analysis").querySelector("b")!.nextElementSibling!.textContent).toBe("WAIT");
  });

  it("lists at most the five newest runs", () => {
    useAi.setState({ runs: Array.from({ length: 7 }, (_, i) => ({ ...MOCK_LONG, analysis_run_id: `run-${i}-aaaaaaaaaaaaaaaa` })) }); mount();
    const rows = within(card("Recent AI analyses")).getAllByRole("row").slice(1); expect(rows).toHaveLength(5); expect(rows[0].textContent).toContain("run-0-aaaaaa…"); expect(rows[4].textContent).toContain("run-4-aaaaaa…");
  });
});

describe("Dashboard orderflow card", () => {
  it("says when there is nothing yet", () => {
    mount(); expect(within(card("Orderflow")).getByText("No orderflow data yet.")).toBeTruthy();
  });

  it("shows the session rates and the newest candle's delta with the coverage start", () => {
    live.fp = new Map([[1, fpCandle(1, [[100, 1, 1]])], [2, fpCandle(2, [[100, 3, 1.5], [101, 1, 2]])]]); live.coverageStart = Date.UTC(2026, 10, 25, 11, 0); useStore.setState({ stats: stats() }); mount(); const c = card("Orderflow");
    expect(stat(c, "Delta/s (10s)")).toBe("1.500"); expect(within(c).getByText("1.500").className).toContain("text-up"); expect(stat(c, "Trades/s")).toBe("12.3"); expect(stat(c, "Current candle Δ")).toBe("-0.50vol 7.50");
    expect(stat(c, "Candles with trades")).toBe("2since 11-25 11:00Z (live window only)");
  });

  it("colours a negative delta/s as down", () => {
    useStore.setState({ stats: stats({ delta_per_s: -2 }) }); mount(); expect(within(card("Orderflow")).getByText("-2.000").className).toContain("text-down");
  });

  it("shows candle figures without session stats, and vice versa", () => {
    live.fp = new Map([[1, fpCandle(1, [[100, 1, 2]])]]); mount(); const c = card("Orderflow");
    expect(stat(c, "Delta/s (—s)")).toBe("—"); expect(stat(c, "Trades/s")).toBe("—"); expect(stat(c, "Candles with trades")).toBe("1coverage start unknown");
  });

  it("explains a candle without executed-trade coverage", () => {
    useStore.setState({ stats: stats() }); mount(); expect(stat(card("Orderflow"), "Current candle Δ")).toBe("—no executed-trade coverage for this candle");
  });
});

describe("Dashboard order book card", () => {
  it("says it is synchronising while waiting for the snapshot, and otherwise that there is no book", () => {
    useStore.setState({ status: makeStatus({ book_state: "waiting_snapshot" }) }); const a = mount(); expect(within(card("Order book (live only)")).getByText("Synchronising with the depth snapshot…")).toBeTruthy(); a.unmount();
    useStore.setState({ status: null }); mount(); expect(within(card("Order book (live only)")).getByText("No order book yet.")).toBeTruthy();
  });

  it("shows spread, imbalance, freshness and resyncs", () => {
    useStore.setState({ book: book() }); mount(); const c = card("Order book (live only)");
    expect(stat(c, "Spread")).toBe("0.1"); expect(stat(c, "Imbalance (10)")).toBe("25%"); expect(stat(c, "Freshness")).toBe("1.5sno history is kept"); expect(stat(c, "Resyncs / gaps")).toBe("2 / 3"); expect(within(c).getByText("1.5s").className).not.toContain("amber");
  });

  it("warns about a stale book and dashes an unknown imbalance", () => {
    useStore.setState({ book: book({ ts: NOW - 6000, imbalance: null }) }); mount(); const c = card("Order book (live only)"); expect(within(c).getByText("6.0s").className).toContain("text-amber-400"); expect(stat(c, "Imbalance (10)")).toBe("—");
  });
});

describe("Dashboard liquidations card", () => {
  it("states that none were observed for the symbol, ignoring other symbols", () => {
    useStore.setState({ liqs: [liq("x", "LONG", 1e6, "ETHUSDT")] }); mount(); const c = card("Liquidations (observed only)");
    expect(within(c).getByText("No liquidation events observed for BTCUSDT yet. Total is unavailable, not zero.")).toBeTruthy(); expect(within(c).getByText(/not reliable directional evidence/)).toBeTruthy();
  });

  it("totals long and short liquidations of the symbol", () => {
    useStore.setState({ liqs: [liq("a", "LONG", 1.5e6), liq("b", "LONG", 5e5), liq("c", "SHORT", 2500), liq("d", "SHORT", 1e6, "ETHUSDT")] }); mount(); const c = card("Liquidations (observed only)");
    expect(stat(c, "Long liq. $")).toBe("$2.00M2 events"); expect(stat(c, "Short liq. $")).toBe("$2.5K1 events");
  });
});
