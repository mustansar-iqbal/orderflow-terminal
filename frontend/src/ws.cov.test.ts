import { afterEach, describe, expect, it, vi } from "vitest";
import type { Kline } from "./store";

class FakeWS {
  static all: FakeWS[] = []; static last: FakeWS; static OPEN = 1; readyState = 1;
  onopen: () => void = () => undefined; onmessage: (e: { data: string }) => void = () => undefined; onclose: () => void = () => undefined; onerror: () => void = () => undefined;
  sent: string[] = [];
  constructor(public url: string) { FakeWS.last = this; FakeWS.all.push(this); }
  send(x: string) { this.sent.push(x); }
  close() { this.onclose(); }
  push(m: object) { this.onmessage({ data: JSON.stringify(m) }); }
  ops() { return this.sent.map((s) => JSON.parse(s) as { op: string; symbol: string; interval: string }); }
}

const STEP = 60_000;
const T0 = Math.floor(Date.now() / 36e5) * 36e5;
const kline = (i: number, base = 100): Kline => [T0 + i * STEP, base, base + 2, base - 2, base + 1, 10, 5];
const snap = (extra: object = {}) => ({
  type: "snapshot", symbol: "BTCUSDT", interval: "1m", klines: [0, 1, 2, 3, 4].map((i) => kline(i)), footprint: [], tick: 0.1, price_precision: 1, coverage_start_ms: T0,
  last_agg_id: 100, book: null, stats: null, large_trades: [], mark: null, gaps: 0, zones: null, price: null, partial_klines: [], hist_error: null, ...extra,
});
const klineMsg = (i: number, extra: object = {}) => ({ type: "kline", symbol: "BTCUSDT", interval: "1m", k: [...kline(i), false], ...extra });

type Reply = { ok: boolean; status?: number; json: () => Promise<unknown> };
let fetchImpl: (url: string) => Promise<Reply>;
let ws: typeof import("./ws"), S: typeof import("./store");
const st = () => S.useStore.getState();

const boot = async (opts: { protocol?: string; win?: object } = {}) => {
  vi.useFakeTimers(); FakeWS.all = [];
  vi.stubGlobal("localStorage", { getItem: (k: string) => (k === "symbol" ? "BTCUSDT" : null), setItem: () => undefined });
  vi.stubGlobal("location", { protocol: opts.protocol ?? "http:", host: "x" });
  vi.stubGlobal("window", opts.win ?? { setTimeout, clearTimeout });
  vi.stubGlobal("requestAnimationFrame", (f: () => void) => setTimeout(f, 0));
  fetchImpl = () => Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
  vi.stubGlobal("fetch", (u: string) => fetchImpl(u));
  vi.stubGlobal("WebSocket", FakeWS);
  vi.resetModules();
  ws = await import("./ws"); S = await import("./store");
  const stop = ws.startWs(); FakeWS.last.onopen();
  return stop;
};
const ready = async () => { const stop = await boot(); FakeWS.last.push(snap()); return stop; };
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("connection lifecycle", () => {
  it("uses wss on https pages", async () => {
    await boot({ protocol: "https:" });
    expect(FakeWS.last.url).toBe("wss://x/ws");
  });
  it("loads symbols, and reports a failed symbol fetch", async () => {
    await boot();
    fetchImpl = () => Promise.resolve({ ok: true, json: () => Promise.resolve([{ symbol: "BTCUSDT" }]) });
    ws.startWs(); await vi.advanceTimersByTimeAsync(0);
    expect(st().symbols).toEqual([{ symbol: "BTCUSDT" }]);
    fetchImpl = () => Promise.reject(new Error("offline"));
    ws.startWs(); await vi.advanceTimersByTimeAsync(0);
    expect(st().wsError).toBe("symbols: Error: offline");
  });
  it("a socket error surfaces in the store", async () => {
    await boot(); FakeWS.last.onerror();
    expect(st().wsError).toMatch(/WebSocket error/);
  });
  it("events from a superseded socket are ignored", async () => {
    await boot(); const old = FakeWS.last; ws.startWs(); const fresh = FakeWS.last; expect(fresh).not.toBe(old);
    old.push(snap()); expect(st().snapshotReady).toBe(false);
    const reconnects = st().wsReconnects; old.close(); expect(st().wsReconnects).toBe(reconnects);
  });
  it("stopping closes the live socket without scheduling a reconnect", async () => {
    const stop = await boot(); const live = FakeWS.last; const n = FakeWS.all.length;
    stop(); expect(st().wsReconnects).toBe(0); vi.advanceTimersByTime(60_000); expect(FakeWS.all).toHaveLength(n); expect(FakeWS.last).toBe(live);
  });
  it("a reconnect timer that fires after stop does nothing", async () => {
    let fire: () => void = () => undefined;
    const stop = await boot({ win: { setTimeout: (f: () => void) => { fire = f; return 1; }, clearTimeout } });
    FakeWS.last.close(); const n = FakeWS.all.length; stop(); fire();
    expect(FakeWS.all).toHaveLength(n);
  });
});

