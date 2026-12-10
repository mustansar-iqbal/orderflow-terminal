import { getS, useSettings } from "../lib/settings/store";
import { useNow } from "../lib/feedStatus";
import { ltClear, ltPause, ltResume, ltVisible } from "../lib/largeFeed";
import { live, useStore } from "../store";
import { ltCfg } from "../ws";

const t = (ms: number) => new Date(ms).toISOString().slice(11, 19);
const usd = (x: number) => (x >= 1e6 ? `${(x / 1e6).toFixed(2)}M` : `${(x / 1e3).toFixed(0)}k`);

export function TapePanel() {
  const s = useStore((x) => x.stats), mark = useStore((x) => x.mark), last = useStore((x) => x.lastPrice);
  const f = (n?: number, d = 2) => (n === undefined ? "—" : n.toFixed(d));
  return (
    <div className="px-4 py-2 mono text-[13px] grid grid-cols-[repeat(4,minmax(0,1fr))] gap-x-8 gap-y-1 max-w-3xl">
      <div className="col-span-4 text-slate-500 font-sans text-xs">Speed of Tape ({s?.window_s ?? 5}s window)</div>
      <span>trades/s</span><span className="text-right">{f(s?.trades_per_s, 1)}</span>
      <span>vol/s</span><span className="text-right">{f(s?.vol_per_s, 3)}</span>
      <span className="text-up">buy/s</span><span className="text-right text-up">{f(s?.buy_per_s, 3)}</span>
      <span className="text-down">sell/s</span><span className="text-right text-down">{f(s?.sell_per_s, 3)}</span>
      <span>Δ/s</span><span className="text-right">{f(s?.delta_per_s, 3)}</span>
      <span>Δ accel</span><span className="text-right">{f(s?.delta_accel, 3)}</span>
      <div className="col-span-4 text-slate-500 font-sans text-xs mt-2">Mark / Funding (Binance markPrice stream)</div>
      <span>mark</span><span className="text-right">{mark ? mark.mark.toFixed(live.precision) : "—"}</span>
      <span>last − mark</span><span className="text-right">{mark && last ? (last - mark.mark).toFixed(live.precision) : "—"}</span>
      <span>funding</span><span className="text-right">{mark ? `${(mark.funding * 100).toFixed(4)}%` : "—"}</span>
    </div>
  );
}

const btn = "px-2 py-0.5 rounded border border-slate-600 hover:bg-slate-700 text-xs";

/** Two strictly separate views. LIVE: executions detected after activation (never history). HISTORICAL: backend cache, clearly flagged. */
export function LargeTrades() {
  const feed = useStore((x) => x.ltFeed), mode = useStore((x) => x.ltMode), hist = useStore((x) => x.largeTrades), ws = useStore((x) => x.ws);
  const vals = useSettings((x) => x.values), now = useNow(1000);
  void vals; // re-render when filters change
  const minUsd = getS<number>("lt.minUsd"), sides = getS<string[]>("lt.sides"), pass = (x: { usd: number; side: string }) => x.usd >= minUsd && sides.includes(x.side);
  const set = useStore.getState().set, setFeed = (f: typeof feed) => set({ ltFeed: f });
  const isLive = mode === "live", list = (isLive ? ltVisible(feed, now, ltCfg()) : [...hist].reverse()).filter(pass);
  return (
    <div className="h-full overflow-hidden flex flex-col">
      <div className="px-3 py-1 text-xs flex flex-wrap items-center gap-2">
        {(["live", "historical"] as const).map((k) => (
          <button key={k} aria-pressed={mode === k} className={`${btn} ${mode === k ? "bg-slate-700 text-strong" : "text-slate-400"}`} onClick={() => set({ ltMode: k })}>{k === "live" ? "Live" : "Historical"}</button>
        ))}
        {isLive ? (
          <>
            <span className={`px-1.5 rounded font-semibold ${feed.paused ? "bg-amber-500/20 text-amber-300" : "bg-up/20 text-up"}`} title="Only executions detected after activation; nothing is replayed">
              {feed.paused ? "PAUSED" : "LIVE ONLY"} · since {t(feed.since)}Z
            </span>
            <button className={btn} onClick={() => setFeed(feed.paused ? ltResume(feed, live.lastAggId, Date.now()) : ltPause(feed))}>{feed.paused ? "Resume (from now)" : "Pause"}</button>
            <button className={btn} onClick={() => setFeed(ltClear(feed))}>Clear</button>
            <span className="text-slate-500">executed aggTrades above the backend threshold · {list.length} shown{feed.paused && feed.skipped ? ` · ${feed.skipped} missed while paused` : ""}</span>
          </>
        ) : (
          <span className="px-1.5 rounded font-semibold bg-amber-500/20 text-amber-300" title="Trades that already executed. Not live, not a signal.">HISTORICAL · already executed · not live</span>
        )}
        {ws !== "open" && <span className="px-1.5 rounded bg-red-500/20 text-red-300">Disconnected · live events are being missed</span>}
      </div>
      {isLive && feed.notices.slice(-2).map((n) => <div key={n.ts + n.text} className="px-3 text-xs text-amber-300">⚠ {t(n.ts)}Z {n.text}</div>)}
      <div className="flex-1 overflow-y-auto mono text-[13px]">
        {list.map((x) => (
          <div key={x.id} className={`flex justify-between px-2 ${x.side === "buy" ? "text-up" : "text-down"} ${isLive ? "" : "opacity-60"}`}>
            <span>{t(x.ts)}</span><span>{x.side.toUpperCase()}</span><span>{x.price}</span><span>{x.qty}</span><span>${usd(x.usd)}</span>
          </div>
        ))}
        {!list.length && <div className="px-2 text-slate-500">{isLive ? `Waiting for new executions… (live only: nothing before ${t(feed.since)}Z is shown)` : "no historical large trades recorded by the backend for this symbol"}</div>}
      </div>
    </div>
  );
}
