import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => { (globalThis as { localStorage?: unknown }).localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} }; });
import type { PriceBlock, Status } from "../store";
import { DIVERGE_BPS, tickDecimals, usePriceView } from "./price";

const NOW = 1_700_000_000_000;
type StoreMod = typeof import("../store");
let S: StoreMod, St: typeof import("./settings/store");
beforeAll(async () => { S = await import("../store"); St = await import("./settings/store"); });
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(NOW); });
afterEach(() => vi.useRealTimers());

/** renderToString reads zustand's INITIAL state (server snapshot), so seed that object in place as well as the live state. */
const seed = (p: Partial<ReturnType<StoreMod["useStore"]["getState"]>>) => { S.useStore.setState(p); Object.assign(S.useStore.getInitialState(), p); };
const setSource = (v: string) => St.useSettings.setState((s) => ({ values: { ...s.values, "price.source": v } }));
const status = (price?: Partial<PriceBlock>): Status =>
  ({ metrics: { upstream_connected: { market: true, public: true } }, last_event_ms: NOW - 500, sent_ms: NOW - 400, price }) as unknown as Status;
const view = () => { let out!: ReturnType<typeof usePriceView>; renderToString(createElement(() => { out = usePriceView(); return null; })); return out; };

const BBO = { bid: 99, bid_qty: 1, ask: 101, ask_qty: 1, ts: NOW }, MARK = { mark: 100.5, index: 100.4, funding: 0, next_funding: 0, ts: NOW };
const live = { ws: "open" as const, feedReady: true, wsError: "", statusAt: NOW - 100, symbol: "BTCUSDT", symbols: [], lastPrice: 100, lastTradeTs: NOW - 1000, mark: null };
const withPrice = (p: Partial<PriceBlock> = {}) => status({ tick: 0.01, bbo: BBO, mark: MARK, ...p });

describe("tickDecimals", () => {
  it("derives decimals from the tick size and caps non-terminating ticks at 8", () => {
    expect(tickDecimals(1)).toBe(0); expect(tickDecimals(0.1)).toBe(1); expect(tickDecimals(0.01)).toBe(2); expect(tickDecimals(1 / 3)).toBe(8);
  });
});

describe("usePriceView", () => {
  it("LIVE last price with bid/ask/mark details and decimals from the status tick", () => {
    seed({ ...live, status: withPrice() }); setSource("last");
    expect(view()).toMatchObject({ source: "last", label: "LAST", value: 100, state: "LIVE", detail: "fresh exchange events", decimals: 2, tradeAgeMs: 1000, bid: 99, ask: 101, mid: 100, mark: 100.5, index: 100.4, midDiffBps: 0 });
  });
  it("falls back to the last-price source when the setting is empty", () => {
    seed({ ...live, status: withPrice() }); setSource("");
    expect(view().label).toBe("LAST");
  });
  it("tick size: symbol metadata wins, then the status tick, then 0.1; falls back to store mark and null mark", () => {
    seed({ ...live, status: withPrice(), symbols: [{ symbol: "BTCUSDT", tick_size: 0.5 }] as never }); setSource("last");
    expect(view().decimals).toBe(1);
    seed({ ...live, symbols: [{ symbol: "ETHUSDT", tick_size: 0.001 }] as never, status: status(), mark: MARK, lastTradeTs: 0 });
    expect(view()).toMatchObject({ decimals: 1, mark: 100.5, bid: null, ask: null, mid: null, midDiffBps: null, tradeAgeMs: null });
    seed({ ...live, symbols: [], status: status({ bbo: null, mark: null }), mark: null });
    expect(view()).toMatchObject({ mark: null, index: null });
  });
  it("mark / mid sources; a missing source value is UNAVAILABLE while the feed is live, DISCONNECTED otherwise", () => {
    seed({ ...live, status: withPrice() }); setSource("mark");
    expect(view()).toMatchObject({ label: "MARK", value: 100.5, state: "LIVE" });
    setSource("mid"); expect(view()).toMatchObject({ label: "MID", value: 100 });
    seed({ ...live, status: withPrice({ mark: null }) }); setSource("mark");
    expect(view()).toMatchObject({ value: null, state: "UNAVAILABLE" });
    setSource("mid");
    seed({ ...live, status: withPrice({ bbo: null }) });
    expect(view()).toMatchObject({ value: null, state: "UNAVAILABLE", detail: "fresh events arriving" });
    seed({ ...live, ws: "closed", status: withPrice({ bbo: null }) });
    expect(view()).toMatchObject({ value: null, state: "DISCONNECTED", detail: "backend socket closed" });
  });
  it("keeps the last value but marks it stale / disconnected when the feed is not LIVE", () => {
    setSource("last");
    for (const ws of ["closed", "connecting", "reconnecting"] as const) {
      seed({ ...live, ws, status: withPrice() });
      expect(view()).toMatchObject({ value: 100, state: "DISCONNECTED" }); expect(view().detail).toMatch(/last known value kept as stale$/);
    }
    seed({ ...live, status: null, wsError: "boom" });
    expect(view().state).toBe("DISCONNECTED");
    seed({ ...live, status: withPrice(), statusAt: NOW - 10_000 });
    expect(view()).toMatchObject({ state: "STALE", detail: "no heartbeat from backend" });
  });
  it("flags last vs mid divergence beyond the threshold, only while LIVE", () => {
    setSource("last");
    const bps = (100.4 - 100) / 100 * 1e4;
    expect(bps).toBeGreaterThan(DIVERGE_BPS);
    seed({ ...live, lastPrice: 100.4, status: withPrice() });
    expect(view().detail).toBe("last vs mid differ by 40.0 bps");
    seed({ ...live, lastPrice: 100.1, status: withPrice() });
    expect(view().detail).toBe("fresh exchange events"); // 10 bps: within tolerance
    seed({ ...live, lastPrice: null, status: withPrice() });
    expect(view()).toMatchObject({ midDiffBps: null });
    seed({ ...live, lastPrice: 100.4, status: withPrice(), statusAt: NOW - 10_000 });
    expect(view().detail).toBe("no heartbeat from backend");
  });
});
