import { useEffect, useMemo, useRef, useState } from "react";
import { useNow } from "../lib/feedStatus";
import { Heatmap, TF_MS } from "../lib/liq";
import { useSymbolLiqs } from "../lib/useLiq";
import { useStore } from "../store";
import { pal, useTheme } from "../lib/theme";

const PCTS = [0.02, 0.05, 0.1, 0.25, 0.5, 1];
const RED = "246,70,93", GREEN = "14,203,129";
const fmt = (x: number) => (x >= 1e6 ? `$${(x / 1e6).toFixed(2)}M` : x >= 1e3 ? `$${(x / 1e3).toFixed(1)}K` : `$${x.toFixed(0)}`);
const AXIS = 64, FOOT = 18;

/** Price × time heatmap of OBSERVED liquidation notional (red = LONG liquidated, green = SHORT liquidated).
 *  Cells are added incrementally per new event; the grid is rebuilt only when symbol / timeframe / tick / clear changes.
 *  ponytail: cells are never evicted when events age out of the bounded feed; bounded in practice by distinct (time,price) cells. */
export default function LiqHeatmap() {
  const mode = useTheme((s) => s.mode);
  const symbol = useStore((s) => s.symbol), symbols = useStore((s) => s.symbols), last = useStore((s) => s.lastPrice);
  const clearedAt = useStore((s) => s.liqClearedAt);
  const events = useSymbolLiqs();
  const now = useNow(5000); // slides the time axis even when no events arrive
  const [tf, setTf] = useState("5m"), [pct, setPct] = useState(0.1);
  const [px, setPx] = useState(16), [off, setOff] = useState(0); // px per bucket, buckets scrolled back from "now"
  const [tip, setTip] = useState<{ x: number; y: number; text: string[] } | null>(null);
  const box = useRef<HTMLDivElement>(null), cv = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 600, h: 200 });
  const drag = useRef<{ x: number; off: number } | null>(null);

  const meta = symbols.find((s) => s.symbol === symbol);
  const ref = events[0]?.price ?? last ?? 0;
  const tickSize = meta?.tick_size ?? 0.01;
  const tick = Math.max(tickSize, Math.round((ref * pct) / 100 / tickSize) * tickSize);
  const prec = meta?.price_precision ?? 2;

  const grid = useRef<{ key: string; h: Heatmap; seen: Set<string> } | null>(null);
  const key = `${symbol}|${tf}|${tick}|${clearedAt}`;
  const map = useMemo(() => {
    if (!grid.current || grid.current.key !== key) grid.current = { key, h: new Heatmap({ tf, tick }), seen: new Set() };
    const g = grid.current;
    for (const e of events) if (!g.seen.has(e.id)) { g.seen.add(e.id); g.h.add(e); }
    return g.h;
  }, [events, key, tf, tick]);

  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setSize({ w: Math.max(200, e.contentRect.width), h: Math.max(80, e.contentRect.height) }));
    ro.observe(box.current!);
    return () => ro.disconnect();
  }, []);

  const w = TF_MS[tf];
  const geo = useMemo(() => {
    const plotW = size.w - AXIS, plotH = size.h - FOOT;
    const nCols = Math.max(1, Math.floor(plotW / px));
    const endBucket = Math.floor(now / w) - off, startBucket = endBucket - nCols + 1;
    const vis = [...map.cells.values()].filter((c) => c.t / w >= startBucket && c.t / w <= endBucket);
    let lo = Infinity, hi = -Infinity, max = 0;
    for (const c of vis) { lo = Math.min(lo, c.p); hi = Math.max(hi, c.p); max = Math.max(max, c.long + c.short); }
    if (!vis.length) { const p = Math.floor((ref || 1) / tick); lo = p - 5; hi = p + 5; }
    lo -= 2; hi += 2;
    return { plotW, plotH, nCols, startBucket, endBucket, vis, lo, hi, max, rows: hi - lo + 1 };
  }, [map, size, px, off, w, ref, tick, events, now]);

  useEffect(() => {
    const c = cv.current!, g = c.getContext("2d")!, dpr = devicePixelRatio || 1;
    c.width = size.w * dpr; c.height = size.h * dpr; g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = pal().bg; g.fillRect(0, 0, size.w, size.h);
    const { plotW, plotH, startBucket, vis, lo, rows, max } = geo, rh = plotH / rows;
    g.strokeStyle = pal().grid; g.fillStyle = pal().axis; g.font = "11px ui-monospace, monospace"; g.textAlign = "left";
    const step = Math.max(1, Math.ceil(rows / (plotH / 40)));
    for (let r = 0; r < rows; r += step) {
      const y = plotH - (r + 0.5) * rh;
      g.beginPath(); g.moveTo(0, y); g.lineTo(plotW, y); g.stroke();
      g.fillText(((lo + r) * tick).toFixed(prec), plotW + 4, y + 4);
    }
    for (const cell of vis) {
      const x = (cell.t / w - startBucket) * px, y = plotH - (cell.p - lo + 1) * rh, tot = cell.long + cell.short;
      g.fillStyle = `rgba(${cell.long >= cell.short ? RED : GREEN},${0.2 + 0.8 * Math.sqrt(tot / max)})`;
      g.fillRect(x, y, Math.max(1, px - 1), Math.max(1, rh - 1));
    }
    if (last) { // last traded price reference
      const y = plotH - (last / tick - lo + 0.5) * rh;
      if (y > 0 && y < plotH) { g.strokeStyle = "#fcd535"; g.setLineDash([4, 3]); g.beginPath(); g.moveTo(0, y); g.lineTo(plotW, y); g.stroke(); g.setLineDash([]); }
    }
    g.fillStyle = pal().axis; g.textAlign = "center";
    const every = Math.max(1, Math.ceil(70 / px));
    for (let i = 0; i < geo.nCols; i += every) {
      const t = (startBucket + i) * w;
      g.fillText(new Date(t).toISOString().slice(w >= 3600e3 ? 5 : 11, w >= 3600e3 ? 13 : 16).replace("T", " "), i * px + 30, size.h - 4);
    }
  }, [geo, size, px, tick, prec, w, last, mode]);

  const hover = (e: React.PointerEvent) => {
    const r = cv.current!.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    if (drag.current) { setOff(Math.max(0, drag.current.off + Math.round((x - drag.current.x) / px))); setTip(null); return; }
    if (x > geo.plotW || y > geo.plotH) return setTip(null);
    const bucket = geo.startBucket + Math.floor(x / px), p = geo.lo + Math.floor((geo.plotH - y) / (geo.plotH / geo.rows));
    const c = map.cells.get(map.key(bucket * w, p));
    const head = `${new Date(bucket * w).toISOString().slice(0, 16).replace("T", " ")}Z · ${(p * tick).toFixed(prec)}–${((p + 1) * tick).toFixed(prec)}`;
    setTip({ x: x + 12, y: y + 12, text: c ? [head, `LONG liq ${fmt(c.long)}`, `SHORT liq ${fmt(c.short)}`, `total ${fmt(c.long + c.short)} · ${c.n} event${c.n > 1 ? "s" : ""}`] : [head, "no observed events"] });
  };

  const sel = "bg-bg border border-line rounded px-1 py-0.5 text-slate-200";
  return (
    <div className="h-full flex flex-col">
      <div className="flex items-center gap-3 px-3 py-1 text-xs text-slate-400 shrink-0 flex-wrap">
        <span className="text-slate-200 font-semibold">{symbol}</span>
        <label>TF <select className={sel} value={tf} onChange={(e) => { setTf(e.target.value); setOff(0); }}>{Object.keys(TF_MS).map((t) => <option key={t}>{t}</option>)}</select></label>
        <label>Price bin <select className={sel} value={pct} onChange={(e) => setPct(+e.target.value)}>{PCTS.map((p) => <option key={p} value={p}>{p}%</option>)}</select> = {tick.toFixed(prec)}</label>
        <label>Zoom <input type="range" min={6} max={60} value={px} onChange={(e) => setPx(+e.target.value)} className="align-middle w-20" /></label>
        <button className="px-2 border border-line rounded hover:text-strong" onClick={() => setOff(0)} disabled={!off}>⇥ now</button>
        <span className="ml-auto text-slate-500">Observed events only (Binance snapshot-throttled) · not complete exchange liquidations · wheel = zoom · drag = scroll</span>
      </div>
      <div ref={box} className="flex-1 min-h-0 relative cursor-grab select-none"
        onWheel={(e) => setPx((p) => Math.max(6, Math.min(60, p + (e.deltaY < 0 ? 2 : -2))))}>
        <canvas ref={cv} className="absolute inset-0 w-full h-full touch-none"
          onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); drag.current = { x: e.clientX - cv.current!.getBoundingClientRect().left, off }; }}
          onPointerMove={hover} onPointerUp={() => { drag.current = null; }} onPointerLeave={() => setTip(null)} />
        {!geo.vis.length && <div className="absolute inset-0 grid place-items-center text-slate-500 text-sm pointer-events-none">No observed liquidation events for {symbol} in this view yet</div>}
        {tip && <div className="absolute z-10 pointer-events-none bg-panel border border-line rounded px-2 py-1 text-xs mono shadow-xl" style={{ left: Math.min(tip.x, size.w - 230), top: tip.y }}>
          {tip.text.map((t, i) => <div key={i} className={t.startsWith("LONG") ? "text-down" : t.startsWith("SHORT") ? "text-up" : ""}>{t}</div>)}</div>}
      </div>
    </div>
  );
}
