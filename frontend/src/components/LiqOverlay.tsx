import { IChartApi, ISeriesApi, UTCTimestamp } from "lightweight-charts";
import { LabelBox, placeLabels } from "../lib/labels";
import { getS } from "../lib/settings/store";
import { useEffect, useMemo, useRef, useState } from "react";
import { INTERVAL_MS } from "../lib/footprint";
import { Cluster, Liq } from "../lib/liq";
import { useLiqClusters, useSymbolLiqs } from "../lib/useLiq";
import { useStore } from "../store";
import { pal } from "../lib/theme";

export const LARGE_USD = 100e3;
const RED = "246,70,93", GREEN = "14,203,129", AMBER = "252,213,53";
const money = (x: number) => (x >= 1e6 ? `$${(x / 1e6).toFixed(2)}M` : `$${(x / 1e3).toFixed(1)}K`);
const kindRgb = (k: Cluster["kind"]) => (k === "LONG" ? RED : k === "SHORT" ? GREEN : AMBER);

type Hit = { kind: "event"; x: number; y: number; ev: Liq[] } | { kind: "cluster"; x0: number; x1: number; y0: number; y1: number; c: Cluster };
interface Props { chart: IChartApi; series: ISeriesApi<"Candlestick">; rev: number }

/** Canvas layer over the main chart: liquidation markers, large-event rings, side zones and cluster bands.
 *  Events are snapped to their candle and merged per (candle, side) so busy periods stay readable.
 *  Only observed events are drawn; this is not a liquidity-pool or stop-zone estimate. */
