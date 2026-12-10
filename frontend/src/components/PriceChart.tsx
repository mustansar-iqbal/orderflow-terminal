import { createChart, IChartApi, ISeriesApi, MouseEventParams, SeriesMarker, Time, UTCTimestamp } from "lightweight-charts";
import { useEffect, useRef, useState } from "react";
import { imbalances, INTERVAL_MS, klineDelta } from "../lib/footprint";
import { tailSync } from "../lib/klines";
import { useFeedStatus, useNow } from "../lib/feedStatus";
import { loadOlder, subscribe } from "../ws";
import { Kline, LiqOverlays, live, useStore } from "../store";
import LiqOverlay from "./LiqOverlay";
import SrOverlay from "./SrOverlay";
import FootprintLayer, { FootprintBar } from "./FootprintLayer";
import ProfileLayer from "./ProfileLayer";
import LevelsLayer from "./LevelsLayer";
import AuctionMenu from "./AuctionMenu";
import DrawingCanvas from "./DrawingCanvas";
import CandleTimer from "./CandleTimer";
import DrawingToolbar from "./DrawingToolbar";
import { alignScales, resetScales, schedule as alignSchedule } from "../lib/alignScales";
import { setHoverLine, useHoverLine } from "../lib/hoverLine";
import { IndicatorLegend, IndicatorOverlays, IndicatorPanes } from "./IndicatorLayer";
import { Splitter } from "../lib/layout";
import { useIndLayout } from "../lib/indicators/layout";
import { groupPanes } from "../lib/indicators/panes";
import { useIndicators } from "../lib/indicators/store";
import { getS, useSetting, useSettings } from "../lib/settings/store";
import { chartColors, lwTheme, useChartColors, type ChartColors } from "../lib/theme";
import { KIND_LABEL, type SignalKind } from "../lib/orderflow";
import { useFlowSignals } from "../lib/useFlow";
import { useUi } from "../lib/ui";

import { SrOverlays } from "../store";
import { input, isAway, makeAnchor, restoreRange, viewRange, type Anchor } from "../lib/viewport";

const OVERLAYS: [keyof LiqOverlays, string, string][] = [
  ["markers", "Liq", "Liquidation markers (merged per candle)"], ["large", "Large", "Large liquidations (≥ $100K per candle)"],
  ["zones", "Zones", "LONG/SHORT liquidation zones: busiest price bins of observed events"], ["clusters", "Clusters", "Liquidation cluster bands"],
];

const SR_OVERLAYS: [keyof SrOverlays, string, string][] = [
  ["zones", "S/R", "Confluence support/resistance zones (click a zone for evidence)"], ["walls", "Walls", "Live resting order-book walls (MBP L2; can be pulled)"],
  ["trades", "Trades", "Large executed aggTrades: live-only (new since activation) in Live mode, history in Historical mode"],
];
const UP = "#0ecb81", DOWN = "#f6465d";
const mkBase = (c: ChartColors) => ({
  layout: { background: { color: c.bg }, textColor: c.axis, fontSize: 12 },
  grid: { vertLines: { color: c.grid }, horzLines: { color: c.grid } },
  crosshair: { mode: 0 },
  timeScale: { timeVisible: true, secondsVisible: false, borderColor: c.border, rightOffset: 6, minBarSpacing: 1, lockVisibleTimeRangeOnResize: true },
  rightPriceScale: { borderColor: c.border },
});
const fmtS = (v: number) => `${v < 0 ? "-" : "+"}${fmtV(Math.abs(v))}`; // signed + K/M for negatives too (fmtV only abbreviates positives)
const T = (ms: number) => (ms / 1000) as UTCTimestamp;
const fmtV = (v: number) => (v >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : v >= 1e3 ? `${(v / 1e3).toFixed(2)}K` : v.toFixed(2));

interface Handles { c1: IChartApi; c2: IChartApi; candle: ISeriesApi<"Candlestick">; vol: ISeriesApi<"Histogram">;
  delta: ISeriesApi<"Histogram">; cvd: ISeriesApi<"Line">; key: string; gen: number; first: number; len: number; cvdBase: number; ck: string;
  /** Last user-visible view in time terms (survives data resets). `busy` = we are replacing data: range events are transitional, ignore them. */
  anchor: Anchor | null; busy: boolean; away: boolean; follow: () => void; refresh: () => void }
