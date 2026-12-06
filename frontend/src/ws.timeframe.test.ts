import { afterEach, beforeEach, expect, it, vi } from "vitest";

class FakeWS {
  static last: FakeWS; static OPEN = 1; readyState = 1;
  onopen: () => void = () => {}; onmessage: (e: { data: string }) => void = () => {}; onclose: () => void = () => {}; onerror: () => void = () => {};
  sent: string[] = [];
  constructor(public url: string) { FakeWS.last = this; }
  send(x: string) { this.sent.push(x); }
  close() { this.onclose(); }
  push(m: object) { this.onmessage({ data: JSON.stringify(m) }); }
}

const STEP: Record<string, number> = { "1m": 6e4, "2m": 12e4, "3m": 18e4 };
const T0 = Math.floor(Date.now() / 36e5) * 36e5; // hour-aligned: a multiple of 1m/2m/3m/5m alike
const candles = (iv: string, base: number) => Array.from({ length: 5 }, (_, i) => [T0 + i * STEP[iv], base, base + 2, base - 2, base + 1, 10, 5]);
const snap = (symbol: string, interval: string, base: number, extra: object = {}) => ({
  type: "snapshot", symbol, interval, klines: candles(interval, base), footprint: [], tick: 0.1, price_precision: 1, coverage_start_ms: T0, last_agg_id: 100,
  book: { bids: [[base - 0.1, 1]], asks: [[base + 0.1, 1]] }, stats: null, large_trades: [], mark: { mark: base, index: base }, gaps: [], zones: null,
  price: { last: base, last_trade_ms: Date.now() }, partial_klines: [], hist_error: null, ...extra,
});
const batch = (symbol: string, id: number, price: number, book: object | null = null) => ({ type: "batch", symbol, trades: [[id, Date.now(), price, 1, 0]], large: [], book, sent_ms: Date.now() });

let ws: typeof import("./ws"), store: typeof import("./store"), feed: typeof import("./lib/feedStatus");
const S = () => store.useStore.getState();
beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal("localStorage", { getItem: (k: string) => (k === "symbol" ? "BTCUSDT" : null), setItem: () => {} });
  vi.stubGlobal("location", { protocol: "http:", host: "x" });
  vi.stubGlobal("window", { setTimeout, clearTimeout });
  vi.stubGlobal("requestAnimationFrame", (f: () => void) => setTimeout(f, 0));
  vi.stubGlobal("fetch", () => Promise.resolve({ json: () => Promise.resolve([]) }));
  vi.stubGlobal("WebSocket", FakeWS);
  vi.resetModules();
  ws = await import("./ws"); store = await import("./store"); feed = await import("./lib/feedStatus");
  ws.startWs(); FakeWS.last.onopen();
  FakeWS.last.push(snap("BTCUSDT", "1m", 58000));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("1m → 2m → 3m → 5m: last price, book and mark survive every switch and keep updating", () => {
  FakeWS.last.push(batch("BTCUSDT", 101, 58001, { bids: [[58000.9, 2]], asks: [[58001.1, 2]] }));
  expect(S().lastPrice).toBe(58001);
  let id = 101, px = 58001;
  for (const iv of ["2m", "3m", "5m", "1m"]) {
    ws.subscribe("BTCUSDT", iv);
    expect(S().feedReady).toBe(true);
    expect(S().lastPrice).toBe(px); // not wiped by the switch
    expect(S().book).not.toBeNull();
    expect(S().mark).not.toBeNull();
    FakeWS.last.push(batch("BTCUSDT", ++id, ++px, { bids: [[1, 1]], asks: [[2, 1]] })); // trade arrives while the new snapshot is still loading
    expect(S().lastPrice).toBe(px);
    expect(S().book?.bids[0][0]).toBe(1);
    FakeWS.last.push(snap("BTCUSDT", iv, 58000, { last_agg_id: id, price: { last: px, last_trade_ms: Date.now() } }));
    expect(S().snapshotReady).toBe(true);
    expect(S().lastPrice).toBe(px);
  }
});

it("a trade that arrives before the new timeframe snapshot never enters the footprint (the snapshot already contains it)", async () => {
  ws.subscribe("BTCUSDT", "2m");
  const before = store.live.lastAggId;
  FakeWS.last.push(batch("BTCUSDT", 500, 58010));
  expect(store.live.lastAggId).toBe(before);
  expect(S().lastPrice).toBe(58010);
});

