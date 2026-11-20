/** Pure liquidation analytics. Everything here derives ONLY from events actually received from Binance
 *  `!forceOrder@arr` (snapshot-throttled: ≤1 event/symbol/sec), so results are observed data, never exchange-wide totals. */

export interface Liq {
  id: string; ts: number; symbol: string; side: "LONG" | "SHORT"; price: number; qty: number; usd: number;
  ev_ts: number; recv: number; src: string; status?: string;
}
export const THRESHOLDS = [0, 10e3, 25e3, 50e3, 100e3, 250e3, 500e3, 1e6];
export const TF_MS: Record<string, number> = { "1m": 60e3, "5m": 300e3, "15m": 900e3, "1h": 3600e3, "4h": 14400e3 };

export interface LiqFilter { q: string; side: "ALL" | "LONG" | "SHORT"; minUsd: number; sort: "newest" | "largest" | "symbol" }

export function filterLiqs(list: Liq[], f: LiqFilter): Liq[] {
  const q = f.q.trim().toUpperCase();
  const out = list.filter((x) => (!q || x.symbol.includes(q)) && (f.side === "ALL" || x.side === f.side) && x.usd >= f.minUsd);
  if (f.sort === "largest") out.sort((a, b) => b.usd - a.usd);
  else if (f.sort === "symbol") out.sort((a, b) => a.symbol.localeCompare(b.symbol) || b.ts - a.ts);
  else out.sort((a, b) => b.ts - a.ts);
  return out;
}

/** Insert new events (deduped by id), keep newest `max` by exchange time. */
export function mergeLiqs(cur: Liq[], add: Liq[], max: number, seen: Set<string>): Liq[] {
  const fresh = add.filter((x) => !seen.has(x.id));
  if (!fresh.length) return cur;
  for (const x of fresh) seen.add(x.id);
  const out = [...cur, ...fresh].sort((a, b) => b.ts - a.ts).slice(0, max);
  if (seen.size > max * 2) { seen.clear(); for (const x of out) seen.add(x.id); }
  return out;
}

export interface LiqStats {
  total: number; long: number; short: number; nLong: number; nShort: number; largest: Liq | null;
  ratio: number | null; win: Record<"1m" | "5m" | "15m" | "1h", number>;
}
export function liqStats(list: Liq[], now: number): LiqStats {
  const s: LiqStats = { total: 0, long: 0, short: 0, nLong: 0, nShort: 0, largest: null, ratio: null, win: { "1m": 0, "5m": 0, "15m": 0, "1h": 0 } };
  for (const x of list) {
    s.total += x.usd;
    if (x.side === "LONG") { s.long += x.usd; s.nLong++; } else { s.short += x.usd; s.nShort++; }
    if (!s.largest || x.usd > s.largest.usd) s.largest = x;
    const age = now - x.ts;
    if (age <= 60e3) s.win["1m"] += x.usd;
    if (age <= 300e3) s.win["5m"] += x.usd;
    if (age <= 900e3) s.win["15m"] += x.usd;
    if (age <= 3600e3) s.win["1h"] += x.usd;
  }
  s.ratio = s.short > 0 ? s.long / s.short : null;
  return s;
}

// ---------------- heatmap ----------------
export interface Cell { t: number; p: number; long: number; short: number; n: number }
export interface HeatCfg { tf: string; tick: number }
/** Incremental grid: O(1) per event; rebuild only when tf/tick/symbol change. */
export class Heatmap {
  cells = new Map<string, Cell>();
  max = 0;
  constructor(public cfg: HeatCfg) {}
  key(t: number, p: number) { return `${t}|${p}`; }
  add(x: Liq): void {
    const w = TF_MS[this.cfg.tf], t = Math.floor(x.ts / w) * w, p = Math.floor(x.price / this.cfg.tick + 1e-9);
    const k = this.key(t, p);
    let c = this.cells.get(k);
    if (!c) this.cells.set(k, (c = { t, p, long: 0, short: 0, n: 0 }));
    if (x.side === "LONG") c.long += x.usd; else c.short += x.usd;
    c.n++;
    this.max = Math.max(this.max, c.long + c.short);
  }
  static build(list: Liq[], cfg: HeatCfg): Heatmap {
    const h = new Heatmap(cfg);
    for (const x of list) h.add(x);
    return h;
  }
}

