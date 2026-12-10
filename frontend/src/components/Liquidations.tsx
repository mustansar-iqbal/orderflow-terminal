import { useMemo, useRef, useState } from "react";
import { DEFAULT_CLUSTER, filterLiqs, IDLE_AFTER_MS, Liq, LiqFilter, liqFeedState, liqStats, THRESHOLDS } from "../lib/liq";
import { useNow } from "../lib/feedStatus";
import { useLiqClusters } from "../lib/useLiq";
import { useStore } from "../store";
import { clearLiqs, trimLiqs } from "../ws";
import LiqHeatmap from "./LiqHeatmap";

const money = (x: number) => (x >= 1e6 ? `$${(x / 1e6).toFixed(2)}M` : x >= 1e3 ? `$${(x / 1e3).toFixed(1)}K` : `$${x.toFixed(0)}`);
const hms = (ms: number) => new Date(ms).toISOString().slice(11, 19);
const ago = (ms: number) => (ms < 1000 ? "<1s" : ms < 60e3 ? `${Math.floor(ms / 1e3)}s` : `${Math.floor(ms / 60e3)}m ${Math.floor((ms % 60e3) / 1e3)}s`);
const cls = (side: string) => (side === "LONG" ? "text-down" : "text-up"); // Red = LONG liquidated, Green = SHORT liquidated
const sel = "bg-bg border border-line rounded px-1 py-0.5 text-slate-200 text-xs";
const btn = "px-2 h-6 rounded text-xs border border-line text-slate-400 hover:text-strong";

const STATE_TEXT = {
  BACKEND_DOWN: ["text-down", "Backend WebSocket disconnected - showing events received before the disconnect"],
  UPSTREAM_DOWN: ["text-amber-400", "Binance upstream disconnected - reconnecting; no new events can arrive"],
  PROCESSING_ERRORS: ["text-down", "Data processing failure - some events were rejected (see Diagnostics)"],
  NO_EVENTS_YET: ["text-slate-400", "Connected - no liquidation events received yet (not an error: Binance only pushes real liquidations)"],
  CONNECTED_IDLE: ["text-amber-400", `Connected - no new liquidation events for >${IDLE_AFTER_MS / 1000}s`],
  LIVE: ["text-up", "Live - liquidation events arriving"],
} as const;

function useFeedState() {
  const { ws, status, liqDiag: d } = useStore();
  const now = useNow(1000);
  return { now, d, state: liqFeedState({ wsOpen: ws === "open", upstreamUp: status?.metrics.upstream_connected.market, processed: d?.processed ?? 0,
    rejected: d?.rejected ?? 0, lastErrorMs: d?.last_error_ms ?? 0, lastEventMs: d?.last_event_ms ?? 0, now }) };
}

function Stats({ list, scope, setScope }: { list: Liq[]; scope: "ALL" | "SYMBOL"; setScope: (s: "ALL" | "SYMBOL") => void }) {
  const { now } = useFeedState();
  const s = useMemo(() => liqStats(list, now), [list, now - (now % 1000)]);
  const m = (x: number) => (list.length ? money(x) : "—"); // no observed events = unavailable, never "$0"
  const Item = ({ k, v, c }: { k: string; v: string; c?: string }) => <span className="whitespace-nowrap">{k} <b className={`mono ${c ?? "text-slate-200"}`}>{v}</b></span>;
  return (
    <div className="flex items-center gap-x-4 gap-y-0.5 flex-wrap px-3 py-1 text-xs text-slate-400 border-b border-line/60">
      <button className={btn} onClick={() => setScope(scope === "ALL" ? "SYMBOL" : "ALL")} title="Scope of the statistics">{scope === "ALL" ? "All symbols" : "Selected symbol"}</button>
      <Item k="observed" v={m(s.total)} />
      <Item k="LONG liq" v={list.length ? `${money(s.long)} · ${s.nLong}` : "—"} c="text-down" />
      <Item k="SHORT liq" v={list.length ? `${money(s.short)} · ${s.nShort}` : "—"} c="text-up" />
      <Item k="L/S ratio" v={s.ratio === null ? "—" : s.ratio.toFixed(2)} />
      <Item k="largest" v={s.largest ? `${money(s.largest.usd)} ${s.largest.symbol} ${s.largest.side}` : "—"} c={s.largest ? cls(s.largest.side) : undefined} />
      <span className="text-slate-500">last</span>
      {(["1m", "5m", "15m", "1h"] as const).map((w) => <Item key={w} k={w} v={m(s.win[w])} />)}
      <span className="text-slate-600 ml-auto">observed events only, not exchange-wide</span>
    </div>
  );
}