it("failed 2m history: localized chart error, feed stays LIVE-capable, other timeframes recover", () => {
  ws.subscribe("BTCUSDT", "2m");
  FakeWS.last.push(snap("BTCUSDT", "2m", 58000, { klines: candles("2m", 58000), hist_error: "2m history unavailable: binance 503" }));
  expect(S().histStatus).toBe("error");
  expect(S().histMsg).toContain("503");
  expect(S().wsError).toBe("");
  expect(store.live.klines).toHaveLength(0);
  expect(S().feedReady).toBe(true);
  FakeWS.last.push(batch("BTCUSDT", 700, 58020));
  expect(S().lastPrice).toBe(58020);
  FakeWS.last.push({ type: "kline", symbol: "BTCUSDT", interval: "2m", partial: false, k: [T0 + 5 * 12e4, 1, 2, 1, 1.5, 1, 1, false] });
  expect(store.live.klines).toHaveLength(0); // no history -> no half-built chart
  ws.subscribe("BTCUSDT", "3m");
  FakeWS.last.push(snap("BTCUSDT", "3m", 58000));
  expect(S().histStatus).toBe("ok");
  expect(store.live.klines).toHaveLength(5);
});

it("a rejected subscribe (unsupported interval) is a chart error, not an app-wide ERROR, and keeps the price live", () => {
  ws.subscribe("BTCUSDT", "2m");
  FakeWS.last.push({ type: "error", scope: "subscribe", message: "unsupported interval 2m" });
  expect(S().histStatus).toBe("error");
  expect(S().wsError).toBe("");
  FakeWS.last.push(batch("BTCUSDT", 800, 58030));
  expect(S().lastPrice).toBe(58030);
  expect(S().feedReady).toBe(true);
});

it("a live 2m candle that rolls over appends exactly one new candle and a duplicate update never doubles it", () => {
  ws.subscribe("BTCUSDT", "2m");
  FakeWS.last.push(snap("BTCUSDT", "2m", 58000));
  const last = T0 + 4 * 12e4, k = (t: number, c: number, fin: boolean) => ({ type: "kline", symbol: "BTCUSDT", interval: "2m", partial: false, k: [t, 58000, 58005, 57990, c, 12, 6, fin] });
  FakeWS.last.push(k(last, 58003, false)); FakeWS.last.push(k(last, 58003, false));
  expect(store.live.klines).toHaveLength(5);
  expect(store.live.klines.at(-1)![4]).toBe(58003);
  FakeWS.last.push(k(last + 12e4, 58004, false));
  FakeWS.last.push(k(last + 12e4, 58004, false));
  expect(store.live.klines).toHaveLength(6);
});

it("a partial (missing 1m source) 2m candle is flagged and un-flagged once recovered", () => {
  ws.subscribe("BTCUSDT", "2m");
  FakeWS.last.push(snap("BTCUSDT", "2m", 58000));
  const t = T0 + 4 * 12e4, k = (partial: boolean) => ({ type: "kline", symbol: "BTCUSDT", interval: "2m", partial, k: [t, 58000, 58005, 57990, 58001, 12, 6, false] });
  FakeWS.last.push(k(true)); expect(S().partialKlines).toEqual([t]);
  FakeWS.last.push(k(true)); expect(S().partialKlines).toEqual([t]);
  FakeWS.last.push(k(false)); expect(S().partialKlines).toEqual([]);
});

it("switching symbols resets the previous symbol's price, book and candles immediately; late messages for the old symbol are discarded", () => {
  ws.subscribe("ETHUSDT", "1m");
  expect(S().lastPrice).toBeNull(); expect(S().book).toBeNull(); expect(S().mark).toBeNull(); expect(S().feedReady).toBe(false);
  expect(store.live.klines).toHaveLength(0);
  FakeWS.last.push(batch("BTCUSDT", 900, 58040));
  expect(S().lastPrice).toBeNull();
  FakeWS.last.push(snap("ETHUSDT", "1m", 1640, { price: { last: 1640, last_trade_ms: Date.now() } }));
  expect(S().lastPrice).toBe(1640);
  expect(store.live.klines.every((r) => r[1] < 5000)).toBe(true);
});

it("socket loss marks the feed not-ready (never LIVE on stale state) and the reconnect snapshot restores it", () => {
  FakeWS.last.close();
  expect(S().feedReady).toBe(false);
  vi.advanceTimersByTime(20_000); FakeWS.last.onopen();
  FakeWS.last.push(snap("BTCUSDT", "1m", 58000));
  expect(S().feedReady).toBe(true);
  void feed;
});