export default function LiqOverlay({ chart, series, rev }: Props) {
  const cv = useRef<HTMLCanvasElement>(null), hits = useRef<Hit[]>([]);
  const ov = useStore((s) => s.liqOverlays), sel = useStore((s) => s.liqSel), interval = useStore((s) => s.interval);
  const events = useSymbolLiqs(), clusters = useLiqClusters();
  const [pop, setPop] = useState<{ x: number; y: number; lines: string[] } | null>(null), [tip, setTip] = useState<{ x: number; y: number; lines: string[] } | null>(null);
  const ms = INTERVAL_MS[interval];

  // merge events per candle+side once per batch, not per redraw
  const merged = useMemo(() => {
    const m = new Map<string, { t: number; side: "LONG" | "SHORT"; ev: Liq[]; usd: number; wp: number }>();
    for (const e of events) {
      const t = Math.floor(e.ts / ms) * ms, k = `${t}|${e.side}`;
      const g = m.get(k) ?? { t, side: e.side, ev: [], usd: 0, wp: 0 };
      g.ev.push(e); g.usd += e.usd; g.wp += e.price * e.usd; m.set(k, g);
    }
    return [...m.values()];
  }, [events, ms]);

  const draw = useRef<() => void>(() => {});
  draw.current = () => {
    const c = cv.current; if (!c) return;
    const w = c.clientWidth, h = c.clientHeight, dpr = devicePixelRatio || 1;
    if (c.width !== w * dpr || c.height !== h * dpr) { c.width = w * dpr; c.height = h * dpr; }
    const g = c.getContext("2d")!; g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
    const ts = chart.timeScale(), X = (t: number) => ts.timeToCoordinate((t / 1000) as UTCTimestamp), Y = (p: number) => series.priceToCoordinate(p);
    const plotW = w - (chart.priceScale("right").width() || 0), out: Hit[] = [];
    const maxUsd = Math.max(1, ...merged.map((m) => m.usd));
    g.font = "11px ui-monospace, monospace";

    if (ov.zones) { // top price bins per side, drawn from first observation to the right edge; intensity ∝ notional
      for (const side of ["LONG", "SHORT"] as const) {
        const bins = new Map<number, { usd: number; first: number }>(), ref = events[0]?.price ?? 1, bin = ref * 0.001;
        for (const e of events) if (e.side === side) { const k = Math.round(e.price / bin), b = bins.get(k) ?? { usd: 0, first: e.ts }; b.usd += e.usd; b.first = Math.min(b.first, e.ts); bins.set(k, b); }
        const top = [...bins.entries()].sort((a, b) => b[1].usd - a[1].usd).slice(0, 8), mx = top[0]?.[1].usd ?? 1;
        for (const [k, b] of top) {
          const y0 = Y((k + 0.5) * bin), y1 = Y((k - 0.5) * bin), x0 = Math.max(0, X(b.first) ?? 0);
          if (y0 === null || y1 === null) continue;
          g.fillStyle = `rgba(${side === "LONG" ? RED : GREEN},${0.06 + 0.2 * (b.usd / mx)})`; g.fillRect(x0, y0, plotW - x0, Math.max(2, y1 - y0));
        }
      }
    }
    if (ov.clusters || sel) {
      for (const cl of clusters) {
        const isSel = sel?.id === cl.id; if (!ov.clusters && !isSel) continue;
        const y0 = Y(cl.hi), y1 = Y(cl.lo), x0 = X(Math.floor(cl.first / ms) * ms), x1 = X(Math.floor(cl.last / ms) * ms);
        if (y0 === null || y1 === null || x0 === null || x1 === null) continue;
        const top = Math.min(y0, y1) - 3, hh = Math.abs(y1 - y0) + 6, left = x0 - 6, right = Math.max(x1 + 6, left + 14), rgb = kindRgb(cl.kind);
        g.fillStyle = `rgba(${rgb},${isSel ? 0.28 : 0.12})`; g.fillRect(left, top, right - left, hh);
        g.strokeStyle = `rgba(${rgb},${isSel ? 1 : 0.6})`; g.lineWidth = isSel ? 2 : 1; g.setLineDash(isSel ? [] : [4, 3]); g.strokeRect(left, top, right - left, hh); g.setLineDash([]);
        if (isSel) { const label = `cluster ${money(cl.usd)} · ${cl.n} events`; g.fillStyle = pal().text; g.fillText(label, Math.max(0, Math.min(left, plotW - g.measureText(label).width - 4)), Math.max(12, top - 4));
          g.strokeStyle = `rgba(${rgb},0.5)`; g.beginPath(); g.moveTo(right, top + hh / 2); g.lineTo(plotW, top + hh / 2); g.stroke(); }
        out.push({ kind: "cluster", x0: left, x1: right, y0: top, y1: top + hh, c: cl });
      }
    }
    if (ov.markers || ov.large) {
      const gap = getS<number>("ov.labelGap"), labels: (LabelBox & { text: string })[] = [];
      for (const m of merged) {
        const large = m.usd >= LARGE_USD; if (!(ov.markers || (ov.large && large))) continue;
        const x = X(m.t), y = Y(m.wp / m.usd); if (x === null || y === null || x < 0 || x > plotW) continue;
        const r = 3 + 9 * Math.sqrt(m.usd / maxUsd), rgb = m.side === "LONG" ? RED : GREEN;
        if (ov.markers) { g.fillStyle = `rgba(${rgb},${0.25 + 0.55 * Math.sqrt(m.usd / maxUsd)})`; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); }
        if (ov.large && large) { g.strokeStyle = `rgb(${rgb})`; g.lineWidth = 1.5; g.beginPath(); g.arc(x, y, r + 3, 0, 7); g.stroke(); const text = money(m.usd); labels.push({ id: `${m.t}|${m.side}`, x: x + r + 5, y: y - gap / 2, w: g.measureText(text).width, h: gap, pri: m.usd, text }); }
        out.push({ kind: "event", x, y, ev: m.ev });
      }
      const { shown, hidden } = placeLabels(labels, getS<number>("ov.maxLabels"));
      g.fillStyle = pal().text;
      for (const l of labels) if (shown.has(l.id)) g.fillText(l.text, l.x, l.y + gap / 2 + 4);
      if (hidden.length) { const t = `+${hidden.length} liquidation labels hidden · hover markers`; g.fillStyle = "rgba(148,163,184,0.9)"; g.fillText(t, 8, h - 8); }
    }
    hits.current = out;
  };

  useEffect(() => { // repaint on every pan/zoom/resize and on new data; coalesced into one frame
    let q = 0; const go = () => { cancelAnimationFrame(q); q = requestAnimationFrame(() => draw.current()); };
    chart.timeScale().subscribeVisibleLogicalRangeChange(go);
    const wrap = cv.current!.parentElement!, ro = new ResizeObserver(go);
    ro.observe(wrap); wrap.addEventListener("wheel", go, { passive: true }); wrap.addEventListener("pointermove", go);
    return () => { chart.timeScale().unsubscribeVisibleLogicalRangeChange(go); ro.disconnect(); wrap.removeEventListener("wheel", go); wrap.removeEventListener("pointermove", go); cancelAnimationFrame(q); };
  }, [chart]);
  useEffect(() => { requestAnimationFrame(() => draw.current()); }, [rev, merged, clusters, ov, sel]);

  // click details (chart click is delivered by lightweight-charts; hit-test our own shapes)
  useEffect(() => {
    const onClick = (p: { point?: { x: number; y: number } }) => {
      if (!p.point) return;
      const { x, y } = p.point;
      const ev = hits.current.find((h) => h.kind === "event" && Math.hypot(h.x - x, h.y - y) < 12) as Extract<Hit, { kind: "event" }> | undefined;
      const cl = hits.current.find((h) => h.kind === "cluster" && x >= h.x0 && x <= h.x1 && y >= h.y0 && y <= h.y1) as Extract<Hit, { kind: "cluster" }> | undefined;
      if (ev) {
        const usd = ev.ev.reduce((a, e) => a + e.usd, 0), shown = [...ev.ev].sort((a, b) => b.usd - a.usd).slice(0, 4);
        setPop({ x, y, lines: [`${ev.ev[0].side} liquidation · ${ev.ev.length} event${ev.ev.length > 1 ? "s" : ""} · ${money(usd)} observed`,
          ...shown.map((e) => `${new Date(e.ts).toISOString().slice(11, 19)}Z  ${e.price} × ${e.qty}  = ${money(e.usd)}`), "source: Binance !forceOrder@arr"] });
      } else if (cl) {
        const c = cl.c;
        useStore.getState().set({ liqSel: c });
        setPop({ x, y, lines: [`${c.kind} cluster (observed events)`, `price ${c.lo} – ${c.hi}  centre ≈ ${c.center.toFixed(4)}`, `total ${money(c.usd)} · LONG ${money(c.long)} · SHORT ${money(c.short)}`,
          `${c.n} events  ${new Date(c.first).toISOString().slice(11, 19)} → ${new Date(c.last).toISOString().slice(11, 19)}Z`] });
      } else setPop(null);
    };
    chart.subscribeClick(onClick);
    return () => chart.unsubscribeClick(onClick);
  }, [chart]);

  useEffect(() => { // hover details for any marker (also those whose label was decluttered away)
    const onMove = (p: { point?: { x: number; y: number } }) => {
      if (!p.point) { setTip(null); return; }
      const { x, y } = p.point, ev = hits.current.find((h) => h.kind === "event" && Math.hypot(h.x - x, h.y - y) < 10) as Extract<Hit, { kind: "event" }> | undefined;
      setTip(ev ? { x, y, lines: [`${ev.ev[0].side} liquidation · ${ev.ev.length} event${ev.ev.length > 1 ? "s" : ""} · ${money(ev.ev.reduce((a, e) => a + e.usd, 0))} observed`,
        `${new Date(ev.ev[0].ts).toISOString().slice(11, 19)}Z · click for the largest events`] } : null);
    };
    chart.subscribeCrosshairMove(onMove);
    return () => chart.unsubscribeCrosshairMove(onMove);
  }, [chart]);

  return (
    <>
      <canvas ref={cv} className="absolute inset-0 w-full h-full pointer-events-none z-[5]" />
      {tip && !pop && <div className="absolute z-20 pointer-events-none bg-panel/95 border border-line rounded px-2 py-1 text-[11px] mono shadow-xl max-w-[420px]" style={{ left: tip.x + 10, top: tip.y + 14 }}>
        {tip.lines.map((l, i) => <div key={i} className={i === 0 ? "font-semibold text-slate-100" : "text-slate-300"}>{l}</div>)}</div>}
      {pop && <div className="absolute z-20 bg-panel border border-line rounded px-2 py-1 text-xs mono shadow-xl max-w-[420px]" style={{ left: Math.min(pop.x + 10, 9999), top: pop.y + 10 }}
        onClick={() => setPop(null)} title="click to close">{pop.lines.map((l, i) => <div key={i} className={i === 0 ? "font-semibold text-slate-100" : "text-slate-300"}>{l}</div>)}</div>}
    </>
  );
}
