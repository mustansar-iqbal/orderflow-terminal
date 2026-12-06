import { LtCfg, ltIngest, ltNew, ltRearm } from "./lib/largeFeed";
import { applyBatchTrades, BookMsg, Kline, LargeTrade, live, scheduleBump, Stats, Status, useStore } from "./store";
import { getS } from "./lib/settings/store";
import { FpCandle, RawTrade } from "./lib/footprint";
import { Liq, mergeLiqs } from "./lib/liq";
import { INTERVAL_MS } from "./lib/footprint";
import { prependOlder, validKline } from "./lib/klines";

const URL = import.meta.env.VITE_WS_URL ?? `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`;
let sock: WebSocket | null = null;
let attempt = 0;
let timer: number | undefined;
let stopped = false;

const st = () => useStore.getState();

// Liquidations: events are batched (250 ms) so bursts cost one React update; ids dedupe replays after reconnect (backend re-sends history).
const liqSeen = new Set<string>();
let liqPending: Liq[] = [];
let liqTimer: number | undefined;
export function clearLiqs(): void { liqPending = []; liqSeen.clear(); st().set({ liqs: [], liqClearedAt: Date.now(), liqSel: null }); }
export function trimLiqs(max: number): void { st().set({ liqMax: max, liqs: st().liqs.slice(0, max) }); }
const flushLiqs = () => {
  liqTimer = undefined;
  const add = liqPending; liqPending = [];
  const s = st(), next = mergeLiqs(s.liqs, add, s.liqMax, liqSeen);
  if (next !== s.liqs) s.set({ liqs: next });
};
const queueLiqs = (evs: Liq[]) => {
  const t0 = st().liqClearedAt;
  liqPending.push(...evs.filter((e) => e.recv > t0));
  liqTimer ??= window.setTimeout(flushLiqs, 250);
};

/** Why the live large-trade feed must re-arm at the next snapshot (connection lost / upstream recovery). While set, no large trades are admitted. */
let ltPending: string | null = null;
const hms = (ms: number) => new Date(ms).toISOString().slice(11, 19);
export const ltCfg = (): LtCfg => ({ max: getS<number>("lt.maxVisible"), retentionMs: getS<number>("lt.retentionMin") * 60_000 });
const holdLive = (why: string) => { ltPending = ltPending ? `${ltPending} ${why}` : why; };

export function subscribe(symbol = st().symbol, interval = st().interval, group = st().group): void {
  localStorage.setItem("symbol", symbol);
  localStorage.setItem("interval", interval);
  // Drop everything from the previous symbol immediately: no stale/mixed data on screen during the switch.
  live.klines = []; live.fp = new Map(); live.lastAggId = 0; live.coverageStart = null; live.gen++; live.exhausted = false; live.olderKey = "";
  // a different symbol is a different feed; same-symbol re-subscribes (timeframe change, reconnect) keep the feed and its floor
  const feed = st().ltFeed.symbol === symbol ? st().ltFeed : ltNew(symbol, Date.now());
  if (feed !== st().ltFeed) ltPending = null;
  // Timeframe/group change on the same symbol: only chart data is reset. Price, book, mark and large trades are the symbol's live feed and must not
  // depend on which candle interval is selected (or on whether that interval's history loads).
  const keepFeed = st().symbol === symbol && st().feedReady;
  st().set({ ltFeed: feed, symbol, interval, group, snapshotReady: false, histStatus: "loading", histMsg: "", partialKlines: [], srSel: null,
    ...(keepFeed ? {} : { feedReady: false, book: null, stats: null, lastPrice: null, lastTradeTs: 0, snapshotPrice: null, largeTrades: [], mark: null, zones: null }) });
  scheduleBump();
  if (sock?.readyState === WebSocket.OPEN) sock.send(JSON.stringify({ op: "subscribe", symbol, interval, group }));
}

