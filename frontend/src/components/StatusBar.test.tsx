import { beforeAll, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import type { MarketData, Status } from "../store";

const mem = new Map<string, string>();
Object.assign(globalThis, { location: { protocol: "http:", host: "x" }, window: { setTimeout, clearTimeout }, requestAnimationFrame: (f: () => void) => setTimeout(f, 0), localStorage: { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) } });

let store: typeof import("../store"), StatusBar: typeof import("./StatusBar").default, view: typeof import("../lib/feedStatus").marketDataView;
beforeAll(async () => { store = await import("../store"); StatusBar = (await import("./StatusBar")).default; view = (await import("../lib/feedStatus")).marketDataView; });

const md = (over: Partial<MarketData> = {}): MarketData => ({
  status: "HEALTHY", reasons: [], websocket: { status: "connected" }, rest: { status: "ok", last_error: null },
  order_book: { status: "synced" }, history: { status: "ok" }, backfill: { status: "ok" }, ...over,
});
const status = (market_data?: MarketData, o: { eventAgeMs?: number; up?: boolean } = {}): Status => {
  const now = Date.now();
  return { sent_ms: now, clients: 1, queue_util: 0, active_symbols: ["BTCUSDT"], last_event_ms: now - (o.eventAgeMs ?? 0), market_data,
    metrics: { trades_in: 1, events_processed: 1, broadcasts: 1, duplicates: 0, dropped: 0, gaps: 0, reconnects: { market: 0, public: 0 },
      upstream_connected: { market: o.up ?? true, public: o.up ?? true }, last_error: "", uptime_s: 1,
      latency_exchange_to_backend_ms: { p50: 5, p95: 9 }, latency_processing_ms: { p50: 1, p95: 2 } } };
};
const render = (s: Status) => {
  const patch = { ws: "open" as const, feedReady: true, status: s, statusAt: Date.now() };
  store.useStore.setState(patch);
  Object.assign(store.useStore.getInitialState(), patch); // react-dom/server reads zustand's *initial* state snapshot
  return renderToStaticMarkup(createElement(StatusBar));
};
const DEGRADED = md({ status: "DEGRADED", reasons: ["binance_rest: upstream_restricted (HTTP 451)", "order_book: unsynced"],
  rest: { status: "unavailable", last_error: { classification: "upstream_restricted", upstream_status: 451, message: "HTTP 451" } }, order_book: { status: "unsynced" } });

it("REST 451 with a healthy WebSocket: DEGRADED badge, WebSocket dot stays up, REST 451 shown, book/history warning visible", () => {
  const html = render(status(DEGRADED));
  expect(html).toContain(">DEGRADED<");
  expect(html).not.toContain(">LIVE<");
  expect(html).toMatch(/bg-up"><\/i>WebSocket/); // WebSocket indicator is green (connected), separate from the overall badge
  expect(html).toMatch(/bg-down"><\/i>REST 451/);
  expect(html).toContain("live trades/price OK · book/history unavailable");
});

it("healthy REST + WebSocket is unchanged: LIVE badge, no degraded warning", () => {
  const html = render(status(md()));
  expect(html).toContain(">LIVE<");
  expect(html).not.toContain("DEGRADED");
  expect(html).not.toContain("book/history unavailable");
});

it("an older backend without market_data keeps the legacy LIVE behaviour", () => {
  const html = render(status(undefined));
  expect(html).toContain(">LIVE<");
  expect(html).not.toContain("REST");
});

const STALE_WS = md({ status: "DEGRADED", reasons: ["websocket: stale"], websocket: { status: "stale" } });
const DOWN_WS = md({ status: "DISCONNECTED", reasons: ["websocket: disconnected"], websocket: { status: "disconnected" } });

it("HEALTHY: LIVE badge, WebSocket and REST dots both up", () => {
  const html = render(status(md()));
  expect(html).toContain(">LIVE<");
  expect(html).toMatch(/bg-up"><\/i>WebSocket/);
  expect(html).toMatch(/bg-up"><\/i>REST</);
});

it("DEGRADED, stale events seen by the UI: the stale label wins, the WebSocket dot is not green, no REST failure is invented", () => {
  const html = render(status(STALE_WS, { eventAgeMs: 60_000 }));
  expect(html).toContain(">STALE DATA<");
  expect(html).not.toContain(">LIVE<");
  expect(html).toMatch(/bg-down"><\/i>WebSocket/);
  expect(html).toMatch(/bg-up"><\/i>REST</);
});

it("DEGRADED, stale per backend while the UI still sees fresh events: DEGRADED badge with a stale-events (not book/history) warning", () => {
  const html = render(status(STALE_WS));
  expect(html).toContain(">DEGRADED<");
  expect(html).toContain("WebSocket connected · market events stale");
  expect(html).not.toContain("book/history unavailable");
  expect(html).toMatch(/bg-down"><\/i>WebSocket/);
});

it("DISCONNECTED WebSocket: never LIVE or DEGRADED, WebSocket dot down, REST status still shown separately", () => {
  const html = render(status({ ...DOWN_WS, rest: DEGRADED.rest }, { up: false }));
  expect(html).toContain(">RECONNECTING<"); // existing UI label for 'Binance upstream down'
  expect(html).not.toContain(">LIVE<");
  expect(html).not.toContain(">DEGRADED<");
  expect(html).toMatch(/bg-down"><\/i>WebSocket/);
  expect(html).toMatch(/bg-down"><\/i>REST 451/);
});

it("a WebSocket-level problem is never masked by DEGRADED", () => {
  expect(view("STALE DATA", DEGRADED).badge).toBe("STALE DATA");
  expect(view("RECONNECTING", DEGRADED).badge).toBe("RECONNECTING");
  expect(view("LIVE", md({ status: "DISCONNECTED" })).badge).toBe("LIVE"); // upstream-down is already RECONNECTING via upstream_connected, not decided here
  expect(view("LIVE", DEGRADED).note).toMatch(/may still be arriving/);
});
