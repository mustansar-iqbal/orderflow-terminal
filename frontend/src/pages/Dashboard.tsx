import { useEffect, useMemo, useState } from "react";
import { bedrockState } from "../components/ai/ConfirmRun";
import { Badge, Card, Empty, money, Notice, Page, Stat, utc, type Tone } from "../components/ui";
import { marketDataView, useFeedStatus, useNow } from "../lib/feedStatus";
import { totals } from "../lib/footprint";
import { INDICATOR_BY_ID } from "../lib/indicators";
import { computeIndicator } from "../lib/indicators/run";
import { liqStats } from "../lib/liq";
import { usePriceView } from "../lib/price";
import { Link } from "../lib/router";
import { summarize } from "../lib/ai/derive";
import { useAi } from "../lib/ai/store";
import { live, useStore } from "../store";

interface Ticker { c: number; o: number; h: number; l: number; q: number }
/** 24h stats from GET /api/tickers (stream-fed miniTicker). Polled every 10 s while this page is open. */
function useTicker(symbol: string): { t: Ticker | null; err: boolean } {
  const [s, setS] = useState<{ t: Ticker | null; err: boolean }>({ t: null, err: false });
  useEffect(() => {
    const ctl = new AbortController();
    const go = () => fetch("/api/tickers", { signal: ctl.signal }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((j: Record<string, Ticker>) => setS({ t: j[symbol] ?? null, err: false })).catch((e) => { if (e?.name !== "AbortError") setS({ t: null, err: true }); });
    go(); const i = setInterval(go, 10_000);
    return () => { ctl.abort(); clearInterval(i); };
  }, [symbol]);
  return s;
}

/** Last finite value of an existing registry indicator over the klines currently loaded (includes the forming candle). */
const last = (id: string, k: typeof live.klines) => {
  const def = INDICATOR_BY_ID[id], r = computeIndicator(def, { params: Object.fromEntries(def.params.map((p) => [p.key, p.def])), colors: {} }, k);
  if (!r.ok) return null;
  const rows = r.rows.v ?? []; for (let i = rows.length - 1; i >= 0; i--) if (Number.isFinite(rows[i].value)) return rows[i].value as number;
  return null;
};
const TONE_OF = { LIVE: "ok", DEGRADED: "warn", CONNECTING: "info", RECONNECTING: "warn", "STALE DATA": "warn", DISCONNECTED: "bad", ERROR: "bad" } as Record<string, Tone>;

export default function Dashboard() {
  const { symbol, interval, ws, status, stats, book, liqs } = useStore(), rev = useStore((s) => s.rev);
  const pv = usePriceView(), feed = useFeedStatus(), mv = marketDataView(feed.status, status?.market_data), now = useNow(1000);
  const { t, err } = useTicker(symbol), { health, healthChecked, runs } = useAi(), st = bedrockState(health);
  const f = (x: number | null) => (x === null ? "—" : x.toFixed(pv.decimals));
  const ind = useMemo(() => { const k = live.klines; return { rsi: last("rsi", k), ema: last("ema", k), n: k.length }; }, [rev, symbol, interval]); // eslint-disable-line react-hooks/exhaustive-deps
  const fp = useMemo(() => { const c = [...live.fp.values()].sort((a, b) => a.t - b.t).at(-1); return c ? totals(c) : null; }, [rev]); // eslint-disable-line react-hooks/exhaustive-deps
  const sl = useMemo(() => liqs.filter((x) => x.symbol === symbol), [liqs, symbol]), ls = liqStats(sl, now);
  const chg = t ? ((t.c - t.o) / t.o) * 100 : null, latest = runs[0] ? summarize(runs[0]) : null;
  const above = ind.ema !== null && pv.value !== null ? (pv.value >= ind.ema ? "above" : "below") : null;
  const bookAge = book ? now - book.ts : null;
  return (
    <Page title={`Dashboard · ${symbol}`} subtitle="Live overview from the terminal backend and AI service. Values that are unavailable show “—”, never a placeholder number.">
      {pv.state !== "LIVE" && <Notice>Price is {pv.state}: {pv.detail}. Figures below may be stale.</Notice>}
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        <Card title="Market" right={<Link to="/market" className="text-accent normal-case">Chart →</Link>}>
          <div className="grid grid-cols-2 gap-3">
            <Stat label={`${pv.label} price`} value={f(pv.value)} sub={<Badge tone={pv.state === "LIVE" ? "ok" : "warn"}>{pv.state}</Badge>} tone={pv.state === "LIVE" ? "text-accent" : "text-slate-500"} />
            <Stat label="24h change" value={chg === null ? "—" : `${chg >= 0 ? "+" : ""}${chg.toFixed(2)}%`} tone={chg === null ? undefined : chg >= 0 ? "text-up" : "text-down"} sub={err ? "tickers endpoint unavailable" : t ? undefined : "no ticker yet"} />
            <Stat label="24h volume (quote)" value={t ? money(t.q) : "—"} sub={t ? `H ${t.h} · L ${t.l}` : undefined} />
            <Stat label="Timeframe" value={interval} sub={`${ind.n} candles loaded`} />
          </div>
        </Card>
        <Card title="Connections">
          <div className="flex flex-col gap-1.5 text-xs">
            <div className="flex justify-between"><span>Market feed</span><Badge tone={TONE_OF[mv.badge] ?? "mute"} title={mv.note || feed.detail}>{mv.badge}</Badge></div>
            <div className="flex justify-between"><span>Backend (WebSocket)</span><Badge tone={ws === "open" ? "ok" : "bad"}>{ws}</Badge></div>
            <div className="flex justify-between"><span>AI service</span>{!healthChecked ? <Badge>checking</Badge> : health ? <Badge tone="ok">reachable</Badge> : <Badge tone="bad">unreachable</Badge>}</div>
            <div className="flex justify-between"><span>Bedrock</span><Badge tone={st === "enabled" ? "ok" : st === "unknown" ? "mute" : "warn"}>{st}</Badge></div>
            <div className="flex justify-between"><span>Execution mode</span><b className={health ? "text-up" : "text-slate-500"}>{health?.execution_mode ?? "—"}</b></div>
            <div className="flex justify-between"><span>Last backend event</span><span className="mono">{status?.last_event_ms ? utc(status.last_event_ms).slice(11) : "—"}</span></div>
          </div>
        </Card>
        <Card title="Trend & indicators" right={<Link to="/market" className="text-accent normal-case">Indicators →</Link>}>
          {ind.n < 2 ? <Empty>No candles loaded yet.</Empty> : <div className="grid grid-cols-2 gap-3">
            <Stat label="RSI (14)" value={ind.rsi === null ? "—" : ind.rsi.toFixed(1)} sub={ind.rsi === null ? "needs more candles" : ind.rsi > 70 ? "overbought zone" : ind.rsi < 30 ? "oversold zone" : "neutral zone"} />
            <Stat label="EMA (21)" value={f(ind.ema)} sub={above ? `price ${above} EMA` : "needs more candles"} />
          </div>}
          <p className="text-[11px] text-slate-500 mt-2">Computed by the terminal's own indicator library on the loaded {interval} candles (includes the forming one).</p>
        </Card>
        <Card title="Latest AI analysis" right={<Link to="/ai-intelligence" className="text-accent normal-case">Open →</Link>}>
          {latest ? <div className="flex flex-col gap-1"><div className="flex items-center gap-2"><b className={`text-xl ${latest.decision === "LONG" ? "text-up" : latest.decision === "SHORT" ? "text-down" : "text-amber-400"}`}>{latest.decision}</b><Badge tone={latest.status === "COMPLETE" ? "ok" : "warn"}>{latest.status}</Badge></div>
            <span className="text-xs text-slate-400">{utc(latest.createdAt)} · {latest.calls} model calls</span><span className="mono text-[11px] text-slate-500 truncate" title={latest.id}>{latest.id}</span></div>
            : <Empty>No analysis run from this browser yet.</Empty>}
        </Card>
      </div>
      <div className="grid gap-3 md:grid-cols-3">
        <Card title="Orderflow" right={<Link to="/orderflow" className="text-accent normal-case">Footprint →</Link>}>
          {!stats && !fp ? <Empty>No orderflow data yet.</Empty> : <div className="grid grid-cols-2 gap-3">
            <Stat label={`Delta/s (${stats?.window_s ?? "—"}s)`} value={stats ? stats.delta_per_s.toFixed(3) : "—"} tone={stats ? (stats.delta_per_s >= 0 ? "text-up" : "text-down") : undefined} />
            <Stat label="Trades/s" value={stats ? stats.trades_per_s.toFixed(1) : "—"} />
            <Stat label="Current candle Δ" value={fp ? fp.delta.toFixed(2) : "—"} sub={fp ? `vol ${fp.volume.toFixed(2)}` : "no executed-trade coverage for this candle"} />
            <Stat label="Candles with trades" value={live.fp.size} sub={live.coverageStart ? `since ${utc(live.coverageStart).slice(5, 16)}Z (live window only)` : "coverage start unknown"} />
          </div>}
        </Card>
        <Card title="Order book (live only)" right={<Link to="/orderbook" className="text-accent normal-case">Depth →</Link>}>
          {!book ? <Empty>{status?.book_state === "waiting_snapshot" ? "Synchronising with the depth snapshot…" : "No order book yet."}</Empty> : <div className="grid grid-cols-2 gap-3">
            <Stat label="Spread" value={book.spread} /><Stat label="Imbalance (10)" value={book.imbalance === null ? "—" : `${(book.imbalance * 100).toFixed(0)}%`} />
            <Stat label="Freshness" value={`${((bookAge ?? 0) / 1000).toFixed(1)}s`} tone={(bookAge ?? 0) > 5000 ? "text-amber-400" : undefined} sub="no history is kept" />
            <Stat label="Resyncs / gaps" value={`${book.resyncs} / ${book.gaps}`} />
          </div>}
        </Card>
        <Card title="Liquidations (observed only)" right={<Link to="/liquidations" className="text-accent normal-case">Details →</Link>}>
          {!sl.length ? <Empty>No liquidation events observed for {symbol} yet. Total is unavailable, not zero.</Empty> : <div className="grid grid-cols-2 gap-3">
            <Stat label="Long liq. $" value={`$${money(ls.long)}`} sub={`${ls.nLong} events`} tone="text-down" /><Stat label="Short liq. $" value={`$${money(ls.short)}`} sub={`${ls.nShort} events`} tone="text-up" /></div>}
          <p className="text-[11px] text-amber-300 mt-2">Observed events only: informational context, not reliable directional evidence.</p>
        </Card>
      </div>
      <Card title="Recent AI analyses" right={<Link to="/history" className="text-accent normal-case">History →</Link>}>
        {!runs.length ? <Empty>None yet. The service keeps results in memory only; this list is this browser's cache.</Empty> : (
          <table className="w-full text-xs mono"><thead className="text-slate-500 text-left"><tr><th>Time (UTC)</th><th>Decision</th><th>Status</th><th>Run</th></tr></thead>
            <tbody>{runs.slice(0, 5).map(summarize).map((s) => <tr key={s.id} className="border-t border-line/50"><td>{utc(s.createdAt)}</td><td>{s.decision}</td><td>{s.status}</td><td className="truncate">{s.id.slice(0, 12)}…</td></tr>)}</tbody></table>)}
      </Card>
    </Page>
  );
}
