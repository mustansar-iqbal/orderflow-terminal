import { getS } from "../lib/settings/store";
import { useEffect, useMemo, useState } from "react";
import { BookCfg, BookLevel, bookHealth, buildBookView, DEFAULT_BOOK_CFG, SORT_LABELS, SortMode } from "../lib/book";
import { useNow } from "../lib/feedStatus";
import { live, useStore } from "../store";

const KEY = "bookCfg.v2";
const loadCfg = (): BookCfg => { try { return { ...DEFAULT_BOOK_CFG, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") }; } catch { return DEFAULT_BOOK_CFG; } };
const q = (x: number) => (x >= 100 ? x.toFixed(1) : x.toFixed(3));
const usd = (x: number) => (x >= 1e6 ? `${(x / 1e6).toFixed(2)}M` : x >= 1e3 ? `${(x / 1e3).toFixed(1)}K` : x.toFixed(0));
const sel = "bg-bg border border-line rounded px-1 h-6 text-xs text-slate-200 min-w-0";
const btn = "px-1.5 h-6 rounded text-xs border border-line text-slate-400 hover:text-strong";

function Sort({ v, on }: { v: SortMode; on: (m: SortMode) => void }) {
  return <select className={sel} value={v} onChange={(e) => on(e.target.value as SortMode)}>{SORT_LABELS.map(([m, l]) => <option key={m} value={m}>{l}</option>)}</select>;
}

function Row({ l, max, prec, tagSide }: { l: BookLevel; max: number; prec: number; tagSide: boolean }) {
  const ask = l.side === "ask", d = l.distTicks;
  const title = `${ask ? "ASK" : "BID"} ${l.price.toFixed(prec)} × ${l.qty} = ${l.notional.toFixed(0)} USDT${l.n > 1 ? ` · ${l.n} levels, largest ${l.maxLevel.price} × ${l.maxLevel.qty}` : ""}${l.large ? " · exceptionally large vs median level" : ""} (MBP aggregate, not one order)`;
  return (
    <div title={title} className={`relative grid grid-cols-[1.1fr_0.9fr_0.9fr_1.3fr] gap-x-1 px-2 mono leading-[18px] text-[12px] ${l.large ? "font-semibold ring-1 ring-inset ring-amber-400/70" : ""}`}>
      <div className={`absolute inset-y-0 right-0 ${ask ? "bg-red-500/20" : "bg-emerald-500/20"}`} style={{ width: `${Math.min(100, (l.qty / max) * 100)}%` }} />
      <span className={`relative ${ask ? "text-down" : "text-up"}`}>{tagSide ? (ask ? "A " : "B ") : ""}{l.price.toFixed(prec)}{l.large ? " ◆" : ""}</span>
      <span className="relative text-right">{q(l.qty)}</span>
      <span className="relative text-right text-slate-300">{usd(l.notional)}</span>
      <span className="relative text-right text-slate-400">{d > 0 ? "+" : ""}{Math.abs(d) >= 100 ? d.toFixed(0) : d.toFixed(1)}t {l.distPct > 0 ? "+" : ""}{l.distPct.toFixed(3)}%</span>
    </div>
  );
}

/** MBP (market-by-price) ladder from the locally synchronised Binance L2 book. Each row is the aggregate resting size at
 *  a price (never an individual order). Sorting/filtering is client-side over the live levels, re-evaluated at most 4x/s. */
export default function OrderBook() {
  const live$ = useStore((s) => s.book), state = useStore((s) => s.status?.book_state), err = useStore((s) => s.status?.book_error);
  const up = useStore((s) => s.status?.metrics.upstream_connected);
  const [book, setBook] = useState(live$), [cfg, setCfg] = useState(loadCfg), [open, setOpen] = useState(true);
  const now = useNow(1000), prec = live.precision;
  useEffect(() => { const i = setInterval(() => setBook(useStore.getState().book), 250); return () => clearInterval(i); }, []);
  useEffect(() => localStorage.setItem(KEY, JSON.stringify(cfg)), [cfg]);
  const patch = (p: Partial<BookCfg>) => setCfg((c) => ({ ...c, ...p }));
  const view = useMemo(() => (book ? buildBookView(book, book.tick || live.tick, cfg) : null), [book, cfg]);
  const age = book ? now - book.ts : 0;
  const health = bookHealth({ hasBook: !!view, state, error: err, upstreamUp: !up || (up.market && up.public), ageMs: age, staleMs: getS<number>("diag.staleMs") });
  if (!book || !view) return <div role="status" className={`p-2 ${health === "error" ? "text-down" : "text-slate-400"}`}>
    Order book: {health === "error" ? `snapshot failed — retrying (${err})` : health === "reconnecting" ? "Binance depth stream reconnecting…" : state === "waiting_snapshot" ? "synchronising with snapshot…" : "waiting for data…"}</div>;

  const badge = { live: ["LIVE", "text-up"], stale: [`STALE ${(age / 1000).toFixed(0)}s`, "text-down"], resyncing: ["RESYNCING", "text-amber-400"], error: ["ERROR · retrying", "text-down"], reconnecting: ["RECONNECTING", "text-amber-400"], loading: ["LOADING", "text-slate-400"] }[health];
  const shown = cfg.view === "combined" ? view.combined : [...view.asks, ...view.bids];
  const max = Math.max(...shown.map((l) => l.qty), 1e-9);
  const bidTotal = view.bids.reduce((a, x) => a + x.qty, 0), askTotal = view.asks.reduce((a, x) => a + x.qty, 0);
  const Head = () => <div className="grid grid-cols-[1.1fr_0.9fr_0.9fr_1.3fr] gap-x-1 px-2 text-[10px] text-slate-500 uppercase"><span>Price</span><span className="text-right">Qty</span><span className="text-right">USDT</span><span className="text-right">vs mid</span></div>;
  const Mid = () => <div className="px-2 py-0.5 mono border-y border-line text-center bg-bg text-[12px]">mid {view.mid.toFixed(prec + 1)} · spread {book.spread} · imb(10) {book.imbalance === null ? "—" : `${(book.imbalance * 100).toFixed(0)}%`}</div>;

  return (
    <div className={`h-full overflow-hidden flex flex-col ${health === "live" ? "" : "[&_.mono]:opacity-80"}`} data-book-health={health}>
      <div className="px-3 h-8 shrink-0 flex items-center justify-between border-b border-line text-slate-300 font-semibold">
        <span>Order Book</span>
        <span className="flex items-center gap-2 mono text-xs font-normal">
          <span className={badge[1]} title={err || `last accepted depth update ${(age / 1000).toFixed(1)}s ago`}>{badge[0]}</span>
          <span className="text-slate-500" title="resyncs / sequence gaps / duplicate updates ignored">rs {book.resyncs} · gap {book.gaps} · dup {book.dups}</span>
          <button className={btn} onClick={() => setOpen(!open)} aria-expanded={open}>⚙</button>
        </span>
      </div>
      {open && (
        <div className="shrink-0 px-2 py-1 grid grid-cols-2 gap-1 border-b border-line text-xs">
          <select className={sel} value={cfg.view} onChange={(e) => patch({ view: e.target.value as BookCfg["view"] })} aria-label="View"><option value="split">Split: bids / asks</option><option value="combined">Combined (both sides)</option></select>
          <select className={sel} value={cfg.show} onChange={(e) => patch({ show: e.target.value as BookCfg["show"] })} aria-label="Side"><option value="both">Bid + Ask</option><option value="bid">Bid only</option><option value="ask">Ask only</option></select>
          {cfg.view === "combined" ? <div className="col-span-2"><Sort v={cfg.combinedSort} on={(m) => patch({ combinedSort: m })} /></div> : <>
            <label className="flex flex-col text-slate-500">Bid sort<Sort v={cfg.bidSort} on={(m) => patch({ bidSort: m })} /></label>
            <label className="flex flex-col text-slate-500">Ask sort<Sort v={cfg.askSort} on={(m) => patch({ askSort: m })} /></label></>}
          <label className="flex flex-col text-slate-500">Top N<select className={sel} value={cfg.top} onChange={(e) => patch({ top: +e.target.value as BookCfg["top"] })}>{[10, 20, 50, 100, 200].map((n) => <option key={n}>{n}</option>)}</select></label>
          <label className="flex flex-col text-slate-500">Group (ticks)<select className={sel} value={cfg.group} onChange={(e) => patch({ group: +e.target.value })}>{[1, 2, 5, 10, 20, 50, 100].map((n) => <option key={n}>{n}</option>)}</select></label>
          <label className="flex flex-col text-slate-500">Min qty<input className={sel} type="number" min={0} value={cfg.minQty} onChange={(e) => patch({ minQty: Math.max(0, +e.target.value || 0) })} /></label>
          <label className="flex flex-col text-slate-500">Min USDT<input className={sel} type="number" min={0} step={1000} value={cfg.minNotional} onChange={(e) => patch({ minNotional: Math.max(0, +e.target.value || 0) })} /></label>
          <label className="flex flex-col text-slate-500">Max dist % (0 = off)<input className={sel} type="number" min={0} step={0.01} value={cfg.maxDistPct} onChange={(e) => patch({ maxDistPct: Math.max(0, +e.target.value || 0) })} /></label>
          <div className="flex items-end gap-1">
            <button className={btn} onClick={() => patch({ bidSort: DEFAULT_BOOK_CFG.bidSort, askSort: DEFAULT_BOOK_CFG.askSort, combinedSort: DEFAULT_BOOK_CFG.combinedSort })}>Reset sort</button>
            <button className={btn} onClick={() => patch({ top: DEFAULT_BOOK_CFG.top, minQty: 0, minNotional: 0, maxDistPct: 0, group: 1, show: "both" })}>Reset filters</button>
          </div>
        </div>
      )}
      <Head />
      {cfg.view === "combined" ? (
        <div className="flex-1 min-h-0 overflow-y-auto"><Mid />{view.combined.map((l) => <Row key={`${l.side}${l.price}`} l={l} max={max} prec={prec} tagSide />)}</div>
      ) : (
        <>
          {cfg.show !== "bid" && <div className={`flex-1 min-h-0 overflow-y-auto flex flex-col ${cfg.askSort === "price_desc" ? "justify-end" : ""}`}>{view.asks.map((l) => <Row key={l.price} l={l} max={max} prec={prec} tagSide={false} />)}</div>}
          <Mid />
          {cfg.show !== "ask" && <div className="flex-1 min-h-0 overflow-y-auto">{view.bids.map((l) => <Row key={l.price} l={l} max={max} prec={prec} tagSide={false} />)}</div>}
        </>
      )}
      <div className="px-2 py-0.5 mono text-[11px] text-slate-400 flex justify-between border-t border-line shrink-0">
        <span title="shown levels only">Σbid {q(bidTotal)}</span><span className="text-slate-500">{shown.length} lvls · ◆ ≥{cfg.largeMult}× median</span><span>Σask {q(askTotal)}</span>
      </div>
    </div>
  );
}
