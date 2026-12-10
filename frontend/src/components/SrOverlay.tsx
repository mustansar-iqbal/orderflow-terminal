import { IChartApi, ISeriesApi, UTCTimestamp } from "lightweight-charts";
import { useEffect, useRef, useState } from "react";
import { INTERVAL_MS } from "../lib/footprint";
import { placeLabels, LabelBox } from "../lib/labels";
import { displayZones, Zone, zoneLines } from "../lib/sr";
import { getS, useSettings } from "../lib/settings/store";
import { ltVisible } from "../lib/largeFeed";
import { live, useStore } from "../store";
import { pal } from "../lib/theme";
import { ltCfg } from "../ws";

const RGB = { S: "14,203,129", R: "246,70,93", L: "252,213,53", M: "132,142,156" } as const;
const usd = (x: number) => (x >= 1e6 ? `$${(x / 1e6).toFixed(1)}M` : `$${(x / 1e3).toFixed(0)}K`);
interface Props { chart: IChartApi; series: ISeriesApi<"Candlestick">; rev: number }
interface Hit { x0: number; x1: number; y0: number; y1: number; z: Zone }
interface Tip { x: number; y: number; lines: string[] }
type Pt = { x: number; y: number; r: number; lines: string[] }

/** Canvas layer: confluence zones (green support / red resistance / amber liquidity / grey mixed, opacity ∝ score), live book walls
 *  (resting liquidity, dashed) and large executed trades. Everything is positioned from backend `zones` messages. */
