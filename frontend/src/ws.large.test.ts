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
const big = (id: number, kind = "executed") => ({ id, ts: 1_000 + id, price: 100, qty: 3000, side: "buy", usd: 300_000, kind });
const snap = (lastId: number, history: object[] = []) => ({ type: "snapshot", symbol: "BTCUSDT", interval: "1m", klines: [], footprint: [], tick: 0.1, price_precision: 1,
  coverage_start_ms: 0, last_agg_id: lastId, book: null, stats: null, large_trades: history, mark: null, gaps: 0, zones: null });
const batch = (...large: object[]) => ({ type: "batch", symbol: "BTCUSDT", trades: [], large, book: null, sent_ms: Date.now() });

let ws: typeof import("./ws"), S: typeof import("./store");
const feed = () => S.useStore.getState().ltFeed;
beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
  vi.stubGlobal("location", { protocol: "http:", host: "x" });
  vi.stubGlobal("window", { setTimeout, clearTimeout });
  vi.stubGlobal("requestAnimationFrame", (f: () => void) => setTimeout(f, 0));
  vi.stubGlobal("fetch", () => Promise.resolve({ json: () => Promise.resolve([]) }));
  vi.stubGlobal("WebSocket", FakeWS);
  vi.resetModules();
  ws = await import("./ws"); S = await import("./store");
  ws.startWs(); FakeWS.last.onopen();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("startup: snapshot history goes to HISTORICAL only; the live feed stays empty and only newer executions appear", () => {
  FakeWS.last.push(snap(100, [big(90), big(99)]));
  expect(S.useStore.getState().largeTrades.map((x) => x.id)).toEqual([90, 99]); // historical view
  expect(feed().items).toEqual([]);
  FakeWS.last.push(batch(big(95), big(101), big(101), big(102, "inferred")));
  expect(feed().items.map((x) => x.id)).toEqual([101]); // old, duplicate and non-executed rejected
});

it("reconnect: recovery events and history are not backfilled, a warning is shown, live resumes after", () => {
  FakeWS.last.push(snap(100));
  FakeWS.last.push(batch(big(101)));
  FakeWS.last.close(); vi.advanceTimersByTime(20_000); FakeWS.last.onopen();
  FakeWS.last.push({ type: "gap", symbol: "BTCUSDT", missed_large: 2, to_ms: 5 });
  FakeWS.last.push(batch(big(150))); // arrives while recovery is pending -> held, not shown
  FakeWS.last.push(snap(200, [big(150), big(101)]));
  FakeWS.last.push(batch(big(120), big(201))); // 120 executed during the outage
  expect(feed().items.map((x) => x.id)).toEqual([101, 201]);
  expect(feed().notices.at(-1)!.text).toMatch(/lost.*2 large trades.*NOT replayed/);
});

it("timeframe change keeps the feed and loses no live event while the snapshot loads; symbol change starts a fresh feed", () => {
  FakeWS.last.push(snap(100));
  FakeWS.last.push(batch(big(101)));
  ws.subscribe("BTCUSDT", "5m");
  FakeWS.last.push(batch(big(102))); // snapshotReady=false here
  expect(feed().items.map((x) => x.id)).toEqual([101, 102]);
  ws.subscribe("ETHUSDT", "5m");
  expect(feed().items).toEqual([]);
  expect(feed().floorId).toBeNull();
});
