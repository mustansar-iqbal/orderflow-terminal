/** Store/status fixtures shared by component tests. Lives outside src/ (not a coverage target). */
import type { MarketData, Status } from "../src/store";
import { live, useStore } from "../src/store";

export const market = (over: Partial<MarketData> = {}): MarketData => ({
  status: "HEALTHY", reasons: [], websocket: { status: "connected" }, rest: { status: "ok", last_error: null },
  order_book: { status: "synced" }, history: { status: "ok" }, backfill: { status: "ok" }, ...over,
});

export const makeStatus = (over: Partial<Status> = {}): Status => {
  const now = Date.now();
  return { sent_ms: now, clients: 1, queue_util: 0.25, active_symbols: ["BTCUSDT", "ETHUSDT"], last_event_ms: now, market_data: market(), book_state: "synced",
    metrics: { trades_in: 10, events_processed: 11, broadcasts: 12, duplicates: 1, dropped: 2, gaps: 3, reconnects: { market: 1, public: 2 }, upstream_connected: { market: true, public: true },
      last_error: "", uptime_s: 99, latency_exchange_to_backend_ms: { p50: 5, p95: 9 }, latency_processing_ms: { p50: 1, p95: 2 } }, ...over };
};

const INITIAL = useStore.getState();
/** Back to the module's initial store + live buffers. */
export function resetStore(): void {
  useStore.setState(INITIAL, true);
  live.klines = []; live.fp = new Map(); live.vis = null; live.lastAggId = 0; live.tick = 0.1; live.precision = 2; live.coverageStart = null; live.gen = 0; live.exhausted = false; live.olderKey = "";
}

/** A healthy open socket with a fresh heartbeat so useFeedStatus reads LIVE. */
export function goLive(over: Partial<Status> = {}): void {
  useStore.setState({ ws: "open", feedReady: true, status: makeStatus(over), statusAt: Date.now() });
}

/** n 1m klines ending near `end`, gently trending, tick-aligned prices. */
export const klines = (n: number, start = 1_700_000_000_000, base = 100) =>
  Array.from({ length: n }, (_, i) => { const o = base + i * 0.5, c = o + (i % 2 ? -0.3 : 0.6); return [start + i * 60_000, o, Math.max(o, c) + 0.4, Math.min(o, c) - 0.4, c, 10 + i, 4 + (i % 3)] as [number, number, number, number, number, number, number]; });

import type { FpCandle } from "../src/lib/footprint";
import type { Comp, Src, Zone, ZoneMsg } from "../src/lib/sr";

const comp = (available: boolean, score: number | null = null, contrib = 0): Comp => ({ available, score, weight: 0.2, eff_weight: 0.25, contrib });
export const zone = (over: Partial<Zone> = {}): Zone => ({
  id: "z1", lo: 99, hi: 101, center: 100, kind: "S", label: "Support zone", bias: 1, score: 72.4, coverage: 0.8, strength: "strong", dist_pct: -0.5, flagged_by: ["book"],
  components: { book: comp(true, 80, 20), trades: comp(true, 60, 10), liq: comp(true, 50, 5), history: comp(true, 40, 0), profile: comp(false) },
  created_ms: 1, updated_ms: 1_700_000_000_000, invalidated_ms: null, status: "intact", prev_kind: null,
  evidence: {
    book: { bid_usd: 2e6, ask_usd: 1e3, total_usd: 2.001e6, rel_size: 3.2, persist_ms: 120_000, added_usd: 500, removed_usd: 100, stacks: 1, pulls: 2 },
    trades: { buy_usd: 1e5, sell_usd: 5e4, net_delta_usd: 5e4, n: 4, repeated: true, reaction_bps: 2.5, reaction_n: 3 },
    liq: { long_usd: 1e4, short_usd: 2e4, total_usd: 3e4, n: 2, n_clusters: 1, price_lo: 99, price_hi: 101, first_ms: 1, last_ms: 1_700_000_000_000, center: 100 },
    history: { touches: 3, swing_highs: 1, swing_lows: 2, rejections: 1, retests: 2, consolidations: 0, last_touch_ms: 1 },
    profile: { volume: 10, peak_window_volume: 5, share_of_total: 0.1, coverage_ms: 30_000 },
  }, ...over,
});
export const zoneMsg = (over: Partial<ZoneMsg> = {}): ZoneMsg => ({
  symbol: "BTCUSDT", ts: Date.now(), price: 100, bin_w: 1, weights: { book: 0.3, trades: 0.2, liq: 0.2, history: 0.2, profile: 0.1 },
  sources: Object.fromEntries((["book", "trades", "liq", "history", "profile"] as Src[]).map((s) => [s, { available: s !== "profile", reason: s === "profile" ? "no profile" : "ok" }])) as ZoneMsg["sources"],
  zones: [zone()], walls: [{ side: "bid", lo: 99, hi: 100, usd: 2e6, persist_ms: 60_000 }], trades: [{ ts: Date.now(), price: 100, usd: 1e5, side: "buy" }], liq_note: "Liquidations are incomplete", ...over,
});

/** Executed-trade candle: `levels` are [priceLevel, bid, ask]. */
export const fpCandle = (t: number, levels: [number, number, number][], ohlc: number[] | null = [100, 102, 99, 101]): FpCandle => ({ t, levels: new Map(levels.map(([l, b, a]) => [l, [b, a] as [number, number]])), ohlc, trades: levels.length });