function Feed() {
  const all = useStore((s) => s.liqs), symbols = useStore((s) => s.symbols), max = useStore((s) => s.liqMax);
  const [f, setF] = useState<LiqFilter>({ q: "", side: "ALL", minUsd: 0, sort: "newest" });
  const [paused, setPaused] = useState(false);
  const frozen = useRef<Liq[]>([]);
  if (!paused) frozen.current = all; // pause freezes the DISPLAY; collection, stats and heatmap keep running
  const prec = useMemo(() => new Map(symbols.map((s) => [s.symbol, s.price_precision])), [symbols]);
  const rows = useMemo(() => filterLiqs(frozen.current, f), [frozen.current, f]);
  return (
    <div className="h-full flex flex-col">
      <div className="flex items-center gap-2 px-3 py-1 flex-wrap shrink-0">
        <input className={`${sel} w-28`} placeholder="Search symbol" aria-label="Search symbol" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />
        <select className={sel} value={f.side} onChange={(e) => setF({ ...f, side: e.target.value as LiqFilter["side"] })} aria-label="Side">
          {["ALL", "LONG", "SHORT"].map((x) => <option key={x}>{x}</option>)}</select>
        <select className={sel} value={f.minUsd} onChange={(e) => setF({ ...f, minUsd: +e.target.value })} aria-label="Minimum notional">
          {THRESHOLDS.map((t) => <option key={t} value={t}>{t ? `≥ ${money(t)}` : "any size"}</option>)}</select>
        <select className={sel} value={f.sort} onChange={(e) => setF({ ...f, sort: e.target.value as LiqFilter["sort"] })} aria-label="Sort">
          <option value="newest">Newest</option><option value="largest">Largest</option><option value="symbol">Symbol</option></select>
        <select className={sel} value={max} onChange={(e) => { localStorage.setItem("liqMax", e.target.value); trimLiqs(+e.target.value); }} aria-label="Max history" title="Maximum events kept">
          {[500, 1000, 2000, 5000].map((n) => <option key={n} value={n}>keep {n}</option>)}</select>
        <button className={btn} onClick={() => setPaused(!paused)}>{paused ? "▶ Resume" : "⏸ Pause"}</button>
        <button className={btn} onClick={clearLiqs}>Clear</button>
        <span className="text-xs text-slate-500">{rows.length}/{all.length} shown · src Binance !forceOrder@arr</span>
      </div>
      <div className="grid grid-cols-[70px_110px_60px_1fr_1fr_90px_130px] px-3 text-[11px] text-slate-500 border-b border-line/60 shrink-0">
        <span>Time</span><span>Symbol</span><span>Side</span><span className="text-right">Price</span><span className="text-right">Qty</span><span className="text-right">Notional</span><span className="text-right" title="exchange event time · receive lag">Event · lag</span></div>
      <div className="flex-1 overflow-y-auto mono text-[13px]">
        {rows.slice(0, 300).map((x) => (
          <div key={x.id} className={`grid grid-cols-[70px_110px_60px_1fr_1fr_90px_130px] px-3 hover:bg-line/40 ${cls(x.side)}`}
            title={`${x.side === "LONG" ? "LONG position liquidated (SELL order)" : "SHORT position liquidated (BUY order)"}\nsource ${x.src}\nexchange time ${new Date(x.ts).toISOString()}\nevent time ${new Date(x.ev_ts).toISOString()}\nreceived ${new Date(x.recv).toISOString()}`}>
            <span>{hms(x.ts)}</span><span>{x.symbol}</span><span>{x.side}</span>
            <span className="text-right">{x.price.toFixed(prec.get(x.symbol) ?? 4)}</span><span className="text-right">{x.qty}</span>
            <span className="text-right font-semibold">{money(x.usd)}</span><span className="text-right text-slate-500">{hms(x.ev_ts)}·{x.recv - x.ts}ms</span>
          </div>))}
        {!rows.length && <div className="px-3 py-2 text-slate-500 font-sans text-sm">{all.length ? "No events match the filters" : "No liquidation events received yet - nothing is simulated."}</div>}
      </div>
    </div>
  );
}

