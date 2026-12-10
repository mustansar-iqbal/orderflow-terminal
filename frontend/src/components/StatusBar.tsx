import { subscribe } from "../ws";
import { marketDataView, useFeedStatus, useNow } from "../lib/feedStatus";
import { useStore } from "../store";
import { usePriceView } from "../lib/price";
import PresetPicker from "./PresetPicker";
import SymbolPicker from "./SymbolPicker";

const COLORS: Record<string, string> = {
  LIVE: "bg-up/90 text-black", DEGRADED: "bg-amber-500 text-black", CONNECTING: "bg-sky-600", RECONNECTING: "bg-amber-500 text-black",
  "STALE DATA": "bg-orange-500 text-black", DISCONNECTED: "bg-slate-600", ERROR: "bg-down",
};
const INTERVALS = ["1m", "2m", "3m", "5m", "15m", "30m", "1h", "4h", "1d"];
const VIEWS = [["chart", "Chart"], ["footprint", "Footprint"], ["split", "Split"]] as const;

const Dot = ({ label, ok }: { label: string; ok: boolean }) => (
  <span className="flex items-center gap-1.5"><i className={`inline-block w-2 h-2 rounded-full ${ok ? "bg-up" : "bg-down"}`} />{label}</span>
);

export default function StatusBar() {
  const { symbol, interval, group, ws, status, b2fMs, tradesReceived, wsReconnects, lastTradeTs, view, partialKlines } = useStore();
  const feed = useFeedStatus();
  const mv = marketDataView(feed.status, status?.market_data);
  const now = useNow(1000);
  const m = status?.metrics, up = m?.upstream_connected;
  const pv = usePriceView(), fmt = (x: number | null) => (x === null ? "—" : x.toFixed(pv.decimals));
  return (
    <header className="bg-panel border-b border-line">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 min-h-12 py-1">
        <SymbolPicker />
        <span className="flex items-baseline gap-1.5" title={`${pv.label} price · ${pv.state} · ${pv.detail}`}>
          <span className={`mono text-2xl font-semibold ${pv.state === "LIVE" ? "text-accent" : "text-slate-500 line-through decoration-1"}`}>{fmt(pv.value)}</span>
          <span className="text-[10px] font-bold tracking-wide text-slate-400">{pv.label}</span>
          {pv.state !== "LIVE" && <span className="text-[10px] font-bold px-1 rounded bg-orange-500 text-black">{pv.state === "DISCONNECTED" ? "DISCONNECTED · stale" : pv.state}</span>}
        </span>
        <div className="flex gap-0.5 bg-bg rounded p-0.5" role="tablist" aria-label="Timeframe">
          {INTERVALS.map((i) => (
            <button key={i} onClick={() => subscribe(symbol, i, group)}
              className={`px-2.5 py-1 rounded text-sm ${i === interval ? "bg-line text-accent font-semibold" : "text-slate-400 hover:text-strong"}`}>{i}</button>
          ))}
        </div>
        <div className="flex gap-0.5 bg-bg rounded p-0.5">
          {VIEWS.map(([v, label]) => (
            <button key={v} onClick={() => { useStore.getState().set({ view: v }); localStorage.setItem("view", v); }}
              className={`px-3 py-1 rounded text-sm ${v === view ? "bg-line text-accent font-semibold" : "text-slate-400 hover:text-strong"}`}>{label}</button>
          ))}
        </div>
        <label className="flex items-center gap-1.5 text-slate-400" title="Footprint price grouping (× tick size)">Group
          <select value={group} onChange={(e) => subscribe(symbol, interval, +e.target.value)} className="bg-bg border border-line rounded px-1 py-0.5 text-slate-200">
            {[1, 2, 5, 10, 20, 50, 100].map((g) => <option key={g} value={g}>{g}×</option>)}
          </select>
        </label>
        <span className="ml-auto"><PresetPicker /></span>
        <span className={`px-3 py-1 rounded font-bold text-sm ${COLORS[mv.badge]}`} title={mv.note || feed.detail}>{mv.badge}</span>
      </div>
      <div className="flex items-center gap-5 px-3 h-7 text-xs text-slate-400 border-t border-line/60 whitespace-nowrap overflow-x-auto">
        <Dot label="WebSocket" ok={mv.wsOk ?? (!!up?.market && !!up?.public)} />
        {mv.rest !== "unknown" && <Dot label={mv.restLabel} ok={mv.rest === "ok"} />}
        {mv.degraded && <span className="text-amber-400" role="status" title={mv.note}>{mv.warning}</span>}
        <Dot label="Backend" ok={ws === "open"} />
        <Dot label="Frontend" ok={ws === "open" && feed.status !== "STALE DATA"} />
        <span title="Mark and index come from the markPrice stream, bid/ask from bookTicker; the big price is the last executed trade">
          mark <b className="mono text-slate-200">{fmt(pv.mark)}</b> · index <b className="mono text-slate-200">{fmt(pv.index)}</b> · bid <b className="mono text-up">{fmt(pv.bid)}</b> ask <b className="mono text-down">{fmt(pv.ask)}</b>
        </span>
        {partialKlines.length > 0 && <span className="text-amber-400" title="Some candles on this timeframe were built from fewer 1m candles than needed (a source minute is missing)">⚠ {partialKlines.length} partial {interval} candle{partialKlines.length > 1 ? "s" : ""}</span>}
        <span>last event <b className="mono text-slate-200">{feed.ageMs !== null ? `${(feed.ageMs / 1000).toFixed(1)}s` : "—"}</b></span>
        <span>last trade <b className="mono text-slate-200">{lastTradeTs ? `${((now - lastTradeTs) / 1000).toFixed(1)}s ago` : "—"}</b></span>
        <span>trades <b className="mono text-slate-200">{tradesReceived}</b></span>
        <span>latency ex→be <b className="mono text-slate-200">{m?.latency_exchange_to_backend_ms.p50 ?? "—"}ms</b> · be→ui <b className="mono text-slate-200">{b2fMs ?? "—"}ms</b></span>
        <span>reconnects <b className="mono text-slate-200">{wsReconnects}/{(m?.reconnects.market ?? 0) + (m?.reconnects.public ?? 0)}</b></span>
      </div>
    </header>
  );
}
