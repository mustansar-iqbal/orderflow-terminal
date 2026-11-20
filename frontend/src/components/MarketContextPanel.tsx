import { useMemo } from "react";
import { KIND_LABEL } from "../lib/orderflow";
import { DEFAULT_CTX, marketContext, type CtxState } from "../lib/context";
import { useNow } from "../lib/feedStatus";
import { getS, useSettings } from "../lib/settings/store";
import { useFlowSignals } from "../lib/useFlow";
import { live, useStore } from "../store";

const TONE: Record<CtxState, string> = { Bullish: "text-up", Bearish: "text-down", Neutral: "text-slate-200", "Conflicting evidence": "text-amber-400", "Insufficient data": "text-slate-400" };
const DOT = { 1: "bg-up", 0: "bg-slate-500", [-1]: "bg-down" } as const;

/** Rule-based, fully explained read of current conditions. It describes evidence; it is not a trade recommendation or a probability. */
export default function MarketContextPanel() {
  const { symbol, book, zones, largeTrades, liqs } = useStore(), rev = useStore((s) => s.rev), now = useNow(1000);
  const vals = useSettings((s) => s.values), calc = getS<boolean>("ctx.calc"), signals = useFlowSignals();
  const staleMs = getS<number>("diag.staleMs");
  const cfg = { ...DEFAULT_CTX, imbalance: getS<number>("ctx.imbalance"), trendBars: getS<number>("ctx.trendBars"), nearPct: getS<number>("ctx.nearPct"), recentMin: getS<number>("ctx.recentMin") };
  const r = useMemo(() => {
    if (!calc) return null;
    return marketContext({ klines: live.klines, imbalance: book?.imbalance ?? null, bookFresh: !!book && now - book.ts < staleMs, zones: zones && zones.symbol === symbol ? zones.zones : null,
      trades: largeTrades, liqs: liqs.filter((l) => l.symbol === symbol), signals, now }, cfg);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [calc, rev, book, zones, largeTrades, liqs, signals, Math.floor(now / 5000), symbol, JSON.stringify([vals["ctx.imbalance"], vals["ctx.trendBars"], vals["ctx.nearPct"], vals["ctx.recentMin"], staleMs])]);
  if (!r) return <div className="p-3 text-slate-400 text-sm">Market context calculation is switched off (Settings → Market Context).</div>;
  return (
    <div className="h-full overflow-y-auto px-4 py-2 text-xs">
      <div className="flex items-baseline gap-3"><span className={`text-xl font-semibold ${TONE[r.state]}`}>{r.state}</span><span className="text-slate-400">{symbol} · {r.summary}</span></div>
      <div className="mt-2 grid gap-1">
        {r.factors.map((f) => (
          <div key={f.id} className="grid grid-cols-[14px_190px_1fr] gap-2 items-start">
            <i className={`mt-1 w-2.5 h-2.5 rounded-full ${f.bias === null ? "border border-slate-600" : DOT[f.bias]}`} title={f.bias === null ? "no data — excluded from the vote" : f.bias === 1 ? "bullish reading" : f.bias === -1 ? "bearish reading" : "neutral / informational"} />
            <span className="text-slate-400">{f.name}</span>
            <span><span className="text-slate-100">{f.reading}</span>{f.detail && <span className="text-slate-500"> — {f.detail}</span>}</span>
          </div>))}
      </div>
      {signals.length > 0 && <div className="mt-2 text-slate-500">Latest flow signals: {signals.slice(-3).map((s) => `${KIND_LABEL[s.kind]} (${s.status})`).join(" · ")}</div>}
      <div className="mt-2 text-[11px] text-slate-600">Heuristic rule vote over the factors above, not a prediction and not a LONG/SHORT recommendation. Grey ring = factor has no data and is excluded.</div>
    </div>
  );
}