describe("snapshot", () => {
  it("ignores a late reply for another selection", async () => {
    await boot(); FakeWS.last.push(snap({ symbol: "ETHUSDT" })); FakeWS.last.push(snap({ interval: "5m" }));
    expect(st().snapshotReady).toBe(false);
  });
  it("builds the footprint map and shows a history error without candles", async () => {
    await boot();
    FakeWS.last.push(snap({ footprint: [{ t: T0, trades: 3, ohlc: [1, 2, 3, 4], levels: [[100, 1, 2], [101, 3, 4]] }] }));
    expect(S.live.fp.get(T0)?.levels.get(100)).toEqual([1, 2]); expect(S.live.klines).toHaveLength(5);
    FakeWS.last.push(snap({ hist_error: "no history" }));
    expect(S.live.klines).toEqual([]); expect(st()).toMatchObject({ histStatus: "error", histMsg: "no history" });
  });
});

describe("live messages", () => {
  it("zones replace the current zones only for the active symbol", async () => {
    await ready(); const z = { type: "zones", symbol: "BTCUSDT", zones: [] };
    FakeWS.last.push({ ...z, symbol: "ETHUSDT" }); expect(st().zones).toBeNull();
    FakeWS.last.push(z); expect(st().zones).toMatchObject({ symbol: "BTCUSDT" });
  });
  it("status keeps optional liq / stats / mark only when present", async () => {
    await ready();
    FakeWS.last.push({ type: "status", ok: true }); expect(st().status).toMatchObject({ ok: true }); expect(st().liqDiag).toBeNull();
    FakeWS.last.push({ type: "status", liq: { received: 1 }, stats: { trades_per_s: 2 }, mark: { mark: 5 } });
    expect(st().liqDiag).toEqual({ received: 1 }); expect(st().stats).toEqual({ trades_per_s: 2 }); expect(st().mark).toEqual({ mark: 5 });
  });
  it("trimLiqs lowers the cap and truncates the list", async () => {
    await ready(); st().set({ liqs: [1, 2, 3].map((n) => ({ id: String(n) })) as never });
    ws.trimLiqs(2); expect(st().liqMax).toBe(2); expect(st().liqs).toHaveLength(2);
  });
});

describe("kline updates", () => {
  it("replaces the forming candle, appends the next one and ignores stale, invalid and foreign updates", async () => {
    await ready();
    const row = [...kline(4), false]; row[4] = 150; row[2] = 160;
    FakeWS.last.push(klineMsg(4, { k: row })); expect(S.live.klines.at(-1)![4]).toBe(150);
    FakeWS.last.push(klineMsg(5)); expect(S.live.klines).toHaveLength(6);
    FakeWS.last.push(klineMsg(2)); expect(S.live.klines).toHaveLength(6); expect(S.live.klines[2][4]).toBe(101);
    FakeWS.last.push(klineMsg(6, { k: [T0 + 6 * STEP, 100, 90, 98, 101, 10, 5, false] })); expect(S.live.klines).toHaveLength(6); // high < low: invalid
    FakeWS.last.push(klineMsg(6, { symbol: "ETHUSDT" })); expect(S.live.klines).toHaveLength(6);
  });
  it("a gap triggers a fresh subscribe instead of leaving a hole", async () => {
    await ready(); const before = FakeWS.last.sent.length;
    FakeWS.last.push(klineMsg(9));
    expect(FakeWS.last.sent.length).toBe(before + 1); expect(FakeWS.last.ops().at(-1)).toMatchObject({ op: "subscribe", interval: "1m" });
  });
  it("flags and un-flags derived candles built from a partial source", async () => {
    await ready();
    FakeWS.last.push(klineMsg(5, { partial: true })); expect(st().partialKlines).toEqual([T0 + 5 * STEP]);
    FakeWS.last.push(klineMsg(5, { partial: true })); expect(st().partialKlines).toEqual([T0 + 5 * STEP]);
    FakeWS.last.push(klineMsg(5, { partial: false })); expect(st().partialKlines).toEqual([]);
  });
  it("is ignored while the history is in error", async () => {
    await boot(); FakeWS.last.push(snap({ hist_error: "boom" }));
    FakeWS.last.push(klineMsg(5)); expect(S.live.klines).toEqual([]);
  });
});

