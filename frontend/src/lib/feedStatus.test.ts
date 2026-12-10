import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => { (globalThis as { localStorage?: unknown }).localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} }; });
import type { MarketData, Status } from "../store";
import { marketDataView, useFeedStatus, type FeedStatus } from "./feedStatus";

const NOW = 1_700_000_000_000;
type StoreMod = typeof import("../store");
let S: StoreMod;
beforeAll(async () => { S = await import("../store"); });
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(NOW); });
afterEach(() => vi.useRealTimers());

/** renderToString reads zustand's INITIAL state (server snapshot), so seed that object in place as well as the live state. */
const seed = (p: Partial<ReturnType<StoreMod["useStore"]["getState"]>>) => { S.useStore.setState(p); Object.assign(S.useStore.getInitialState(), p); };
const status = (o: { market?: boolean; pub?: boolean; lastEvent?: number } = {}): Status =>
  ({ metrics: { upstream_connected: { market: o.market ?? true, public: o.pub ?? true } }, last_event_ms: o.lastEvent ?? NOW - 500, sent_ms: NOW - 400 }) as unknown as Status;
const feed = () => { let out!: ReturnType<typeof useFeedStatus>; renderToString(createElement(() => { out = useFeedStatus(); return null; })); return out; };
const base = { ws: "open" as const, feedReady: true, wsError: "", status: status(), statusAt: NOW - 100 };

describe("useFeedStatus", () => {
  it("walks the priority ladder from socket state to LIVE", () => {
    seed({ ...base, ws: "closed" }); expect(feed()).toMatchObject({ status: "DISCONNECTED", ageMs: null });
    seed({ ...base, ws: "connecting" }); expect(feed().status).toBe("CONNECTING");
    seed({ ...base, ws: "reconnecting" }); expect(feed().status).toBe("RECONNECTING");
    seed({ ...base, status: null }); expect(feed()).toMatchObject({ status: "CONNECTING", detail: "waiting for snapshot" });
    seed({ ...base, feedReady: false, wsError: "bad gateway" }); expect(feed()).toMatchObject({ status: "ERROR", detail: "bad gateway" });
    seed({ ...base, feedReady: true, statusAt: NOW - 5000 }); expect(feed()).toMatchObject({ status: "STALE DATA", detail: "no heartbeat from backend" });
    seed({ ...base, status: status({ market: false }) }); expect(feed().status).toBe("RECONNECTING");
    seed({ ...base, status: status({ pub: false }) }); expect(feed().status).toBe("RECONNECTING");
    seed({ ...base, status: status({ lastEvent: 0 }) }); expect(feed()).toMatchObject({ status: "STALE DATA", ageMs: null });
    seed({ ...base, status: status({ lastEvent: NOW - 600_000 }) }); expect(feed().status).toBe("STALE DATA");
    seed(base); expect(feed()).toMatchObject({ status: "LIVE", detail: "fresh events arriving" });
  });
});

describe("marketDataView", () => {
  const md = ({ rest, ...o }: Partial<Omit<MarketData, "rest">> & { rest?: Partial<MarketData["rest"]> } = {}): MarketData => ({
    status: "DEGRADED", reasons: ["book resync"], websocket: { status: "connected" }, order_book: { status: "ok" }, history: { status: "ok" }, backfill: { status: "ok" },
    ...o, rest: { status: "unavailable", last_error: { classification: "timeout", upstream_status: 503, message: "m" }, ...rest },
  });
  it("legacy backend without market data: badge mirrors the feed, wsOk unknown", () => {
    expect(marketDataView("LIVE", undefined)).toMatchObject({ degraded: false, badge: "LIVE", wsOk: undefined, rest: "unknown", restLabel: "REST ?", warning: "", note: "" });
  });
  it("REST labels: upstream status, classification, generic error, ok", () => {
    const label = (rest: Partial<MarketData["rest"]>) => marketDataView("LIVE", md({ rest })).restLabel;
    expect(label({})).toBe("REST 503");
    expect(label({ last_error: { classification: "timeout", upstream_status: null, message: "m" } })).toBe("REST timeout");
    expect(label({ last_error: null })).toBe("REST error");
    expect(label({ status: "ok", last_error: null })).toBe("REST");
  });
  it("degraded only when the feed is LIVE; warns about the book/history or a stale websocket", () => {
    const d = marketDataView("LIVE", md());
    expect(d).toMatchObject({ degraded: true, badge: "DEGRADED", wsOk: true });
    expect(d.warning).toContain("book/history unavailable"); expect(d.note).toContain("book resync");
    expect(marketDataView("LIVE", md({ reasons: [] })).note).toContain("REST failing");
    const stale = marketDataView("LIVE", md({ websocket: { status: "stale" } }));
    expect(stale.warning).toContain("market events stale"); expect(stale.note).toContain("book resync"); expect(stale.wsOk).toBe(false);
    const other: FeedStatus = "STALE DATA";
    expect(marketDataView(other, md())).toMatchObject({ degraded: false, badge: other, warning: "" });
  });
});
