import { create } from "zustand";
import { applyTrade, FpCandle, INTERVAL_MS, RawTrade } from "./lib/footprint";
import { ZoneMsg } from "./lib/sr";
import { LtFeed, ltNew } from "./lib/largeFeed";
import { Cluster, ClusterCfg, DEFAULT_CLUSTER, Liq } from "./lib/liq";

export type Kline = [t: number, o: number, h: number, l: number, c: number, v: number, takerBuy: number];
export interface BookMsg { bids: number[][]; asks: number[][]; spread: number; imbalance: number | null; u: number; resyncs: number; gaps: number; dups: number; ts: number; tick: number }
export interface SrOverlays { zones: boolean; walls: boolean; trades: boolean }
export interface LargeTrade { id: number; ts: number; price: number; qty: number; side: "buy" | "sell"; usd: number; kind?: "executed" | "inferred" }
export interface LiqDiag { received: number; processed: number; rejected: number; duplicates: number; last_error: string; last_error_ms: number; last_event_ms: number; stored: number; max_history: number }
export interface LiqOverlays { markers: boolean; large: boolean; zones: boolean; clusters: boolean }
const lsJson = <T,>(k: string, d: T): T => { try { return { ...d, ...JSON.parse(localStorage.getItem(k) ?? "{}") }; } catch { return d; } };
export interface Stats { trades_per_s: number; vol_per_s: number; buy_per_s: number; sell_per_s: number; delta_per_s: number; delta_accel: number; window_s: number }
/** Backend price pipeline snapshot (1 Hz): last executed price, best bid/ask, mark/index, and per-stream last event times for stage diagnostics. */
export interface PriceBlock {
  last: number | null; last_trade_ms: number; last_trade_recv_ms: number; tick: number; precision: number; source: string;
  mark: { mark: number; index: number; funding: number; next_funding: number; ts: number } | null;
  bbo: { bid: number; bid_qty: number; ask: number; ask_qty: number; ts: number } | null;
  stages: Record<string, { exch_ms: number; recv_ms: number; count: number }>;
}
/** Backend overall market-data health (additive; absent on an older backend). WebSocket and Binance REST are reported separately. */
export interface MarketData {
  status: "HEALTHY" | "DEGRADED" | "DISCONNECTED"; reasons: string[];
  websocket: { status: string };
  rest: { status: "ok" | "unavailable" | "unknown"; last_error: { classification: string; upstream_status: number | null; message: string } | null };
  order_book: { status: string }; history: { status: string }; backfill: { status: string };
}
export interface Status {
  market_data?: MarketData;
  sent_ms: number; clients: number; queue_util: number; active_symbols: string[]; last_event_ms: number;
  book_state?: string; book_error?: string; last_agg_id?: number; mark?: { mark: number; index: number; funding: number; next_funding: number } | null;
  liq?: LiqDiag;
  price?: PriceBlock;
  metrics: {
    trades_in: number; events_processed: number; broadcasts: number; duplicates: number; dropped: number; gaps: number;
    reconnects: Record<string, number>; upstream_connected: Record<string, boolean>; last_error: string; uptime_s: number;
    latency_exchange_to_backend_ms: { p50: number | null; p95: number | null };
    latency_processing_ms: { p50: number | null; p95: number | null };
  };
}
export type WsState = "connecting" | "open" | "reconnecting" | "closed";
export interface SymbolMeta { symbol: string; tick_size: number; price_precision: number; qty_precision: number; base: string }

/** High-frequency data lives outside React state; `rev` is bumped (rAF-throttled) to repaint charts. */
export const live = {
  klines: [] as Kline[],
  fp: new Map<number, FpCandle>(),
  /** klines index range on screen; published by ProfileLayer for the side-panel profile (updates on repaint, not on pan alone) */
  vis: null as { i0: number; i1: number } | null,
  lastAggId: 0,
  tick: 0.1,
  precision: 2,
  coverageStart: null as number | null,
  gen: 0, // bumped whenever klines are replaced wholesale (snapshot/reset); chart re-inits on change
  exhausted: false, // exchange has no candles older than klines[0]
  olderKey: "", // last older-history request, prevents repeating the same range
};
export type HistStatus = "loading" | "ok" | "loading-older" | "error";

interface State {
  ws: WsState; wsReconnects: number; wsError: string;
  symbol: string; interval: string; group: number; view: "chart" | "footprint" | "split";
  symbols: SymbolMeta[];
  snapshotReady: boolean; feedReady: boolean; histStatus: HistStatus; histMsg: string; lastKlineAt: number;
  rev: number;
  book: BookMsg | null; stats: Stats | null; status: Status | null; statusAt: number;
  lastPrice: number | null; lastTradeTs: number; partialKlines: number[]; snapshotPrice: PriceBlock | null; lastEventAt: number; tradesReceived: number; mismatched: number;
  b2fMs: number | null; largeTrades: LargeTrade[]; ltFeed: LtFeed; ltMode: "live" | "historical"; liqs: Liq[]; liqDiag: LiqDiag | null; liqMax: number; liqClearedAt: number; liqSel: Cluster | null; liqOverlays: LiqOverlays; liqCluster: ClusterCfg;
  mark: Status["mark"]; footprintGaps: number;
  zones: ZoneMsg | null; srSel: string | null; srOverlays: SrOverlays;
  set: (p: Partial<State>) => void;
  bump: () => void;
}

export const useStore = create<State>((set) => ({
  ws: "connecting", wsReconnects: 0, wsError: "",
  symbol: localStorage.getItem("symbol") ?? "BTCUSDT", interval: localStorage.getItem("interval") ?? "1m", group: 1, view: (localStorage.getItem("view") as State["view"]) ?? "chart",
  symbols: [], snapshotReady: false, feedReady: false, histStatus: "loading", histMsg: "", lastKlineAt: 0, rev: 0,
  book: null, stats: null, status: null, statusAt: 0,
  lastPrice: null, lastTradeTs: 0, partialKlines: [], snapshotPrice: null, lastEventAt: 0, tradesReceived: 0, mismatched: 0, b2fMs: null,
  largeTrades: [], ltFeed: ltNew(localStorage.getItem("symbol") ?? "BTCUSDT", Date.now()), ltMode: "live", liqs: [], liqDiag: null, liqMax: +(localStorage.getItem("liqMax") ?? 2000), liqClearedAt: 0, liqSel: null,
  liqOverlays: lsJson<LiqOverlays>("liqOverlays", { markers: true, large: true, zones: false, clusters: true }), liqCluster: lsJson<ClusterCfg>("liqCluster", DEFAULT_CLUSTER), mark: null, footprintGaps: 0,
  zones: null, srSel: null, srOverlays: lsJson<SrOverlays>("srOverlays", { zones: true, walls: true, trades: false }),
  set: (p) => set(p),
  bump: () => set((s) => ({ rev: s.rev + 1 })),
}));

let bumpQueued = false;
export const scheduleBump = () => {
  if (bumpQueued) return;
  bumpQueued = true;
  requestAnimationFrame(() => { bumpQueued = false; useStore.getState().bump(); });
};

/** Apply a live trade batch. Returns number of trades applied (duplicates by agg id are skipped). */
export function applyBatchTrades(trades: RawTrade[], interval: string, group: number): number {
  const ms = INTERVAL_MS[interval];
  let n = 0;
  for (const tr of trades) {
    if (tr[0] <= live.lastAggId) continue;
    live.lastAggId = tr[0];
    applyTrade(live.fp, tr, ms, group);
    n++;
  }
  return n;
}