describe("outage notices and errors", () => {
  const noticeAfterResume = () => { FakeWS.last.push(snap({ last_agg_id: 200 })); return st().ltFeed.notices.at(-1)!.text; };
  it("gap messages describe the number of missed large trades and accumulate until the feed resumes", async () => {
    await ready();
    FakeWS.last.push({ type: "gap", symbol: "ETHUSDT", missed_large: 9 });
    FakeWS.last.push({ type: "gap", symbol: "BTCUSDT" });
    FakeWS.last.push({ type: "gap", symbol: "BTCUSDT", missed_large: 1 });
    FakeWS.last.push({ type: "gap", symbol: "BTCUSDT", missed_large: 3 });
    const text = noticeAfterResume();
    expect(text).toContain("Binance feed reconnected."); expect(text).toContain("1 large trade executed during the outage was NOT replayed.");
    expect(text).toContain("3 large trades executed during the outage were NOT replayed."); expect(text).not.toContain("9 large");
  });
  it("resync re-subscribes and holds the live feed until the next snapshot", async () => {
    await ready(); const before = FakeWS.last.sent.length;
    FakeWS.last.push({ type: "resync" });
    expect(FakeWS.last.sent.length).toBe(before + 1); expect(noticeAfterResume()).toContain("Feed resynchronised");
  });
  it("a failed subscribe is a history problem; other errors are connection problems", async () => {
    await boot();
    FakeWS.last.push({ type: "error", scope: "subscribe", message: "bad symbol" });
    expect(st()).toMatchObject({ histStatus: "error", histMsg: "bad symbol", wsError: "bad symbol" }); // no live feed yet: also a connection error
    FakeWS.last.push(snap()); FakeWS.last.push({ type: "error", scope: "subscribe", message: "rejected" });
    expect(st()).toMatchObject({ histMsg: "rejected", wsError: "bad symbol" }); // live feed intact: wsError untouched
    FakeWS.last.push({ type: "error", message: "server down" });
    expect(st()).toMatchObject({ wsError: "server down", histStatus: "error" });
  });
  it("a non-subscribe error before any snapshot also marks the history as failed", async () => {
    await boot(); FakeWS.last.push({ type: "error", message: "oops" });
    expect(st()).toMatchObject({ wsError: "oops", histStatus: "error", histMsg: "oops" });
  });
});

describe("loadOlder", () => {
  const older = (n: number, from = 1): Kline[] => Array.from({ length: n }, (_, i) => kline(-(n - i) - from + 1));
  it("does nothing before a snapshot or without candles", async () => {
    await boot(); const calls: string[] = []; fetchImpl = (u) => { calls.push(u); return Promise.resolve({ ok: true, json: () => Promise.resolve([]) }); };
    await ws.loadOlder(); expect(calls).toEqual([]);
    FakeWS.last.push(snap({ klines: [] })); await ws.loadOlder(); expect(calls).toEqual([]);
  });
  it("prepends a short batch and marks the history exhausted", async () => {
    await ready(); const calls: string[] = [];
    fetchImpl = (u) => { calls.push(u); return Promise.resolve({ ok: true, json: () => Promise.resolve(older(3)) }); };
    await ws.loadOlder();
    expect(calls).toEqual([`/api/klines?symbol=BTCUSDT&interval=1m&end=${T0 - 1}&limit=1000`]);
    expect(S.live.klines).toHaveLength(8); expect(S.live.exhausted).toBe(true); expect(st().histStatus).toBe("ok");
    await ws.loadOlder(); expect(calls).toHaveLength(1);
  });
  it("a full batch keeps paging, and the same range is never requested twice", async () => {
    await ready(); let n = 0;
    fetchImpl = () => { n++; return Promise.resolve({ ok: true, json: () => Promise.resolve(older(1000)) }); };
    await ws.loadOlder(); expect(S.live.exhausted).toBe(false); expect(S.live.klines).toHaveLength(1005);
    S.live.olderKey = `BTCUSDT|1m|${S.live.klines[0][0]}`; await ws.loadOlder(); expect(n).toBe(1);
  });
  it("reports HTTP and network failures and allows a retry", async () => {
    await ready();
    fetchImpl = () => Promise.resolve({ ok: false, status: 503, json: () => Promise.resolve([]) });
    await ws.loadOlder(); expect(st()).toMatchObject({ histStatus: "error", histMsg: "older history: Error: HTTP 503" }); expect(S.live.olderKey).toBe("");
    fetchImpl = () => Promise.reject(new Error("net")); await ws.loadOlder(); expect(st().histMsg).toBe("older history: Error: net");
  });
  it("drops a reply that arrives after the selection changed", async () => {
    await ready(); let done: (r: Reply) => void = () => undefined;
    fetchImpl = () => new Promise<Reply>((r) => { done = r; });
    const p = ws.loadOlder(); ws.subscribe("BTCUSDT", "5m");
    done({ ok: true, json: () => Promise.resolve(older(3)) }); await p;
    expect(S.live.klines).toEqual([]);
  });
});