/** Backward pagination: fetch the batch older than klines[0]. One request per range; viewport is restored by the chart via `gen`-less prepend detection. */
export async function loadOlder(): Promise<void> {
  const { symbol, interval, snapshotReady } = st(), first = live.klines[0]?.[0];
  const key = `${symbol}|${interval}|${first}`;
  if (!snapshotReady || first === undefined || live.exhausted || live.olderKey === key) return;
  live.olderKey = key;
  st().set({ histStatus: "loading-older" });
  try {
    const r = await fetch(`/api/klines?symbol=${symbol}&interval=${interval}&end=${first - 1}&limit=1000`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const rows = (await r.json()) as Kline[];
    if (st().symbol !== symbol || st().interval !== interval || live.klines[0]?.[0] !== first) return; // selection changed meanwhile
    if (rows.length < 1000) live.exhausted = true;
    live.klines = prependOlder(live.klines, rows, INTERVAL_MS[interval]);
    st().set({ histStatus: "ok", histMsg: "" });
    scheduleBump();
  } catch (e) {
    live.olderKey = ""; // allow retry
    st().set({ histStatus: "error", histMsg: `older history: ${e}` });
  }
}

function onMessage(ev: MessageEvent): void {
  const now = Date.now();
  const m = JSON.parse(ev.data);
  const s = st();
  switch (m.type) {
    case "snapshot": {
      if (m.symbol !== s.symbol || m.interval !== s.interval) return; // late reply for a previous selection
      const step = INTERVAL_MS[m.interval];
      live.klines = ((m.hist_error ? [] : m.klines) as Kline[]).filter((k) => validKline(k, step)); live.gen++; live.exhausted = false; live.olderKey = "";
      live.tick = m.tick; live.precision = m.price_precision; live.coverageStart = m.coverage_start_ms;
      live.lastAggId = m.last_agg_id;
      const fp = new Map<number, FpCandle>();
      for (const c of m.footprint) fp.set(c.t, { t: c.t, trades: c.trades, ohlc: c.ohlc, levels: new Map(c.levels.map((l: number[]) => [l[0], [l[1], l[2]]])) });
      live.fp = fp;
      s.set({ snapshotReady: true, feedReady: true, histStatus: m.hist_error ? "error" : "ok", histMsg: m.hist_error ?? "", book: m.book, stats: m.stats, largeTrades: m.large_trades, mark: m.mark, footprintGaps: m.gaps, zones: m.zones ?? null,
        // header price = last EXECUTED trade held by the backend (never a candle close); candle close only when no trade has been seen yet
        lastPrice: m.price?.last ?? null, lastTradeTs: m.price?.last_trade_ms ?? 0, snapshotPrice: m.price ?? null, partialKlines: m.partial_klines ?? [] });
      // Live-only feed: the snapshot's large_trades is cache/history (HISTORICAL mode only). It only tells us where "now" is.
      if (s.ltFeed.symbol === m.symbol && m.last_agg_id > 0 && (s.ltFeed.floorId === null || ltPending)) {
        const why = ltPending && s.ltFeed.floorId !== null ? `${ltPending} Live feed resumed at ${hms(now)}: nothing executed in between is shown or replayed.` : undefined;
        s.set({ ltFeed: ltRearm(s.ltFeed, m.last_agg_id, now, why) }); ltPending = null;
      }
      scheduleBump();
      break;
    }
    case "batch": {
      // Large trades are admitted even while a snapshot is loading (e.g. timeframe switch) so none is lost, but never while a reconnect re-arm is pending.
      if (m.symbol === s.symbol && m.large?.length && !ltPending) {
        const f = ltIngest(s.ltFeed, m.large as LargeTrade[], ltCfg());
        if (f !== s.ltFeed) s.set({ ltFeed: f });
      }
      if (m.symbol !== s.symbol || !s.feedReady) { useStore.setState((x) => ({ mismatched: x.mismatched + 1 })); return; }
      const trades = m.trades as RawTrade[];
      // Last price / book are the live feed: applied whether or not the chart snapshot (timeframe history) is loaded. Footprint cells wait for their snapshot.
      const n = s.snapshotReady ? applyBatchTrades(trades, s.interval, s.group) : 0;
      const patch: Partial<ReturnType<typeof st>> = { lastEventAt: now, b2fMs: now - m.sent_ms };
      if (trades.length) { const last = trades[trades.length - 1]; patch.lastPrice = last[2]; patch.lastTradeTs = last[1]; }
      if (n) patch.tradesReceived = s.tradesReceived + n;
      if (m.large?.length) patch.largeTrades = [...s.largeTrades, ...(m.large as LargeTrade[])].slice(-getS<number>("data.largeBuffer"));
      if (m.book) patch.book = m.book as BookMsg;
      s.set(patch);
      scheduleBump();
      break;
    }
    case "zones": { // backend confluence engine, every 2 s; ignore replies for a previous symbol
      if (m.symbol === s.symbol) s.set({ zones: m });
      break;
    }
    case "kline": {
      if (m.symbol !== s.symbol || m.interval !== s.interval || !s.snapshotReady || s.histStatus === "error") return; // no history = no chart to extend (Retry reloads it)
      const k = m.k as [number, number, number, number, number, number, number, boolean];
      const row: Kline = [k[0], k[1], k[2], k[3], k[4], k[5], k[6]];
      const last = live.klines.at(-1), step = INTERVAL_MS[s.interval];
      s.set({ lastKlineAt: now });
      if (!validKline(row, step)) return;
      if (m.partial !== undefined) { // derived (2m) candle built with a missing 1m source: flag it, un-flag when recovered
        const has = s.partialKlines.includes(row[0]);
        if (m.partial !== has) s.set({ partialKlines: m.partial ? [...s.partialKlines, row[0]] : s.partialKlines.filter((x) => x !== row[0]) });
      }
      if (last && last[0] === row[0]) live.klines[live.klines.length - 1] = row; // forming candle update / final close
      else if (!last || row[0] === last[0] + step) live.klines.push(row); // exactly the next candle
      else if (row[0] > last[0]) { subscribe(); return; } // missed candle(s): refetch history instead of leaving a hole
      // row[0] < last[0]: stale update for an already-finalized candle -> ignored, history is never overwritten
      scheduleBump();
      break;
    }
    case "status": {
      const x = m as Status & { stats?: Stats; mark?: Status["mark"] };
      s.set({ status: x, statusAt: now, ...(x.liq ? { liqDiag: x.liq } : {}), ...(x.stats ? { stats: x.stats } : {}), ...(x.mark ? { mark: x.mark } : {}) });
      break;
    }
    case "liq": queueLiqs([m as Liq]); break;
    case "liq_init": s.set({ liqDiag: m.diag }); queueLiqs(m.events as Liq[]); break;
    case "gap": if (m.symbol === s.symbol) holdLive(`Binance feed reconnected${m.missed_large ? `: ${m.missed_large} large trade${m.missed_large > 1 ? "s" : ""} executed during the outage ${m.missed_large > 1 ? "were" : "was"} NOT replayed.` : "."}`); break;
    case "resync": holdLive("Feed resynchronised after a backend/exchange reconnect."); subscribe(); break; // backend lost sync / recovered from reconnect / we were too slow
    case "error":
      // A rejected/failed subscribe is a chart-history problem: the live feed keeps running (backend leaves the previous subscription intact).
      if (m.scope === "subscribe") s.set({ histStatus: "error", histMsg: m.message, ...(s.feedReady ? {} : { wsError: m.message }) });
      else s.set({ wsError: m.message, ...(s.snapshotReady ? {} : { histStatus: "error" as const, histMsg: m.message }) });
      break;
  }
}

function connect(): void {
  if (stopped) return;
  st().set({ ws: attempt === 0 ? "connecting" : "reconnecting" });
  const mine = (sock = new WebSocket(URL));
  mine.onopen = () => {
    attempt = 0;
    st().set({ ws: "open", wsError: "" });
    subscribe();
  };
  mine.onmessage = (e) => { if (mine === sock) onMessage(e); };
  mine.onclose = () => {
    if (mine !== sock || stopped) return; // superseded/cleaned-up socket (e.g. React StrictMode remount)
    sock = null;
    attempt++;
    ltPending ??= (`Backend connection lost at ${hms(Date.now())}: large trades during the outage are not shown.`);
    st().set({ ws: "reconnecting", wsReconnects: st().wsReconnects + 1, snapshotReady: false, feedReady: false });
    timer = window.setTimeout(connect, Math.random() * Math.min(15_000, 500 * 2 ** attempt)); // jittered backoff
  };
  mine.onerror = () => st().set({ wsError: "WebSocket error (see browser console)" });
}

export function startWs(): () => void {
  stopped = false;
  connect();
  fetch("/api/symbols").then((r) => r.json()).then((symbols) => st().set({ symbols })).catch((e) => st().set({ wsError: `symbols: ${e}` }));
  return () => { stopped = true; clearTimeout(timer); const s = sock; sock = null; s?.close(); };
}
