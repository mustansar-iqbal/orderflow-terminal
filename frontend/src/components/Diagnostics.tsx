import { useState } from "react";
import { useFeedStatus, useNow } from "../lib/feedStatus";
import { usePriceView } from "../lib/price";
import { useStore } from "../store";

export default function Diagnostics() {
  const { status, ws, wsReconnects, tradesReceived, mismatched, b2fMs, symbol, footprintGaps, wsError, partialKlines } = useStore();
  const feed = useFeedStatus();
  const m = status?.metrics, pv = usePriceView(), now = useNow(1000), pb = status?.price;
  const [chk, setChk] = useState<Record<string, unknown> | null>(null), [chkErr, setChkErr] = useState("");
  const verify = () => fetch(`/api/price-check?symbol=${symbol}`).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`)))).then((j) => { setChk(j); setChkErr(""); }).catch((e) => setChkErr(String(e)));
  const age = (ms?: number) => (ms ? `${((now - ms) / 1000).toFixed(1)}s ago` : "never");
  const f = (x: number | null | undefined) => (x == null ? "—" : x.toFixed(pv.decimals));
  const stage = (k: string) => pb?.stages?.[k];
  const diff = pv.value !== null && pb?.last != null && pv.source === "last" ? pv.value - pb.last : null;
  const rows: [string, string | number][] = [
    ["Feed status", `${feed.status} (${feed.detail})`],
    ["— PRICE —", ""],
    ["Selected price source", `${pv.label} (${pv.source === "last" ? "last executed aggTrade" : pv.source === "mark" ? "markPrice stream" : "bookTicker mid"})`],
    ["Displayed price / state", `${f(pv.value)} · ${pv.state}`],
    ["Last traded price (aggTrade)", f(pb?.last)], ["Last trade — exchange time", pb?.last_trade_ms ? `${new Date(pb.last_trade_ms).toISOString().slice(11, 23)} (${age(pb.last_trade_ms)})` : "—"],
    ["Last trade — backend receive", pb?.last_trade_recv_ms ? new Date(pb.last_trade_recv_ms).toISOString().slice(11, 23) : "—"],
    ["Mark price", f(pb?.mark?.mark)], ["Index price", f(pb?.mark?.index)], ["Mark − index", pb?.mark ? f(pb.mark.mark - pb.mark.index) : "—"],
    ["Best bid / ask", `${f(pb?.bbo?.bid)} / ${f(pb?.bbo?.ask)}`], ["Last − mid", pv.midDiffBps === null ? "—" : `${pv.midDiffBps.toFixed(2)} bps`],
    ["Frontend − backend price", diff === null ? "—" : f(diff)], ["Price validation", pv.state === "LIVE" ? (pv.detail.startsWith("last vs mid") ? `DIVERGED: ${pv.detail}` : "OK: fresh events, no divergence") : `${pv.state}: ${pv.detail}`],
    ["— PIPELINE STAGES (last event) —", ""],
    ...(["aggTrade", "bookTicker", "markPrice", "kline", "depth"] as const).map((k): [string, string] => [`Binance ${k}`, stage(k) ? `${age(stage(k)!.recv_ms)} · exch ${new Date(stage(k)!.exch_ms || 0).toISOString().slice(11, 23)} · n=${stage(k)!.count}` : "no event yet"]),
    ["Partial candles (missing 1m source)", partialKlines.length],
    ["— CONNECTION —", ""],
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
      <div className="break-inside-avoid px-2 pb-1">
        <button onClick={verify} className="px-2 py-0.5 rounded border border-line text-accent hover:bg-line">Verify price vs Binance REST</button>
        {chkErr && <span className="ml-2 text-down">{chkErr}</span>}
        {chk && <VerifyResult r={chk as never} dec={pv.decimals} />}
      </div>
      {rows.map(([k, v]) => <div key={k} className="flex justify-between px-2 mono break-inside-avoid"><span className="text-slate-400">{k}</span><span className="text-right">{String(v)}</span></div>)}
    </div>
  );
}

interface Check { verdict: string; last: { stream: number | null; rest: number; diff_ticks: number | null; diff_bps: number | null; stream_age_ms: number | null }; mark: { mark_diff: number | null; index_diff: number | null }; bbo: { bid_diff: number | null; ask_diff: number | null }; rest_latency_ms: number }
const VerifyResult = ({ r, dec }: { r: Check; dec: number }) => (
  <div className="mono mt-1 text-xs" data-testid="price-check">
    <b className={r.verdict === "MATCH" ? "text-up" : "text-down"}>{r.verdict}</b> · stream {r.last.stream?.toFixed(dec)} vs REST {r.last.rest.toFixed(dec)} ({r.last.diff_ticks} ticks, {r.last.diff_bps} bps) · mark Δ {r.mark.mark_diff?.toFixed(dec) ?? "—"} · index Δ {r.mark.index_diff?.toFixed(dec) ?? "—"} · bid Δ {r.bbo.bid_diff?.toFixed(dec) ?? "—"} · ask Δ {r.bbo.ask_diff?.toFixed(dec) ?? "—"} · REST {r.rest_latency_ms}ms
  </div>
);
