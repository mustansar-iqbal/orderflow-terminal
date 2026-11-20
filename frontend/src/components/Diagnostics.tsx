import { useFeedStatus } from "../lib/feedStatus";
import { useStore } from "../store";

export default function Diagnostics() {
  const { status, ws, wsReconnects, tradesReceived, mismatched, b2fMs, symbol, footprintGaps, wsError } = useStore();
  const feed = useFeedStatus();
  const m = status?.metrics;
  const rows: [string, string | number][] = [
    ["Feed status", `${feed.status} (${feed.detail})`],
    ["Binance market WS", m ? (m.upstream_connected.market ? "connected" : "DOWN") : "—"],
    ["Binance public (depth) WS", m ? (m.upstream_connected.public ? "connected" : "DOWN") : "—"],
    ["Backend WS", ws], ["Frontend reconnects", wsReconnects],
    ["Symbol", symbol], ["Active symbols", status?.active_symbols.join(", ") ?? "—"],
    ["Trades in (backend)", m?.trades_in ?? "—"], ["Trades received (UI)", tradesReceived],
    ["Processed events", m?.events_processed ?? "—"], ["Broadcast msgs", m?.broadcasts ?? "—"],
    ["Duplicates", m?.duplicates ?? "—"], ["Dropped", m?.dropped ?? "—"], ["Data gaps (agg id)", `${m?.gaps ?? "—"} (symbol: ${footprintGaps})`],
    ["Upstream reconnects (mkt/pub)", m ? `${m.reconnects.market}/${m.reconnects.public}` : "—"],
    ["Latency exchange→backend p50/p95", m ? `${m.latency_exchange_to_backend_ms.p50}/${m.latency_exchange_to_backend_ms.p95} ms` : "—"],
    ["Backend processing p50/p95", m ? `${m.latency_processing_ms.p50}/${m.latency_processing_ms.p95} ms` : "—"],
    ["Backend→UI last batch", b2fMs === null ? "—" : `${b2fMs} ms`],
    ["Queue utilisation", status ? `${(status.queue_util * 100).toFixed(1)}%` : "—"],
    ["Wrong-symbol msgs discarded", mismatched], ["Book state", status?.book_state ?? "—"],
    ["Backend uptime", m ? `${m.uptime_s}s` : "—"], ["Last error", m?.last_error || wsError || "none"],
  ];
  return (
    <div className="h-full overflow-y-auto columns-2 gap-8 px-2 text-[13px]">
      
      {rows.map(([k, v]) => <div key={k} className="flex justify-between px-2 mono break-inside-avoid"><span className="text-slate-400">{k}</span><span className="text-right">{String(v)}</span></div>)}
    </div>
  );
}