const DEFAULT_BARS = 200, LOAD_OLDER_WITHIN = 100; // fallback visible span / how close to the oldest candle before paging
const CVD_BAR_H = 24; // collapsed CVD pane = its title bar only
const MAIN_MIN_FRAC = 0.4; // candles always keep at least this share of the chart area, however many panes are open

/** TradingView/Binance-style candles + volume with OHLC legend, and a Delta/CVD pane (taker-buy based, real aggressor data). */
export default function PriceChart({ showDelta = true }: { showDelta?: boolean }) {
  const top = useRef<HTMLDivElement>(null), bot = useRef<HTMLDivElement>(null);
  const s = useRef<Handles | null>(null);
  const rev = useStore((x) => x.rev);
  const { symbol, interval, view } = useStore(), fpOn = view === "footprint";
  const key = `${symbol}|${interval}`;
  const [hover, setHover] = useState<number | null>(null), [away, setAway] = useState(false);
  const [api, setApi] = useState<{ chart: IChartApi; series: ISeriesApi<"Candlestick"> } | null>(null);
  const upCol = useSetting<string>("chart.up"), downCol = useSetting<string>("chart.down"), gridOn = useSetting<boolean>("chart.grid"), cc = useChartColors();
  const scaleMode = useSetting<number>("chart.scaleMode"), xhair = useSetting<number>("chart.crosshair"), volOn = useSetting<boolean>("chart.volume"), secs = useSetting<boolean>("chart.seconds"), rightOff = useSetting<number>("chart.rightOffset"), autoFollow = useSetting<boolean>("chart.autoFollow"), defBars = useSetting<number>("chart.defaultBars");
  const cvdShow = useSetting<boolean>("cvd.show"), cvdLine = useSetting<boolean>("cvd.line"), cvdBars = useSetting<boolean>("cvd.bars"), absShow = useSetting<boolean>("abs.show"), divShow = useSetting<boolean>("div.show");
  const signals = useFlowSignals(), mainMinH = useSetting<number>("ind.mainMinH"), panesMaxPct = useSetting<number>("ind.panesMaxPct");
  const barMode = useSetting<string>("of.deltaMode"), stackedMarks = useSetting<boolean>("of.stackedMarks"), cvdH = useSetting<number>("cvd.height"), root = useRef<HTMLDivElement>(null), stack = useRef<HTMLDivElement>(null), [stackH, setStackH] = useState(0), [rootH, setRootH] = useState(0);
  const indList = useIndicators((x) => x.list), indCustom = useIndLayout((x) => x.custom), indOn = useSetting<boolean>("ind.enabled");
  const cvdFold = useSetting<boolean>("cvd.collapsed"), cvdOn = showDelta && cvdShow, cvdPx = cvdFold ? CVD_BAR_H : cvdH;
  const cvdUsed = cvdOn ? cvdPx + (cvdFold ? 0 : 6) : 0; // pane (+ splitter when open)
  const stackCap = Math.max(80, Math.min(rootH * panesMaxPct / 100, rootH * (1 - MAIN_MIN_FRAC) - cvdUsed)); // px the pane stack may use: main keeps >= 40%
  const hasPanes = indOn && groupPanes(indList, indCustom).panes.length > 0;
  useEffect(() => { // pane-stack / chart heights drive the stack resize handle
    const ro = new ResizeObserver(() => { setRootH(root.current?.clientHeight ?? 0); setStackH(stack.current?.offsetHeight ?? 0); });
    if (root.current) ro.observe(root.current); if (stack.current) ro.observe(stack.current);
    return () => ro.disconnect();
  }, [api, hasPanes]);
  const ov = useStore((x) => x.liqOverlays), sel = useStore((x) => x.liqSel), sov = useStore((x) => x.srOverlays);

  useEffect(() => {
    const base = mkBase(chartColors());
    const c1 = createChart(top.current!, { ...base, autoSize: true });
    // Follower chart: mirrors c1's range, never shifts on its own (two charts shifting on the same tick fight over the range).
    const c2 = createChart(bot.current!, { ...base, timeScale: { ...base.timeScale, shiftVisibleRangeOnNewBar: false }, autoSize: true });
    const candle = c1.addCandlestickSeries({ upColor: UP, downColor: DOWN, wickUpColor: UP, wickDownColor: DOWN, borderVisible: false,
      priceLineVisible: true, lastValueVisible: true });
    const vol = c1.addHistogramSeries({ priceFormat: { type: "volume" }, priceScaleId: "vol", lastValueVisible: false, priceLineVisible: false });
    c1.priceScale("vol").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    const delta = c2.addHistogramSeries({ priceScaleId: "left", lastValueVisible: false, priceLineVisible: false });
    const cvd = c2.addLineSeries({ color: "#fcd535", lineWidth: 2, priceScaleId: "right", priceLineVisible: false });
    c2.priceScale("left").applyOptions({ visible: true, borderColor: base.rightPriceScale.borderColor });
    const unalign = [alignScales(c1, { main: true }), alignScales(c2, { ownLeft: true })];
    let lock = false;
    const sync = (from: IChartApi, to: IChartApi, upstream: boolean) => from.timeScale().subscribeVisibleLogicalRangeChange((r) => {
      if (lock || !r || (upstream && !input.gesture)) return; lock = true; to.timeScale().setVisibleLogicalRange(r); lock = false;
    });
    sync(c1, c2, false); sync(c2, c1, true);
    const onMove = (p: MouseEventParams) => setHover(p.time ? (p.time as number) * 1000 : null);
    c1.subscribeCrosshairMove(onMove); c2.subscribeCrosshairMove(onMove);
    // the main chart draws its own crosshair; only the pane charts need the shared line
    c1.subscribeCrosshairMove(() => setHoverLine(null)); c2.subscribeCrosshairMove((p) => setHoverLine(p.time ? (p.time as number) * 1000 : null));
    // The newest candle is followed natively (keeps zoom + right offset) only while Auto-follow is on AND the user is not mid-gesture:
    // a tick during a drag/wheel must never move the chart under the cursor. Whether we are "away from live" is always derived from
    // the actual scroll position, so there is no mode flag that can drift out of sync with what is on screen.
    let gesture = false, wheelT = 0;
    const follow = () => c1.applyOptions({ timeScale: { shiftVisibleRangeOnNewBar: getS<boolean>("chart.autoFollow") && !gesture } });
    const startGesture = () => { gesture = input.gesture = true; follow(); };
    const endGesture = () => { gesture = input.gesture = false; follow(); };
    const onWheel = () => { startGesture(); clearTimeout(wheelT); wheelT = window.setTimeout(endGesture, 200); };
    const rootEl = root.current!;
    rootEl.addEventListener("pointerdown", startGesture, true); rootEl.addEventListener("wheel", onWheel, { capture: true, passive: true });
    window.addEventListener("pointerup", endGesture); window.addEventListener("pointercancel", endGesture);
    const refresh = () => { // re-derive "away" + remember the view in time terms
      const h = s.current; if (!h || h.busy) return;
      const r = c1.timeScale().getVisibleLogicalRange(), a = isAway(c1.timeScale().scrollPosition()), k = live.klines;
      if (a !== h.away) { h.away = a; setAway(a); }
      if (r && k.length && h.len === k.length) h.anchor = makeAnchor(r, k.length, (i) => k[i][0], INTERVAL_MS[useStore.getState().interval], useStore.getState().symbol, a);
    };
    s.current = { c1, c2, candle, vol, delta, cvd, key: "", gen: -1, first: 0, len: 0, cvdBase: 0, ck: "", anchor: null, busy: false, away: false, follow, refresh };
    follow();
    c1.timeScale().subscribeVisibleLogicalRangeChange((r) => { if (r && r.from < LOAD_OLDER_WITHIN) void loadOlder(); refresh(); alignSchedule(); });
    setApi({ chart: c1, series: candle });
    return () => {
      clearTimeout(wheelT);
      rootEl.removeEventListener("pointerdown", startGesture, true); rootEl.removeEventListener("wheel", onWheel, true);
      window.removeEventListener("pointerup", endGesture); window.removeEventListener("pointercancel", endGesture);
      unalign.forEach((u) => u()); c1.remove(); c2.remove(); s.current = null; setApi(null);
    };
  }, []);

  useEffect(() => {
    const c = s.current, k = live.klines;
    if (!c) return;
    if (!k.length) { c.candle.setData([]); c.vol.setData([]); c.delta.setData([]); c.cvd.setData([]); c.len = 0; c.first = 0; return; }
    const UPc = getS<string>("chart.up"), DNc = getS<string>("chart.down"), ck = UPc + DNc + barMode;
    const row = (x: Kline) => ({ time: T(x[0]), open: x[1], high: x[2], low: x[3], close: x[4] });
    const volRow = (x: Kline) => ({ time: T(x[0]), value: x[5], color: (x[4] >= x[1] ? UPc : DNc) + "66" });
    const d = (x: Kline) => klineDelta(x[5], x[6]);
    const dBar = (x: Kline) => (barMode === "pct" ? (x[5] > 0 ? (100 * d(x)) / x[5] : 0) : d(x));
    const dRow = (x: Kline) => ({ time: T(x[0]), value: dBar(x), color: d(x) >= 0 ? UPc : DNc });
    const prec = live.precision, minMove = Math.pow(10, -prec);
    const setAll = () => {
      let acc = 0;
      c.candle.setData(k.map(row)); c.vol.setData(k.map(volRow)); c.delta.setData(k.map(dRow));
      c.cvd.setData(k.map((x, i) => { if (i === k.length - 1) c.cvdBase = acc; acc += d(x); return { time: T(x[0]), value: acc }; }));
    };
    if (c.key !== key || c.gen !== live.gen || c.len === 0) { // new symbol/interval/snapshot: re-init, then restore the view (see restoreRange)
      c.key = key; c.gen = live.gen;
      c.candle.applyOptions({ priceFormat: { type: "price", precision: prec, minMove } });
      c.busy = true;
      resetScales(); // new symbol/timeframe: price labels (and so axis widths) can shrink again
      try {
        setAll();
        const r = restoreRange(c.anchor, symbol, k.map((x) => x[0]), INTERVAL_MS[interval], getS<number>("chart.defaultBars") || DEFAULT_BARS, getS<number>("chart.rightOffset"));
        c.c1.timeScale().setVisibleLogicalRange(r);
      } finally { c.busy = false; }
    } else if (c.ck !== ck) { setAll(); // colours changed in Settings: recolour without moving the view
    } else if (k[0][0] < c.first) { // older batch prepended: keep the same candles under the cursor
      const vr = c.c1.timeScale().getVisibleLogicalRange(), added = k.length - c.len;
      c.busy = true;
      try { setAll(); if (vr) c.c1.timeScale().setVisibleLogicalRange({ from: vr.from + added, to: vr.to + added }); } finally { c.busy = false; }
    } else {
      const t = tailSync(k, c.len, c.cvdBase, d); // every candle since the chart's last one, not just k.at(-1): rAF is paused in background tabs
      t.rows.forEach((x, i) => { c.candle.update(row(x)); c.vol.update(volRow(x)); c.delta.update(dRow(x)); c.cvd.update({ time: T(x[0]), value: t.cvd[i] }); });
      c.cvdBase = t.cvdBase;
    }
    c.first = k[0][0]; c.ck = ck;
    c.len = k.length;
    alignSchedule(); // labels may have widened with the new data
    c.refresh(); // new bars can push the newest candle off-screen (no range event fires when the view is held still)
  }, [rev, key, upCol, downCol, barMode]);

  useEffect(() => { // stacked-imbalance marks on the delta pane: executed-trade footprints only, last 500 candles
    const c = s.current; if (!c) return;
    const m: SeriesMarker<Time>[] = [];
    if (stackedMarks && cvdBars) {
      const ratio = getS<number>("fp.ratio"), minVol = getS<number>("fp.minVol"), stk = getS<number>("fp.stack");
      for (const x of live.klines.slice(-500)) {
        const fp = live.fp.get(x[0]); if (!fp) continue;
        const im = imbalances(fp, ratio, minVol, stk);
        if (im.stackedBuy.size) m.push({ time: T(x[0]), position: "belowBar", shape: "arrowUp", color: getS<string>("chart.up") });
        else if (im.stackedSell.size) m.push({ time: T(x[0]), position: "aboveBar", shape: "arrowDown", color: getS<string>("chart.down") });
      }
    }
    c.delta.setMarkers(m);
  }, [rev, stackedMarks, cvdBars]);

  useEffect(() => { // user-controlled appearance; never touches data
    const c = s.current; if (!c) return;
    const th = lwTheme(cc), common = { layout: th.layout, grid: { vertLines: { visible: gridOn, color: cc.grid }, horzLines: { visible: gridOn, color: cc.grid } }, crosshair: { mode: xhair } };
    c.c1.applyOptions({ ...common, rightPriceScale: { mode: scaleMode, borderColor: cc.border }, timeScale: { secondsVisible: secs, borderColor: cc.border } });
    c.c2.applyOptions({ ...common, rightPriceScale: { borderColor: cc.border }, timeScale: { secondsVisible: secs, borderColor: cc.border } });
    c.c2.priceScale("left").applyOptions({ borderColor: cc.border });
    // Footprint view: the cluster layer draws the OHLC strip itself, so the series candle goes invisible (it still drives the price scale and the last-price tag).
    const clear = "rgba(0,0,0,0)";
    c.candle.applyOptions(fpOn ? { upColor: clear, downColor: clear, wickUpColor: clear, wickDownColor: clear, priceLineColor: "#fcd535" }
      : { upColor: upCol, downColor: downCol, wickUpColor: upCol, wickDownColor: downCol, priceLineColor: "" });
    c.vol.applyOptions({ visible: volOn && !fpOn }); c.delta.applyOptions({ visible: cvdBars }); c.cvd.applyOptions({ visible: cvdLine });
  }, [api, cc.bg, cc.grid, cc.border, cc.axis, gridOn, scaleMode, xhair, volOn, secs, upCol, downCol, cvdBars, cvdLine]);

  // Viewport settings. Never bundled with the appearance effect above: applying timeScale.rightOffset re-scrolls the chart, which used to
  // yank the view back to live on every colour/grid/volume/CVD change.
  useEffect(() => { const c = s.current; if (c && c.len && !c.away) c.c1.timeScale().scrollToPosition(rightOff, false); }, [rightOff]); // user changed the margin: apply only if following live
  useEffect(() => { s.current?.follow(); }, [autoFollow, api]);

  useEffect(() => { // detection markers (closed-candle signals; "?" = potential, not yet confirmed)
    const c = s.current; if (!c) return;
    const bull: SignalKind[] = ["bullDiv", "sellAbsorb", "exhaustDown"], isDiv = (k: SignalKind) => k === "bullDiv" || k === "bearDiv";
    const m = signals.filter((x) => (isDiv(x.kind) ? divShow : absShow)).slice(-150).map((x) => {
      const up = bull.includes(x.kind), tag = isDiv(x.kind) ? "Div" : x.kind.startsWith("exhaust") ? "Exh" : "Abs";
      return { time: T(x.t), position: up ? "belowBar" as const : "aboveBar" as const, shape: up ? "arrowUp" as const : "arrowDown" as const,
        color: x.status === "failed" ? "#64748b" : up ? UP : DOWN, text: `${tag}${x.status === "potential" ? "?" : ""}`, id: KIND_LABEL[x.kind] };
    }).sort((a, b) => (a.time as number) - (b.time as number));
    c.candle.setMarkers(m);
  }, [signals, absShow, divShow, api]);

  useEffect(() => { // bring a clicked cluster into the visible time range
    const c = s.current, k = live.klines;
    if (!sel || !c || !k.length || sel.symbol !== symbol) return;
    const vr = c.c1.timeScale().getVisibleRange(), from = sel.first / 1000 - 20 * (INTERVAL_MS[interval] / 1000);
    if (!vr || (vr.from as number) > sel.first / 1000) c.c1.timeScale().setVisibleRange({ from: from as UTCTimestamp, to: (k[k.length - 1][0] / 1000 + 6 * (INTERVAL_MS[interval] / 1000)) as UTCTimestamp });
  }, [sel, symbol, interval]);

  const k = live.klines, ts = () => s.current!.c1.timeScale();
  const goLive = () => { // keeps the user's zoom, restores the configured right margin
    ts().scrollToPosition(rightOff, true);
    window.setTimeout(() => { const t = s.current?.c1.timeScale(); if (t && !input.gesture && Math.abs(t.scrollPosition() - rightOff) < 1) t.scrollToPosition(rightOff, false); }, 1050); // library skips the animation's last frame
  };
  /** Visible time range -> stored for the fixed-range profile / anchored VWAP. */
  const visibleSpan = () => { const r = ts().getVisibleLogicalRange(); if (!r || !k.length) return null; const i0 = Math.max(0, Math.ceil(r.from)), i1 = Math.min(k.length - 1, Math.floor(r.to)); return i1 >= i0 ? { from: k[i0][0], to: k[i1][0] + INTERVAL_MS[interval] } : null; };
  const fixVisible = () => { const v = visibleSpan(); if (v) { useSettings.getState().set("vp.fixedFrom", v.from); useSettings.getState().set("vp.fixedTo", v.to); } };
  const anchorVwap = () => { const v = visibleSpan(); if (v) useSettings.getState().set("lv.avwapFrom", v.from); };
  const resetView = () => ts().setVisibleLogicalRange(viewRange(k.length, defBars, rightOff));
  const zoom = (f: number) => { const r = ts().getVisibleLogicalRange(); if (!r) return; const mid = (r.from + r.to) / 2, h = Math.max(10, ((r.to - r.from) / 2) * f); ts().setVisibleLogicalRange({ from: mid - h, to: mid + h }); };
  const { histStatus, histMsg, lastKlineAt, snapshotReady } = useStore(), feed = useFeedStatus(), now = useNow(1000);
  const [diag, setDiag] = useState(false), paneHover = useHoverLine();
  const hoverX = api && paneHover !== null ? api.chart.timeScale().timeToCoordinate(T(paneHover)) : null;
  const cur = (hover !== null ? k.find((x) => x[0] === hover) : undefined) ?? k[k.length - 1];
  const chg = cur ? ((cur[4] - cur[1]) / cur[1]) * 100 : 0, col = cur && cur[4] >= cur[1] ? "text-up" : "text-down";
  const p = live.precision;
  const hv = paneHover ?? hover, di = k.length ? Math.max(0, hv === null ? k.length - 1 : k.findIndex((x) => x[0] === hv)) : -1; // hovered candle (any pane), else the newest
  let dCvd = 0; for (let i = 0; i <= di; i++) dCvd += klineDelta(k[i][5], k[i][6]); // same running sum as the CVD line (starts at the first loaded candle)
  const dp = di >= 0 ? (() => { const x = k[di], d = klineDelta(x[5], x[6]); return { t: x[0], d, pct: x[5] > 0 ? (100 * d) / x[5] : null, cvd: dCvd }; })() : null;

  return (
    <div ref={root} className="flex flex-col h-full relative overflow-hidden">
      {api && hoverX !== null && <div aria-hidden className="absolute top-0 bottom-0 z-10 w-0 border-l border-dotted border-slate-400/70 pointer-events-none" style={{ left: api.chart.priceScale("left").width() + hoverX }} />}
      <div className={`absolute left-3 z-10 mono text-xs flex flex-wrap gap-x-3 pointer-events-none max-w-[45%] ${fpOn ? "top-[34px]" : "top-1.5"}`}>
        <b className="text-slate-100 text-sm font-sans">{symbol} · {interval} · Binance Futures</b>
        {cur && <>
          <span>O <b className={col}>{cur[1].toFixed(p)}</b></span><span>H <b className={col}>{cur[2].toFixed(p)}</b></span>
          <span>L <b className={col}>{cur[3].toFixed(p)}</b></span><span>C <b className={col}>{cur[4].toFixed(p)}</b></span>
          <span className={col}>{chg >= 0 ? "+" : ""}{chg.toFixed(2)}%</span>
          <span>Vol <b className="text-slate-100">{fmtV(cur[5])}</b></span>
          <span>Δ <b className={klineDelta(cur[5], cur[6]) >= 0 ? "text-up" : "text-down"}>{fmtV(klineDelta(cur[5], cur[6]))}{cur[5] > 0 && ` (${((100 * klineDelta(cur[5], cur[6])) / cur[5]).toFixed(1)}%)`}</b></span>
        </>}
      </div>
      <div className={`absolute right-20 z-10 flex flex-wrap justify-end gap-1 text-[11px] max-w-[52%] ${fpOn ? "top-[34px]" : "top-1.5"}`}>
        {OVERLAYS.map(([key, label, tip]) => (
          <button key={key} title={tip} aria-pressed={ov[key]} onClick={() => { const n = { ...ov, [key]: !ov[key] }; localStorage.setItem("liqOverlays", JSON.stringify(n)); useStore.getState().set({ liqOverlays: n }); }}
            className={`px-1.5 rounded border ${ov[key] ? "border-accent text-accent bg-bg/80" : "border-line text-slate-500 bg-bg/60 hover:text-strong"}`}>{label}</button>
        ))}
        {SR_OVERLAYS.map(([key, label, tip]) => (
          <button key={key} title={tip} aria-pressed={sov[key]} onClick={() => { const n = { ...sov, [key]: !sov[key] }; localStorage.setItem("srOverlays", JSON.stringify(n)); useStore.getState().set({ srOverlays: n }); }}
            className={`px-1.5 rounded border ${sov[key] ? "border-emerald-500 text-emerald-400 bg-bg/80" : "border-line text-slate-500 bg-bg/60 hover:text-strong"}`}>{label}</button>
        ))}
        <AuctionMenu onFixVisible={fixVisible} onAnchorVwap={anchorVwap} />
        <button title="Indicator library" className="px-1.5 rounded border border-line text-slate-300 bg-bg/80 hover:text-strong" onClick={() => useUi.getState().open("ind")}>Indicators</button>
        <button title="Settings" className="px-1.5 rounded border border-line text-slate-300 bg-bg/80 hover:text-strong" onClick={() => useUi.getState().open("settings")}>⚙</button>
        {sel && <button className="px-1.5 rounded border border-line text-slate-300 bg-bg/80" onClick={() => useStore.getState().set({ liqSel: null })} title="Clear cluster highlight">✕ cluster</button>}
      </div>
      {fpOn && <FootprintBar />}
      <div className="relative flex-1 min-h-0 overflow-hidden" style={{ minHeight: `min(${mainMinH}px, ${MAIN_MIN_FRAC * 100}%)` }}>
        <div ref={top} className="absolute inset-0" />
        {api && fpOn && <FootprintLayer chart={api.chart} series={api.series} rev={rev} />}
        {api && <LevelsLayer chart={api.chart} series={api.series} rev={rev} />}
        {api && <ProfileLayer chart={api.chart} series={api.series} rev={rev} />}
        {api && <SrOverlay chart={api.chart} series={api.series} rev={rev} />}
        {api && <LiqOverlay chart={api.chart} series={api.series} rev={rev} />}
        {api && <IndicatorOverlays chart={api.chart} rev={rev} />}
        {api && <DrawingCanvas chart={api.chart} series={api.series} rev={rev} />}
        {api && <CandleTimer series={api.series} rev={rev} />}
        <DrawingToolbar /><IndicatorLegend />
        {(histStatus === "loading" || (!snapshotReady && histStatus !== "error")) && <div className="absolute inset-0 z-20 flex items-center justify-center bg-bg/70 text-slate-300 text-sm pointer-events-none">Loading {symbol} {interval} history…</div>}
        {histStatus === "loading-older" && <div className="absolute top-1.5 left-[55%] z-10 text-[11px] text-accent pointer-events-none">loading older candles…</div>}
        {histStatus === "error" && <div className="absolute top-1.5 left-[55%] z-10 text-[11px] text-down">{histMsg} <button className="ml-1 px-1.5 rounded border border-line text-slate-200 bg-bg/80" onClick={() => subscribe()}>Retry</button></div>}
        <div className="absolute bottom-1 left-12 z-10 flex gap-1 text-[11px]">
          {([["−", "Zoom out", () => zoom(1.5)], ["+", "Zoom in", () => zoom(1 / 1.5)], ["Fit", "Fit all loaded candles", () => ts().fitContent()],
            ["Reset view", "Default zoom, latest candle, configured right margin", resetView],
            ["Diag", "Data diagnostics", () => setDiag((v) => !v)]] as [string, string, () => void][]).map(([l, t, f]) => (
            <button key={l} title={t} onClick={f} className="px-1.5 rounded border border-line text-slate-300 bg-bg/80 hover:text-strong">{l}</button>
          ))}
          <button title={autoFollow ? "Auto-follow ON: the chart follows the newest candle while you are at the live edge" : "Auto-follow OFF: new candles never move the view"} aria-pressed={autoFollow}
            onClick={() => useSettings.getState().set("chart.autoFollow", !autoFollow)}
            className={`px-1.5 rounded border ${autoFollow ? "border-accent text-accent bg-bg/80" : "border-line text-slate-500 bg-bg/60 hover:text-strong"}`}>Follow</button>
        </div>
        {away && <button onClick={goLive} title="Jump back to the newest candle (live data kept updating while you were away)"
          className="absolute bottom-9 right-20 z-10 px-3 py-1 text-xs font-semibold rounded-full border border-accent text-accent bg-panel/95 shadow-lg hover:bg-accent hover:text-black">Go to Live ⇥</button>}
        {diag && (
          <div className="absolute bottom-7 left-12 z-10 mono text-[11px] bg-panel/95 border border-line rounded p-2 leading-5">
            {([["symbol", symbol], ["timeframe", interval], ["candles loaded", String(k.length)],
              ["earliest", k.length ? new Date(k[0][0]).toISOString() : "—"], ["latest", k.length ? new Date(k[k.length - 1][0]).toISOString() : "—"],
              ["last WS kline", lastKlineAt ? `${(Math.max(0, now - lastKlineAt) / 1000).toFixed(1)}s ago` : "—"],
              ["history API", `${histStatus}${live.exhausted ? " (start of history reached)" : ""}${histMsg ? ` — ${histMsg}` : ""}`],
              ["live data", feed.status]] as [string, string][]).map(([a, b]) => <div key={a}><span className="text-slate-500">{a}</span> <b className="text-slate-100">{b}</b></div>)}
          </div>
        )}
      </div>
      {cvdOn && !cvdFold && <Splitter axis="y" value={cvdH} onChange={(v) => useSettings.getState().set("cvd.height", v)} min={60} max={500} dir={-1} reset={160} />}
      <div className={cvdOn ? "shrink-0 relative overflow-hidden" : "hidden"} style={{ height: cvdPx }}>
        <button className="absolute top-1 right-20 z-10 px-1 rounded border border-line text-[11px] text-slate-300 bg-bg/80 hover:text-strong" aria-expanded={!cvdFold} title={cvdFold ? "Expand Delta / CVD pane" : "Collapse Delta / CVD pane"}
          onClick={() => useSettings.getState().set("cvd.collapsed", !cvdFold)}>{cvdFold ? "▸" : "▾"}</button>
        <span className="absolute top-1 left-3 z-10 mono text-xs text-slate-400 pointer-events-none bg-bg/70 rounded px-1" title="Delta = taker buy − taker sell per candle; CVD = running sum over the loaded candles">
          Delta{dp && <> <b className={dp.d >= 0 ? "text-up" : "text-down"}>{fmtS(dp.d)}{dp.pct !== null && ` (${dp.pct.toFixed(1)}%)`}</b> · CVD <b className="text-accent">{fmtS(dp.cvd)}</b> · {new Date(dp.t).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</>}
          {!dp && <> (bars) · CVD <span className="text-accent">(line)</span></>}
        </span>
        <div ref={bot} className="w-full" style={{ height: cvdH, visibility: cvdFold ? "hidden" : "visible" }} />
      </div>
      {api && hasPanes && rootH > 0 && <Splitter axis="y" value={stackH} min={80} max={stackCap} dir={-1} reset={Math.round(rootH * 0.3)}
        onChange={(px) => useSettings.getState().set("ind.panesMaxPct", Math.round(px / rootH * 100))} />}
      {/* cap accounts for the CVD pane too, otherwise main + CVD + stack overflow the chart area (seen with 3+ panes on a laptop screen) */}
      {api && <div ref={stack} className="shrink-0 overflow-y-auto" style={{ maxHeight: rootH > 0 ? stackCap : undefined }}><IndicatorPanes main={api.chart} rev={rev} avail={rootH > 0 ? stackCap : 0} /></div>}
    </div>
  );
}