function Clusters() {
  const clusters = useLiqClusters(), cfg = useStore((s) => s.liqCluster), picked = useStore((s) => s.liqSel), symbol = useStore((s) => s.symbol);
  const set = (p: Partial<typeof cfg>) => { const n = { ...cfg, ...p }; localStorage.setItem("liqCluster", JSON.stringify(n)); useStore.getState().set({ liqCluster: n }); };
  const num = (k: keyof typeof cfg, step: number, scale = 1) => <input type="number" className={`${sel} w-16`} step={step} min={0} value={cfg[k] / scale}
    onChange={(e) => set({ [k]: Math.max(0, +e.target.value) * scale })} />;
  return (
    <div className="h-full flex flex-col">
      <div className="flex items-center gap-3 px-3 py-1 text-xs text-slate-400 flex-wrap shrink-0">
        <span className="text-slate-200 font-semibold">{symbol}</span>
        <label>distance % {num("priceDistPct", 0.05)}</label><label>window min {num("windowMs", 1, 60e3)}</label>
        <label>min $K {num("minUsd", 10, 1e3)}</label><label>min events {num("minEvents", 1)}</label>
        <button className={btn} onClick={() => set(DEFAULT_CLUSTER)}>Defaults</button>
        <span className="text-slate-500 ml-auto">Clusters of observed events - not liquidity pools or stop-loss zones. Click a row to highlight it on the chart.</span>
      </div>
      <div className="flex-1 overflow-y-auto mono text-[13px]">
        {clusters.map((c) => (
          <div key={c.id} onClick={() => useStore.getState().set({ liqSel: picked?.id === c.id ? null : c })}
            className={`grid grid-cols-[60px_1fr_90px_90px_90px_50px_1fr] px-3 cursor-pointer hover:bg-line/40 ${picked?.id === c.id ? "bg-line" : ""} ${c.kind === "LONG" ? "text-down" : c.kind === "SHORT" ? "text-up" : "text-amber-300"}`}>
            <span>{c.kind}{c.repeated ? "↻" : ""}</span><span>{c.lo}–{c.hi} (≈{c.center.toFixed(4)})</span>
            <span className="text-right font-semibold">{money(c.usd)}</span><span className="text-right text-down">L {money(c.long)}</span><span className="text-right text-up">S {money(c.short)}</span>
            <span className="text-right">{c.n}</span><span className="text-right text-slate-500">{hms(c.first)} → {hms(c.last)}</span>
          </div>))}
        {!clusters.length && <div className="px-3 py-2 text-slate-500 font-sans text-sm">No clusters meet the thresholds for {symbol} (observed events only). Lower the thresholds to see smaller groups.</div>}
      </div>
    </div>
  );
}

function Diag() {
  const { d, state, now } = useFeedState(), ws = useStore((s) => s.ws), up = useStore((s) => s.status?.metrics.upstream_connected.market), rc = useStore((s) => s.status?.metrics.reconnects.market);
  const [color, text] = STATE_TEXT[state];
  const row = (k: string, v: string, c = "") => <><span className="text-slate-500">{k}</span><span className={`text-right ${c}`}>{v}</span></>;
  return (
    <div className="px-4 py-2 mono text-[13px] max-w-3xl">
      <div className={`font-sans text-sm mb-2 ${color}`}>● {text}</div>
      <div className="grid grid-cols-[1fr_1fr] gap-x-8 gap-y-0.5">
        {row("backend socket", ws, ws === "open" ? "text-up" : "text-down")}
        {row("Binance market upstream", up === undefined ? "unknown" : up ? "connected" : "down", up ? "text-up" : "text-down")}
        {row("upstream reconnects", rc === undefined ? "—" : String(rc))}
        {row("last event", d?.last_event_ms ? `${hms(d.last_event_ms)} (${ago(now - d.last_event_ms)} ago)` : "none received")}
        {row("events received", d ? String(d.received) : "—")}
        {row("processed", d ? String(d.processed) : "—")}
        {row("rejected", d ? String(d.rejected) : "—", d?.rejected ? "text-down" : "")}
        {row("duplicates ignored", d ? String(d.duplicates) : "—")}
        {row("stored / max", d ? `${d.stored} / ${d.max_history}` : "—")}
        {row("last processing error", d?.last_error ? `${d.last_error} @ ${hms(d.last_error_ms)}` : "none", d?.last_error ? "text-down" : "")}
      </div>
      <p className="font-sans text-xs text-slate-500 mt-3">Binance publishes at most one liquidation snapshot per symbol per second, so these are observed events, not every exchange liquidation. Zero events is shown as "none", never as a fabricated value.</p>
    </div>
  );
}

const SUB = [["feed", "Feed"], ["heat", "Heatmap"], ["clusters", "Clusters"], ["diag", "Diagnostics"]] as const;
export default function Liquidations() {
  const [sub, setSub] = useState<(typeof SUB)[number][0]>("feed");
  const [scope, setScope] = useState<"ALL" | "SYMBOL">("ALL");
  const liqs = useStore((s) => s.liqs), symbol = useStore((s) => s.symbol);
  const { state } = useFeedState();
  const list = useMemo(() => (scope === "ALL" ? liqs : liqs.filter((x) => x.symbol === symbol)), [liqs, scope, symbol]);
  return (
    <div className="h-full flex flex-col overflow-hidden">
      <Stats list={list} scope={scope} setScope={setScope} />
      <div className="flex items-center gap-1 px-2 shrink-0 border-b border-line/60">
        {SUB.map(([id, label]) => <button key={id} onClick={() => setSub(id)} className={`px-3 py-1 text-xs ${sub === id ? "text-accent border-b border-accent" : "text-slate-400 hover:text-strong"}`}>{label}</button>)}
        <span className={`ml-auto text-xs ${STATE_TEXT[state][0]}`}>● {state.replace(/_/g, " ").toLowerCase()}</span>
      </div>
      <div className="flex-1 min-h-0">{sub === "feed" ? <Feed /> : sub === "heat" ? <LiqHeatmap /> : sub === "clusters" ? <Clusters /> : <Diag />}</div>
    </div>
  );
}
