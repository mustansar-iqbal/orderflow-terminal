import { createChart, type IChartApi, type ISeriesApi, type SeriesMarker, type Time, type UTCTimestamp } from "lightweight-charts";
import { useEffect, useRef, useState } from "react";
import { api, type RunResult, type Trade } from "../../lib/backtest/api";
import { INTERVAL_MS } from "../../lib/footprint";
import { chartColors, lwTheme, useChartColors } from "../../lib/theme";
import { Empty, Notice, num } from "../ui";

const WINDOW = 90_000, HALF = 5_000; // candles: default chart window / half-window around a selected trade (endpoint limit is 100k)

const UP = "#26a69a", DN = "#ef5350";
const day = (ms: number) => new Date(ms).toISOString().slice(5, 10);

/** Polyline / area chart on a shared time axis. `area` fills to the baseline (used for drawdown). */
export function LineChart({ t, y, color = "#f0b90b", area = false, unit = "", height = 150, baseline }: { t: number[]; y: number[]; color?: string; area?: boolean; unit?: string; height?: number; baseline?: number }) {
  if (y.length < 2) return <Empty>Not enough points.</Empty>;
  const W = 1000, H = height, P = 4, lo = Math.min(...y, baseline ?? Infinity), hi = Math.max(...y, baseline ?? -Infinity), span = hi - lo || 1;
  const X = (i: number) => P + (i / (y.length - 1)) * (W - 2 * P), Y = (v: number) => H - P - ((v - lo) / span) * (H - 2 * P);
  const pts = y.map((v, i) => `${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join(" "), base = Y(baseline ?? lo);
  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="w-full" style={{ height }} role="img" aria-label="chart">
        {baseline !== undefined && <line x1={0} x2={W} y1={base} y2={base} stroke="#475569" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />}
        {area && <polygon points={`${X(0)},${base} ${pts} ${X(y.length - 1)},${base}`} fill={color} opacity={0.25} />}
        <polyline points={pts} fill="none" stroke={color} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="absolute top-0 right-1 mono text-[10px] text-slate-400">{num(hi)}{unit}</div>
      <div className="absolute bottom-3 right-1 mono text-[10px] text-slate-400">{num(lo)}{unit}</div>
      <div className="flex justify-between mono text-[10px] text-slate-500"><span>{day(t[0])}</span><span>{day(t[t.length - 1])}</span></div>
    </div>
  );
}

/** Signed bars (green up / red down) with labels; used for monthly, daily, session, side and R-distribution charts. */
export function Bars({ items, unit = "", height = 130 }: { items: { label: string; value: number }[]; unit?: string; height?: number }) {
  if (!items.length) return <Empty>No data.</Empty>;
  const max = Math.max(...items.map((i) => Math.abs(i.value)), 1e-9), n = items.length, w = 1000 / n, mid = height / 2;
  return (
    <div>
      <svg viewBox={`0 0 1000 ${height}`} preserveAspectRatio="none" className="w-full" style={{ height }} role="img" aria-label="bar chart">
        <line x1={0} x2={1000} y1={mid} y2={mid} stroke="#475569" vectorEffect="non-scaling-stroke" />
        {items.map((it, i) => { const h = (Math.abs(it.value) / max) * (mid - 3); return (
          <rect key={i} x={i * w + w * 0.1} width={w * 0.8} y={it.value >= 0 ? mid - h : mid} height={Math.max(h, 0.5)} fill={it.value >= 0 ? UP : DN}><title>{`${it.label}: ${num(it.value)}${unit}`}</title></rect>); })}
      </svg>
      <div className="flex mono text-[10px] text-slate-500 overflow-hidden">{items.length <= 14 ? items.map((it, i) => <span key={i} className="flex-1 text-center truncate">{it.label}</span>)
        : <><span>{items[0].label}</span><span className="ml-auto">{items[n - 1].label}</span></>}</div>
    </div>
  );
}

/** Real candles from the local cache with every entry/exit of the run as a marker; a selected trade is zoomed to and gets stop/target lines. */
export function TradeChart({ run, selected, trades }: { run: RunResult; selected: Trade | null; trades: Trade[] }) {
  const host = useRef<HTMLDivElement>(null), chart = useRef<IChartApi | null>(null), series = useRef<ISeriesApi<"Candlestick"> | null>(null), lines = useRef<ReturnType<ISeriesApi<"Candlestick">["createPriceLine"]>[]>([]);
  const [err, setErr] = useState<string | null>(null), [loading, setLoading] = useState(true), tf = useRef(0), candles = useRef<number[][]>([]);
  const ms = INTERVAL_MS[run.interval] ?? 300_000, cc = useChartColors();
  useEffect(() => { chart.current?.applyOptions(lwTheme(cc)); }, [cc.bg, cc.grid, cc.border, cc.axis]);
  // The candles endpoint caps at 100k per request, so a long run shows its most recent WINDOW candles first and re-centres on a trade when one outside is selected.
  const [win, setWin] = useState({ from: Math.max(run.start, run.end - WINDOW * ms), to: run.end });
  useEffect(() => { setWin({ from: Math.max(run.start, run.end - WINDOW * ms), to: run.end }); }, [run.id, run.start, run.end, ms]);
  useEffect(() => {
    const th = lwTheme(chartColors());
    const c = createChart(host.current!, { autoSize: true, layout: th.layout, grid: th.grid, timeScale: { ...th.timeScale, timeVisible: true }, rightPriceScale: th.rightPriceScale });
    chart.current = c; series.current = c.addCandlestickSeries({ upColor: UP, downColor: DN, wickUpColor: UP, wickDownColor: DN, borderVisible: false });
    return () => { c.remove(); chart.current = series.current = null; };
  }, []);
  useEffect(() => {
    let live = true; setLoading(true); setErr(null);
    api.candles(run.symbol, run.interval, win.from, win.to + 1).then((rows) => {
      if (!live || !series.current) return;
      candles.current = rows; tf.current = ms;
      series.current.setData(rows.map((r) => ({ time: (r[0] / 1000) as UTCTimestamp, open: r[1], high: r[2], low: r[3], close: r[4] })));
      chart.current?.timeScale().fitContent();
    }).catch((e: Error) => live && setErr(e.message)).finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [run.id, run.symbol, run.interval, win.from, win.to, ms]);
  useEffect(() => { // a trade outside the loaded window: load a window around it (a multi-year run is far too big to load at once)
    if (selected && (selected.entry_t < win.from || selected.exit_t > win.to)) setWin({ from: Math.max(run.start, selected.entry_t - HALF * ms), to: Math.min(run.end, selected.exit_t + HALF * ms) });
  }, [selected]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { // markers follow the (filtered) trade list; times snap to the candle open that contains the fill
    const s = series.current; if (!s) return;
    const snap = (t: number) => ((t - (t % ms)) / 1000) as UTCTimestamp;
    const m: SeriesMarker<Time>[] = trades.filter((t) => t.entry_t >= win.from && t.exit_t <= win.to).flatMap((t) => [
      { time: snap(t.entry_t), position: t.side === "long" ? "belowBar" : "aboveBar", shape: t.side === "long" ? "arrowUp" : "arrowDown", color: t.side === "long" ? UP : DN, text: `#${t.id}` } as SeriesMarker<Time>,
      { time: snap(t.exit_t), position: t.side === "long" ? "aboveBar" : "belowBar", shape: "circle", color: t.net_pnl > 0 ? UP : DN, text: t.exit_reason } as SeriesMarker<Time>]);
    s.setMarkers(m.sort((a, b) => (a.time as number) - (b.time as number)));
  }, [trades, loading, win, ms]);
  useEffect(() => {
    const s = series.current, c = chart.current; if (!s || !c) return;
    lines.current.forEach((l) => s.removePriceLine(l)); lines.current = [];
    if (!selected || loading || !candles.current.length || selected.entry_t < win.from || selected.exit_t > win.to) return;
    const add = (price: number, color: string, title: string) => lines.current.push(s.createPriceLine({ price, color, title, lineWidth: 1, lineStyle: 2, axisLabelVisible: true }));
    add(selected.entry_price, "#e2e8f0", "entry"); add(selected.stop, DN, "SL"); if (selected.take_profit !== null) add(selected.take_profit, UP, "TP");
    const pad = Math.max(40 * ms, (selected.exit_t - selected.entry_t) * 2);
    try { c.timeScale().setVisibleRange({ from: ((selected.entry_t - pad) / 1000) as UTCTimestamp, to: ((selected.exit_t + pad) / 1000) as UTCTimestamp }); } catch { c.timeScale().fitContent(); }
  }, [selected, loading, win]);
  return (
    <div className="relative">
      <div ref={host} className="h-[380px] w-full" />
      {loading && <div role="status" className="absolute inset-0 grid place-items-center text-slate-400 text-xs">Loading candles…</div>}
      {err && <div className="absolute inset-x-0 top-0"><Notice tone="bad">Candles unavailable: {err}</Notice></div>}
    </div>
  );
}
