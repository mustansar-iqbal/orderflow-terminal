import { useMemo } from "react";
import ErrorBoundary from "../components/ErrorBoundary";
import FootprintCanvas from "../components/FootprintCanvas";
import OrderFlowTable from "../components/OrderFlowTable";
import { Badge, Notice, Stat, utc } from "../components/ui";
import { coverageOf } from "../lib/footprint";
import { subscribe } from "../ws";
import { live, useStore } from "../store";

const INTERVALS = ["1m", "2m", "3m", "5m", "15m", "30m", "1h", "4h", "1d"], sel = "bg-bg border border-line rounded px-1 h-7 text-slate-200";

export default function Orderflow() {
  const { symbol, interval, group, status, footprintGaps, partialKlines, snapshotReady } = useStore(), rev = useStore((s) => s.rev);
  const cov = useMemo(() => { const c = { full: 0, partial: 0, none: 0 }; for (const k of live.klines) c[coverageOf(k[0], live.fp.has(k[0]), live.coverageStart)]++; return c; }, [rev]); // eslint-disable-line react-hooks/exhaustive-deps
  const m = status?.metrics, md = status?.market_data, n = live.klines.length;
  return (
    <div className="h-full flex flex-col min-h-0">
      <div className="shrink-0 border-b border-line bg-panel px-3 py-2 flex flex-wrap items-center gap-x-4 gap-y-2">
        <h1 className="text-base font-semibold">Orderflow / Footprint · {symbol}</h1>
        <label className="text-slate-400 flex items-center gap-1">Timeframe<select className={sel} value={interval} onChange={(e) => subscribe(symbol, e.target.value, group)}>{INTERVALS.map((i) => <option key={i}>{i}</option>)}</select></label>
        <label className="text-slate-400 flex items-center gap-1" title="Footprint price grouping (× tick size)">Group<select className={sel} value={group} onChange={(e) => subscribe(symbol, interval, +e.target.value)}>{[1, 2, 5, 10, 20, 50, 100].map((g) => <option key={g} value={g}>{g}×</option>)}</select></label>
        <span className="flex items-center gap-1.5 text-xs flex-wrap"><Badge tone="ok" title="every cell comes from executed aggTrades">full {cov.full}</Badge><Badge tone="warn" title="candle opened before the terminal's trade history began">partial {cov.partial}</Badge><Badge tone="mute" title="no executed trades held for this candle: never synthesised from OHLCV">no trades {cov.none}</Badge><span className="text-slate-500">of {n} loaded candles</span></span>
      </div>
      <div className="shrink-0 px-3 py-2 flex flex-col gap-2">
        {live.coverageStart === null && snapshotReady && <Notice>Trade coverage start is unknown: no candle can be called fully covered.</Notice>}
        {(cov.partial > 0 || cov.none > 0) && <Notice tone="info">Footprint cells exist only for trades this terminal actually received (REST backfill of ~20k aggTrades plus the live stream, about 2 days max). Older candles are <b>partial</b> or <b>no trades</b> by design, not a bug. Do not treat them as verified order flow. The verified / incomplete / unverified classification used for AI evidence is computed by the AI snapshot collector, not shown here.</Notice>}
        {(footprintGaps > 0 || (m?.gaps ?? 0) > 0) && <Notice>Missing-trade gaps detected: footprint {footprintGaps}, backend session {m?.gaps ?? 0} (aggTrade ids skipped). Affected candles may under-report volume.</Notice>}
        {partialKlines.length > 0 && <Notice>{partialKlines.length} {interval} candle(s) were built from fewer 1m candles than required (a source minute is missing).</Notice>}
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3 text-xs">
          <Stat label="Coverage start" value={live.coverageStart ? utc(live.coverageStart).slice(5, 16) + "Z" : "unknown"} /><Stat label="Candles with trades" value={live.fp.size} />
          <Stat label="Trade gaps (session)" value={m?.gaps ?? "—"} /><Stat label="Duplicates ignored" value={m?.duplicates ?? "—"} /><Stat label="History / backfill" value={md ? `${md.history.status} / ${md.backfill.status}` : "—"} />
        </div>
      </div>
      <div className="flex-1 min-h-[260px] border-y border-line"><ErrorBoundary label="Footprint"><FootprintCanvas /></ErrorBoundary></div>
      <div className="shrink-0 h-56 flex flex-col bg-panel"><div className="px-3 h-7 shrink-0 flex items-center text-xs uppercase text-slate-400 border-b border-line">Per-candle order flow (delta, imbalance, coverage)</div><div className="flex-1 min-h-0"><ErrorBoundary label="Order flow table"><OrderFlowTable /></ErrorBoundary></div></div>
    </div>
  );
}
