/** Pure order-book view logic. Input is the MBP (market-by-price) L2 ladder from the synchronised Binance book:
 *  [price, qty] per level, no order identity. Every derived row keeps the original price/qty (`maxLevel` for grouped rows). */
export type Side = "bid" | "ask";
export type SortMode = "price_asc" | "price_desc" | "size_desc" | "size_asc" | "near" | "far" | "notional_desc" | "notional_asc";
export const SORT_LABELS: [SortMode, string][] = [
  ["price_desc", "Price: Descending"], ["price_asc", "Price: Ascending"], ["size_desc", "Largest Orders First"], ["size_asc", "Smallest Orders First"],
  ["near", "Nearest to Market"], ["far", "Farthest from Market"], ["notional_desc", "Largest Notional First"], ["notional_asc", "Smallest Notional First"],
];

export interface BookLevel {
  side: Side; price: number; qty: number; notional: number; distTicks: number; distPct: number; large: boolean;
  n: number; maxLevel: { price: number; qty: number };
}
export interface BookCfg {
  view: "split" | "combined"; bidSort: SortMode; askSort: SortMode; combinedSort: SortMode;
  top: 10 | 20 | 50 | 100 | 200; minQty: number; minNotional: number; maxDistPct: number; group: number; show: "both" | "bid" | "ask";
  largeMult: number;
}
export const DEFAULT_BOOK_CFG: BookCfg = {
  view: "split", bidSort: "price_desc", askSort: "price_desc", combinedSort: "notional_desc", top: 20, minQty: 0, minNotional: 0,
  maxDistPct: 0, group: 1, show: "both", largeMult: 3,
};

const median = (v: number[]): number => {
  if (!v.length) return 0;
  const s = [...v].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Optionally group levels into `group`-tick buckets (bids round down, asks round up, like exchange aggregation). */
export function toLevels(raw: number[][], side: Side, mid: number, tick: number, group: number): BookLevel[] {
  const mk = (price: number, qty: number, notional: number, n: number, maxLevel: BookLevel["maxLevel"]): BookLevel => ({
    side, price, qty, notional, distTicks: (price - mid) / tick, distPct: ((price - mid) / mid) * 100, large: false, n, maxLevel });
  if (group <= 1) return raw.map(([p, q]) => mk(p, q, p * q, 1, { price: p, qty: q }));
  const step = tick * group, buckets = new Map<number, { qty: number; notional: number; n: number; max: BookLevel["maxLevel"] }>();
  for (const [p, q] of raw) {
    const k = side === "bid" ? Math.floor(p / step + 1e-9) : Math.ceil(p / step - 1e-9);
    const b = buckets.get(k) ?? { qty: 0, notional: 0, n: 0, max: { price: p, qty: q } };
    b.qty += q; b.notional += p * q; b.n++;
    if (q > b.max.qty) b.max = { price: p, qty: q };
    buckets.set(k, b);
  }
  return [...buckets.entries()].map(([k, b]) => mk(k * step, b.qty, b.notional, b.n, b.max));
}

const dist = (l: BookLevel) => Math.abs(l.distTicks);
/** Total order: primary key, then closer to market, then price - so equal sizes never reshuffle between updates. */
export function comparator(mode: SortMode): (a: BookLevel, b: BookLevel) => number {
  const tie = (a: BookLevel, b: BookLevel) => dist(a) - dist(b) || a.price - b.price;
  switch (mode) {
    case "price_asc": return (a, b) => a.price - b.price;
    case "price_desc": return (a, b) => b.price - a.price;
    case "size_desc": return (a, b) => b.qty - a.qty || tie(a, b);
    case "size_asc": return (a, b) => a.qty - b.qty || tie(a, b);
    case "near": return (a, b) => dist(a) - dist(b) || a.price - b.price;
    case "far": return (a, b) => dist(b) - dist(a) || a.price - b.price;
    case "notional_desc": return (a, b) => b.notional - a.notional || tie(a, b);
    case "notional_asc": return (a, b) => a.notional - b.notional || tie(a, b);
  }
}
/** Which levels survive "Top N": size/notional modes keep the largest/smallest N; price modes and `near` keep the N
 *  nearest to market (the top N *prices* of a bid side would be the farthest, useless levels); `far` keeps the farthest. */
const selector = (mode: SortMode): SortMode => (mode === "price_asc" || mode === "price_desc" ? "near" : mode);

export function viewSide(levels: BookLevel[], mode: SortMode, cfg: BookCfg, medianNotional: number): BookLevel[] {
  const kept = levels.filter((l) => l.qty >= cfg.minQty && l.notional >= cfg.minNotional && (!cfg.maxDistPct || Math.abs(l.distPct) <= cfg.maxDistPct));
  const top = kept.sort(comparator(selector(mode))).slice(0, cfg.top);
  for (const l of top) l.large = medianNotional > 0 && l.notional >= cfg.largeMult * medianNotional;
  return top.sort(comparator(mode));
}

export interface BookView { bids: BookLevel[]; asks: BookLevel[]; combined: BookLevel[]; mid: number; bestBid: number; bestAsk: number; medianNotional: number }
export function buildBookView(book: { bids: number[][]; asks: number[][] }, tick: number, cfg: BookCfg): BookView | null {
  if (!book.bids.length || !book.asks.length || !(tick > 0)) return null;
  const bestBid = book.bids[0][0], bestAsk = book.asks[0][0], mid = (bestBid + bestAsk) / 2;
  const bids = toLevels(book.bids, "bid", mid, tick, cfg.group), asks = toLevels(book.asks, "ask", mid, tick, cfg.group);
  const med = median([...bids, ...asks].map((l) => l.notional)); // "large" = relative to the typical level on BOTH sides
  const comb = cfg.view === "combined";
  const b = cfg.show === "ask" ? [] : viewSide(bids, comb ? cfg.combinedSort : cfg.bidSort, cfg, med);
  const a = cfg.show === "bid" ? [] : viewSide(asks, comb ? cfg.combinedSort : cfg.askSort, cfg, med);
  const combined = [...b, ...a].sort(comparator(cfg.combinedSort)).slice(0, cfg.top); // one list: top N across both sides
  return { bids: b, asks: a, combined, mid, bestBid, bestAsk, medianNotional: med };
}

export type BookHealth = "live" | "stale" | "resyncing" | "loading" | "error" | "reconnecting";
/** One place that decides what the order-book panel says. Priority: upstream down > snapshot error > resync/loading > stale > live.
 *  `resyncing` = we still hold the last book (shown dimmed) while the backend re-fetches the depth snapshot. */
export function bookHealth(i: { hasBook: boolean; state?: string; error?: string; upstreamUp: boolean; ageMs: number; staleMs: number }): BookHealth {
  if (!i.upstreamUp) return "reconnecting";
  if (i.error) return "error";
  if (i.state === "waiting_snapshot") return i.hasBook ? "resyncing" : "loading";
  if (!i.hasBook) return "loading";
  return i.ageMs > i.staleMs ? "stale" : "live";
}
