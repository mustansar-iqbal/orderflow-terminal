import { useEffect, useRef, useState } from "react";
import { FpCandle, imbalances, pocLevel, totals } from "../lib/footprint";
import { live, useStore } from "../store";
import { pal } from "../lib/theme";

type Mode = "bidask" | "volume" | "delta" | "deltavol" | "imbalance";
const MODES: [Mode, string][] = [["bidask", "Bid × Ask"], ["volume", "Volume"], ["delta", "Delta"], ["deltavol", "Delta + Vol"], ["imbalance", "Imbalance"]];
const COL_W = 124, AXIS_W = 76, HEAD_H = 20, FOOT_H = 54;
const fmt = (q: number) => (q >= 1000 ? `${(q / 1000).toFixed(1)}k` : q >= 100 ? q.toFixed(0) : q >= 10 ? q.toFixed(1) : q >= 1 ? q.toFixed(2) : q.toFixed(3));

/** Canvas renderer. Cells come only from executed trades (REST backfill + live aggTrade stream).
 *  Candles outside the trade coverage window are simply absent - never synthesised from OHLCV. */
export default function FootprintCanvas() {
  const ref = useRef<HTMLCanvasElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const view = useRef({ offset: 0, rowH: 18, centerLevel: 0, follow: true });
  const [mode, setMode] = useState<Mode>("bidask");
  const [ratio, setRatio] = useState(3);
  const rev = useStore((s) => s.rev);
  const { symbol, group, lastPrice } = useStore();
  const modeRef = useRef({ mode, ratio }); modeRef.current = { mode, ratio };
  const draw = useRef<() => void>(() => {});

  draw.current = () => {
    const cv = ref.current, wrap = box.current;
    if (!cv || !wrap) return;
    const dpr = window.devicePixelRatio || 1, W = wrap.clientWidth, H = wrap.clientHeight;
    if (cv.width !== W * dpr || cv.height !== H * dpr) { cv.width = W * dpr; cv.height = H * dpr; cv.style.width = `${W}px`; cv.style.height = `${H}px`; }
    const g = cv.getContext("2d")!; g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = pal().bg; g.fillRect(0, 0, W, H);
    const v = view.current, { mode: md, ratio: rt } = modeRef.current;
    const candles = [...live.fp.values()].sort((a, b) => a.t - b.t);
    if (!candles.length) {
      g.fillStyle = pal().axis; g.font = "13px sans-serif";
      g.fillText(useStore.getState().snapshotReady ? "No executed-trade coverage yet for this symbol/interval." : "Loading trade history…", 20, 30);
      return;
    }
    const step = group * live.tick, prec = live.precision;
    const plotW = W - AXIS_W, plotH = H - HEAD_H - FOOT_H;
    const nCols = Math.max(1, Math.floor(plotW / COL_W));
    v.offset = Math.max(0, Math.min(v.offset, Math.max(0, candles.length - nCols)));
    const end = candles.length - v.offset, vis = candles.slice(Math.max(0, end - nCols), end);
    const rows = Math.floor(plotH / v.rowH);
    if (v.follow || !v.centerLevel) {
      const anchor = (v.offset === 0 && lastPrice ? lastPrice : vis[vis.length - 1].ohlc?.[3]) ?? 0;
      v.centerLevel = Math.floor(anchor / step);
    }
    const top = v.centerLevel + Math.floor(rows / 2);
    const y = (lvl: number) => HEAD_H + (top - lvl) * v.rowH;
    // price axis + grid
    g.font = "12px ui-monospace, Menlo, monospace"; g.textBaseline = "middle";
    for (let i = 0; i < rows; i++) {
      const lvl = top - i;
      g.fillStyle = i % 2 ? pal().rowAlt : pal().bg; g.fillRect(0, HEAD_H + i * v.rowH, plotW, v.rowH);
      g.fillStyle = pal().axis; g.textAlign = "left"; g.fillText((lvl * step).toFixed(prec), plotW + 6, HEAD_H + i * v.rowH + v.rowH / 2);
    }
    let maxVol = 1;
    for (const c of vis) for (const [b, a] of c.levels.values()) maxVol = Math.max(maxVol, b + a);
    vis.forEach((c: FpCandle, ci) => {
      const x0 = ci * COL_W, mid = x0 + COL_W / 2 + 4;
      const poc = pocLevel(c), im = md === "imbalance" ? imbalances(c, rt) : null;
      g.fillStyle = pal().axis; g.textAlign = "center";
      g.fillText(new Date(c.t).toISOString().slice(5, 16).replace("T", " "), x0 + COL_W / 2, 9);
      for (const [lvl, [b, a]] of c.levels) {
        const yy = y(lvl); if (yy < HEAD_H - 1 || yy > HEAD_H + plotH) continue;
        const inten = Math.min(1, (b + a) / maxVol);
        const d = a - b;
        g.fillStyle = md === "delta" || md === "deltavol"
          ? (d >= 0 ? `rgba(38,166,154,${0.12 + 0.6 * Math.min(1, Math.abs(d) / (maxVol * 0.6))})` : `rgba(239,83,80,${0.12 + 0.6 * Math.min(1, Math.abs(d) / (maxVol * 0.6))})`)
          : `rgba(70,110,190,${0.08 + 0.5 * inten})`;
        g.fillRect(x0 + 8, yy + 0.5, COL_W - 10, v.rowH - 1);
        const t = md === "volume" ? [fmt(b + a)] : md === "delta" ? [fmt(d)] : md === "deltavol" ? [`${fmt(d)}/${fmt(b + a)}`] : [fmt(b), fmt(a)];
        const ty = yy + v.rowH / 2;
        if (t.length === 1) { g.fillStyle = pal().text; g.textAlign = "center"; g.fillText(t[0], mid, ty); }
        else {
          g.textAlign = "right"; g.fillStyle = im?.sell.has(lvl) ? (im.stackedSell.has(lvl) ? "#ff8a80" : "#f6465d") : pal().text; g.fillText(t[0], mid - 4, ty);
          g.textAlign = "left"; g.fillStyle = im?.buy.has(lvl) ? (im.stackedBuy.has(lvl) ? "#69f0ae" : "#0ecb81") : pal().text; g.fillText(t[1], mid + 4, ty);
          if (im?.stackedBuy.has(lvl)) { g.fillStyle = "#69f0ae"; g.fillRect(x0 + COL_W - 3, yy + 1, 2, v.rowH - 2); }
          if (im?.stackedSell.has(lvl)) { g.fillStyle = "#ff8a80"; g.fillRect(x0 + 5, yy + 1, 2, v.rowH - 2); }
        }
        if (lvl === poc) { g.strokeStyle = "#fcd535"; g.lineWidth = 1; g.strokeRect(x0 + 8.5, yy + 0.5, COL_W - 11, v.rowH - 1); }
      }
      // OHLC marker (executed-trade open/close)
      if (c.ohlc) {
        const [o, h, l, cl] = c.ohlc, col = cl >= o ? "#0ecb81" : "#f6465d";
        g.strokeStyle = col; g.lineWidth = 1;
        g.beginPath(); g.moveTo(x0 + 3, y(Math.floor(h / step)) + v.rowH / 2); g.lineTo(x0 + 3, y(Math.floor(l / step)) + v.rowH / 2); g.stroke();
        g.fillStyle = col; const yo = y(Math.floor(o / step)) + v.rowH / 2, yc = y(Math.floor(cl / step)) + v.rowH / 2;
        g.fillRect(x0 + 1, Math.min(yo, yc), 5, Math.max(1, Math.abs(yc - yo)));
      }
      // footer: delta / volume / delta%
      const tt = totals(c), fy = HEAD_H + plotH;
      g.textAlign = "center"; g.fillStyle = tt.delta >= 0 ? "#0ecb81" : "#f6465d";
      g.fillText(`Δ ${fmt(tt.delta)}`, x0 + COL_W / 2, fy + 12);
      g.fillStyle = pal().textDim; g.fillText(`V ${fmt(tt.volume)}`, x0 + COL_W / 2, fy + 28);
      g.fillStyle = pal().axis; g.fillText(`${tt.deltaPct.toFixed(1)}%`, x0 + COL_W / 2, fy + 44);
      g.strokeStyle = pal().border; g.beginPath(); g.moveTo(x0 + COL_W, HEAD_H); g.lineTo(x0 + COL_W, H); g.stroke();
    });
    if (lastPrice && v.offset === 0) { // current price line
      const yy = y(Math.floor(lastPrice / step)) + v.rowH / 2;
      g.strokeStyle = "#fcd535"; g.setLineDash([4, 3]); g.beginPath(); g.moveTo(0, yy); g.lineTo(plotW, yy); g.stroke(); g.setLineDash([]);
      g.fillStyle = "#fcd535"; g.fillRect(plotW, yy - 8, AXIS_W, 16); g.fillStyle = "#000"; g.textAlign = "left"; g.fillText(lastPrice.toFixed(prec), plotW + 4, yy);
    }
    g.fillStyle = pal().bg; g.fillRect(0, HEAD_H + plotH, W, 1);
  };

  useEffect(() => { draw.current(); }, [rev, mode, ratio, symbol, group]);
  useEffect(() => {
    const wrap = box.current!, cv = ref.current!;
    const ro = new ResizeObserver(() => draw.current()); ro.observe(wrap);
    const wheel = (e: WheelEvent) => {
      e.preventDefault(); const v = view.current;
      if (e.ctrlKey || e.metaKey) v.rowH = Math.max(12, Math.min(34, v.rowH + (e.deltaY < 0 ? 1 : -1)));
      else if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey) v.offset = Math.max(0, v.offset + Math.sign(e.deltaX || e.deltaY));
      else { v.follow = false; v.centerLevel += Math.sign(e.deltaY) * 2; }
      draw.current();
    };
    let drag: { x: number; y: number } | null = null;
    const down = (e: PointerEvent) => { drag = { x: e.clientX, y: e.clientY }; cv.setPointerCapture(e.pointerId); };
    const move = (e: PointerEvent) => {
      if (!drag) return; const v = view.current;
      const dx = Math.round((e.clientX - drag.x) / COL_W), dy = Math.round((e.clientY - drag.y) / v.rowH);
      if (dx) { v.offset = Math.max(0, v.offset + dx); drag.x = e.clientX; }
      if (dy) { v.follow = false; v.centerLevel += dy; drag.y = e.clientY; }
      if (dx || dy) draw.current();
    };
    const up = () => { drag = null; };
    const dbl = () => { view.current.follow = true; view.current.offset = 0; draw.current(); };
    cv.addEventListener("wheel", wheel, { passive: false });
    cv.addEventListener("pointerdown", down); cv.addEventListener("pointermove", move); cv.addEventListener("pointerup", up);
    cv.addEventListener("dblclick", dbl);
    return () => { ro.disconnect(); cv.removeEventListener("wheel", wheel); cv.removeEventListener("pointerdown", down);
      cv.removeEventListener("pointermove", move); cv.removeEventListener("pointerup", up); cv.removeEventListener("dblclick", dbl); };
  }, []);

  const cov = live.coverageStart;
  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center gap-2 px-3 h-8 text-sm text-slate-400 border-b border-line bg-panel whitespace-nowrap overflow-hidden">
        <span>Footprint</span>
        {MODES.map(([m, label]) => (
          <button key={m} onClick={() => setMode(m)} className={`px-2 py-0.5 rounded ${m === mode ? "bg-line text-accent font-semibold" : "hover:text-strong"}`}>{label}</button>
        ))}
        {mode === "imbalance" && <label>ratio <input type="number" min={1.5} step={0.5} value={ratio} onChange={(e) => setRatio(+e.target.value || 3)} className="w-12 bg-bg border border-line rounded px-1" /></label>}
        <span className="ml-auto mono text-xs" title="drag = pan · ctrl+wheel = zoom · double-click = follow live">trade coverage from {cov ? new Date(cov).toISOString().slice(11, 19) + "Z" : "—"}</span>
      </div>
      <div ref={box} className="flex-1 min-h-0 relative"><canvas ref={ref} className="absolute inset-0 cursor-grab" /></div>
    </div>
  );
}
