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
const ev = (id: string, usd = 100, recv = Date.now()) => ({ id, ts: recv, symbol: "BTCUSDT", side: "LONG", price: 100, qty: usd / 100, usd, ev_ts: recv, recv, src: "binance:!forceOrder@arr" });

let ws: typeof import("./ws"), store: typeof import("./store");
beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
  vi.stubGlobal("location", { protocol: "http:", host: "x" });
  vi.stubGlobal("window", { setTimeout, clearTimeout });
  vi.stubGlobal("requestAnimationFrame", (f: () => void) => setTimeout(f, 0));
  vi.stubGlobal("fetch", () => Promise.resolve({ json: () => Promise.resolve([]) }));
  vi.stubGlobal("WebSocket", FakeWS);
  vi.resetModules();
  ws = await import("./ws"); store = await import("./store");
  ws.startWs(); FakeWS.last.onopen();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("live liquidation messages reach the store (batched) without a reload", () => {
  FakeWS.last.push({ type: "liq", ...ev("a") });
  FakeWS.last.push({ type: "liq", ...ev("b", 500) });
  expect(store.useStore.getState().liqs).toHaveLength(0); // batched, not yet flushed
  vi.advanceTimersByTime(300);
  expect(store.useStore.getState().liqs.map((x) => x.id).sort()).toEqual(["a", "b"]);
});

it("reconnect replay (liq_init) keeps history and adds no duplicates", () => {
  FakeWS.last.push({ type: "liq", ...ev("a") });
  vi.advanceTimersByTime(300);
  FakeWS.last.close(); vi.advanceTimersByTime(20_000); FakeWS.last.onopen(); // backoff then reconnect
  FakeWS.last.push({ type: "liq_init", events: [ev("a"), ev("c")], diag: { processed: 2 } });
  vi.advanceTimersByTime(300);
  expect(store.useStore.getState().liqs.map((x) => x.id).sort()).toEqual(["a", "c"]);
  expect(store.useStore.getState().liqDiag).toMatchObject({ processed: 2 });
});

it("clear empties the feed and does not resurrect older events on replay; history stays bounded", () => {
  FakeWS.last.push({ type: "liq", ...ev("old", 100, Date.now() - 5000) });
  vi.advanceTimersByTime(300);
  ws.clearLiqs();
  FakeWS.last.push({ type: "liq_init", events: [ev("old", 100, Date.now() - 5000)], diag: {} });
  vi.advanceTimersByTime(300);
  expect(store.useStore.getState().liqs).toHaveLength(0);
  store.useStore.setState({ liqMax: 3 });
  FakeWS.last.push({ type: "liq_init", events: ["1", "2", "3", "4", "5"].map((i) => ev(i, 100, Date.now() + Number(i))), diag: {} });
  vi.advanceTimersByTime(300);
  expect(store.useStore.getState().liqs).toHaveLength(3);
});