// ---------------- clusters ----------------
export interface ClusterCfg { priceDistPct: number; windowMs: number; minUsd: number; minEvents: number }
export const DEFAULT_CLUSTER: ClusterCfg = { priceDistPct: 0.15, windowMs: 15 * 60e3, minUsd: 100e3, minEvents: 3 };
export interface Cluster {
  id: string; symbol: string; lo: number; hi: number; center: number; usd: number; long: number; short: number;
  n: number; first: number; last: number; kind: "LONG" | "SHORT" | "MIXED"; repeated: boolean;
}

/** Single-pass greedy grouping of ONE symbol's events: an event joins the open cluster when it is within
 *  `priceDistPct` of the cluster's volume-weighted centre and within `windowMs` of its last event.
 *  Descriptive only: a cluster is a set of observed events, not a liquidity pool or stop zone. */
export function detectClusters(list: Liq[], cfg: ClusterCfg): Cluster[] {
  const ev = [...list].sort((a, b) => a.ts - b.ts);
  const open: { items: Liq[]; usd: number; pxw: number }[] = [];
  const done: typeof open = [];
  for (const x of ev) {
    for (let i = open.length - 1; i >= 0; i--) {
      if (x.ts - open[i].items[open[i].items.length - 1].ts > cfg.windowMs) done.push(...open.splice(i, 1));
    }
    const hit = open.find((c) => Math.abs(x.price - c.pxw / c.usd) / (c.pxw / c.usd) * 100 <= cfg.priceDistPct);
    if (hit) { hit.items.push(x); hit.usd += x.usd; hit.pxw += x.price * x.usd; }
    else open.push({ items: [x], usd: x.usd, pxw: x.price * x.usd });
  }
  done.push(...open);
  return done.filter((c) => c.usd >= cfg.minUsd && c.items.length >= cfg.minEvents).map((c) => {
    const long = c.items.filter((x) => x.side === "LONG").reduce((a, x) => a + x.usd, 0), short = c.usd - long;
    const prices = c.items.map((x) => x.price), first = c.items[0].ts, last = c.items[c.items.length - 1].ts;
    const kind = long > 0.7 * c.usd ? "LONG" : short > 0.7 * c.usd ? "SHORT" : "MIXED";
    return { id: `${c.items[0].symbol}|${first}|${c.items.length}`, symbol: c.items[0].symbol, lo: Math.min(...prices), hi: Math.max(...prices),
      center: c.pxw / c.usd, usd: c.usd, long, short, n: c.items.length, first, last, kind, repeated: c.items.length >= cfg.minEvents * 2 } as Cluster;
  }).sort((a, b) => b.last - a.last);
}

export type FeedState = "BACKEND_DOWN" | "UPSTREAM_DOWN" | "PROCESSING_ERRORS" | "NO_EVENTS_YET" | "CONNECTED_IDLE" | "LIVE";
export const IDLE_AFTER_MS = 120e3;
/** Distinguishes the failure modes the UI must never conflate. */
export function liqFeedState(i: { wsOpen: boolean; upstreamUp: boolean | undefined; processed: number; rejected: number; lastErrorMs: number; lastEventMs: number; now: number }): FeedState {
  if (!i.wsOpen) return "BACKEND_DOWN";
  if (i.upstreamUp === false) return "UPSTREAM_DOWN";
  if (i.rejected > 0 && i.now - i.lastErrorMs < 60e3) return "PROCESSING_ERRORS";
  if (i.processed === 0) return "NO_EVENTS_YET";
  return i.now - i.lastEventMs > IDLE_AFTER_MS ? "CONNECTED_IDLE" : "LIVE";
}