export default function SrOverlay({ chart, series, rev }: Props) {
  const cv = useRef<HTMLCanvasElement>(null), hits = useRef<Hit[]>([]), tipPts = useRef<Pt[]>([]);
  const msg = useStore((s) => s.zones), ov = useStore((s) => s.srOverlays), selId = useStore((s) => s.srSel), interval = useStore((s) => s.interval);
  const [pop, setPop] = useState<Tip | null>(null), [tip, setTip] = useState<Tip | null>(null);
  const ms = INTERVAL_MS[interval], vals = useSettings((s) => s.values), ltFeed = useStore((s) => s.ltFeed), ltMode = useStore((s) => s.ltMode);

  const draw = useRef<() => void>(() => {});
  draw.current = () => {
    const c = cv.current; if (!c) return;
    const w = c.clientWidth, h = c.clientHeight, dpr = devicePixelRatio || 1;
    if (c.width !== w * dpr || c.height !== h * dpr) { c.width = w * dpr; c.height = h * dpr; }
    const g = c.getContext("2d")!; g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
    hits.current = []; tipPts.current = [];
    if (!msg) return;
    const ts = chart.timeScale(), X = (t: number) => ts.timeToCoordinate((t / 1000) as UTCTimestamp), Y = (p: number) => series.priceToCoordinate(p);
    const plotW = w - (chart.priceScale("right").width() || 0), out: Hit[] = [];
    g.font = "11px ui-monospace, monospace";
    const gap = getS<number>("ov.labelGap"), maxL = getS<number>("ov.maxLabels"), labels: (LabelBox & { text: string; rgb: string; bg: boolean; base: number })[] = [];
    if (ov.zones) {
      const fills = getS<boolean>("sr.zoneFills"), zl = getS<boolean>("sr.zoneLabels");
      for (const z of displayZones(msg.zones, getS("sr.nSupport"), getS("sr.nResistance"), getS("sr.minScore"), selId).sort((a, b) => a.score - b.score)) {
        const y0 = Y(z.hi), y1 = Y(z.lo); if (y0 === null || y1 === null) continue;
        const x0 = Math.max(0, X(Math.floor(z.created_ms / ms) * ms) ?? 0), top = Math.min(y0, y1), hh = Math.max(3, Math.abs(y1 - y0));
        if (top > h || top + hh < 0) continue;
        const rgb = RGB[z.kind], a = (0.06 + 0.22 * (z.score / 100)) * (z.status === "invalidated" ? 0.5 : 1), on = selId === z.id;
        if (fills) { g.fillStyle = `rgba(${rgb},${a})`; g.fillRect(x0, top, plotW - x0, hh); }
        g.strokeStyle = `rgba(${rgb},${on ? 0.95 : 0.45})`; g.lineWidth = on ? 1.5 : 1; g.setLineDash(z.status === "invalidated" ? [4, 3] : []); g.strokeRect(x0 + 0.5, top + 0.5, plotW - x0 - 1, hh - 1); g.setLineDash([]);
        if (zl) { const text = `${z.kind} ${z.score.toFixed(0)}${z.status === "invalidated" ? " ⚠" : ""}`; labels.push({ id: `z${z.id}`, x: Math.max(x0, 0) + 4, base: top + Math.min(hh - 2, 11), y: top + Math.min(hh - 2, 11) - 4 - gap / 2, w: g.measureText(text).width, h: gap, pri: z.score, text, rgb, bg: false }); }
        out.push({ x0, x1: plotW, y0: top, y1: top + hh, z });
      }
    }
    if (ov.walls) {
      const wl$ = getS<boolean>("sr.wallLabels"), last = live.klines[live.klines.length - 1];
      for (const wl of msg.walls) {
        if (wl.usd < getS<number>("liqty.minWallUsd") || (last && Math.abs(wl.lo - last[4]) / last[4] * 100 > getS<number>("liqty.maxDistPct"))) continue;
        const y0 = Y(wl.hi), y1 = Y(wl.lo); if (y0 === null || y1 === null) continue;
        const rgb = wl.side === "bid" ? RGB.S : RGB.R, y = (y0 + y1) / 2;
        // lines are cheap and never dropped (price levels stay visible, kept to a thin strip so candles are not covered); only their text is decluttered
        g.strokeStyle = `rgba(${rgb},0.85)`; g.lineWidth = 1.5; g.setLineDash([6, 4]); g.beginPath(); g.moveTo(plotW - 140, y); g.lineTo(plotW, y); g.stroke(); g.setLineDash([]);
        const text = `${wl.side} ${usd(wl.usd)} ${Math.round(wl.persist_ms / 60e3)}m`;
        tipPts.current.push({ x: plotW - 70, y, r: 0, lines: [`${wl.side.toUpperCase()} wall ${wl.lo}${wl.hi !== wl.lo ? ` – ${wl.hi}` : ""}`, `resting ${usd(wl.usd)} · persisted ${Math.round(wl.persist_ms / 60e3)}m`, "source: Binance L2 book (resting liquidity, not a guarantee)"] });
        if (wl$) labels.push({ id: `w${wl.side}${wl.lo}`, x: plotW - 138, base: y - 3, y: y - 7 - gap / 2, w: g.measureText(text).width, h: gap, pri: wl.usd, text, rgb, bg: true });
      }
    }
    // Markers follow the Large Trades mode. LIVE: only the live-only feed (new executions since activation). HISTORICAL: backend flow history.
    // The separate "historical markers" toggle adds history (hollow, labelled) in LIVE mode; it never lands in the live set.
    const st = useStore.getState(), liveMode = st.ltMode === "live", sinceMs = st.ltFeed.since;
    type Mk = { ts: number; price: number; usd: number; side: "buy" | "sell"; hist: boolean };
    const mk: Mk[] = [];
    if (ov.trades && liveMode) mk.push(...ltVisible(st.ltFeed, Date.now(), ltCfg()).map((e) => ({ ...e, hist: false })));
    if ((ov.trades && !liveMode) || (getS<boolean>("lt.markerHist") && liveMode)) mk.push(...msg.trades.filter((e) => liveMode ? e.ts < sinceMs : true).map((e) => ({ ...e, hist: true })));
    for (const t of mk) {
      const x = X(Math.floor(t.ts / ms) * ms), y = Y(t.price); if (x === null || y === null || x < 0 || x > plotW) continue;
      const r = 3 + Math.min(7, Math.sqrt(t.usd / 1e5)), buy = t.side === "buy", col = buy ? "14,203,129" : "246,70,93";
      g.beginPath(); g.moveTo(x, y + (buy ? -r : r)); g.lineTo(x - r, y + (buy ? r : -r)); g.lineTo(x + r, y + (buy ? r : -r)); g.closePath();
      if (t.hist) { g.strokeStyle = `rgba(${col},0.8)`; g.lineWidth = 1; g.stroke(); } else { g.fillStyle = `rgba(${col},0.7)`; g.fill(); }
      tipPts.current.push({ x, y, r: r + 3, lines: [`${t.hist ? "HISTORICAL · " : "LIVE · "}${buy ? "BUY" : "SELL"} aggressor · ${usd(t.usd)}`, `price ${t.price} · ${new Date(t.ts).toISOString().slice(11, 19)}Z`, t.hist ? "already executed before activation, not a signal" : "executed after activation (Binance aggTrade)"] });
    }
    const { shown, hidden } = placeLabels(labels, maxL);
    for (const l of labels) {
      if (!shown.has(l.id)) continue;
      if (l.bg) { g.fillStyle = pal().label; g.fillRect(l.x - 2, l.base - 10, l.w + 4, 12); }
      g.fillStyle = `rgb(${l.rgb})`; g.fillText(l.text, l.x, l.base);
    }
    if (hidden.length) { const t = `+${hidden.length} labels hidden · hover lines for details`; g.fillStyle = "rgba(148,163,184,0.9)"; g.fillText(t, plotW - g.measureText(t).width - 6, h - 6); }
    hits.current = out;
  };

  useEffect(() => {
    let q = 0; const go = () => { cancelAnimationFrame(q); q = requestAnimationFrame(() => draw.current()); };
    chart.timeScale().subscribeVisibleLogicalRangeChange(go);
    const wrap = cv.current!.parentElement!, ro = new ResizeObserver(go);
    ro.observe(wrap); wrap.addEventListener("wheel", go, { passive: true }); wrap.addEventListener("pointermove", go);
    return () => { chart.timeScale().unsubscribeVisibleLogicalRangeChange(go); ro.disconnect(); wrap.removeEventListener("wheel", go); wrap.removeEventListener("pointermove", go); cancelAnimationFrame(q); };
  }, [chart]);
  useEffect(() => { requestAnimationFrame(() => draw.current()); }, [rev, msg, ov, selId, ms, vals, ltFeed, ltMode]);

  useEffect(() => { // click: hit-test own shapes (smallest zone under the cursor wins so nested zones stay reachable)
    const onClick = (p: { point?: { x: number; y: number } }) => {
      if (!p.point) return;
      const { x, y } = p.point, hit = hits.current.filter((h) => x >= h.x0 && x <= h.x1 && y >= h.y0 && y <= h.y1).sort((a, b) => a.y1 - a.y0 - (b.y1 - b.y0))[0];
      if (!hit) { setPop(null); return; }
      useStore.getState().set({ srSel: hit.z.id });
      setPop({ x, y, lines: zoneLines(hit.z, useStore.getState().zones?.sources, live.precision) });
    };
    chart.subscribeClick(onClick);
    return () => chart.unsubscribeClick(onClick);
  }, [chart]);

  useEffect(() => { // hover details for crowded/hidden-label items: every wall line / trade marker within reach of the pointer
    const onMove = (p: { point?: { x: number; y: number } }) => {
      if (!p.point) { setTip(null); return; }
      const { x, y } = p.point, near = tipPts.current.filter((t) => (t.r ? Math.hypot(t.x - x, t.y - y) <= t.r : x >= t.x - 70 && Math.abs(t.y - y) <= 5));
      setTip(near.length ? { x, y, lines: near.slice(0, 6).flatMap((t, i) => (i ? ["—", ...t.lines] : t.lines)).concat(near.length > 6 ? [`+${near.length - 6} more`] : []) } : null);
    };
    chart.subscribeCrosshairMove(onMove);
    return () => chart.unsubscribeCrosshairMove(onMove);
  }, [chart]);

  return (
    <>
      <canvas ref={cv} className="absolute inset-0 w-full h-full pointer-events-none z-[4]" />
      {pop && <div className="absolute z-30 bg-panel border border-line rounded px-2 py-1 text-[11px] mono shadow-xl max-w-[560px] whitespace-pre-wrap" style={{ left: Math.max(4, pop.x - 200), top: pop.y + 12 }}
        onClick={() => setPop(null)} title="click to close">{pop.lines.map((l, i) => <div key={i} className={i === 0 ? "font-semibold text-slate-100" : "text-slate-300"}>{l}</div>)}</div>}
      {tip && !pop && <div className="absolute z-30 pointer-events-none bg-panel/95 border border-line rounded px-2 py-1 text-[11px] mono shadow-xl max-w-[420px]" style={{ left: Math.max(4, tip.x - 220), top: tip.y + 14 }}>
        {tip.lines.map((l, i) => <div key={i} className={i === 0 ? "font-semibold text-slate-100" : "text-slate-300"}>{l}</div>)}</div>}
    </>
  );
}
