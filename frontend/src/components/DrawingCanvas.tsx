import type { IChartApi, ISeriesApi, Logical } from "lightweight-charts";
import { useEffect, useRef } from "react";
import { buildPrims, handlesOf } from "../lib/drawings/build";
import { idxOf, snap, timeAt, type Magnet } from "../lib/drawings/coords";
import { hitPrims, textBox, type Prim, type Scale } from "../lib/drawings/prim";
import { makeDrawing, useDrawings, visibleFor } from "../lib/drawings/store";
import { TOOL_BY_ID, TOOLS, type Drawing, type Pt } from "../lib/drawings/tools";
import { useTool } from "../lib/drawings/ui";
import { INTERVAL_MS } from "../lib/footprint";
import { getS } from "../lib/settings/store";
import { live, useStore } from "../store";
import { pal } from "../lib/theme";

const DASH = [[], [6, 4], [2, 3]];
const HANDLE_R = 8, TEXT_TOOLS = ["text", "callout", "pricenote"];
interface Draft { tool: string; pts: Pt[]; down: { x: number; y: number } | null; pressed: boolean }
interface Drag { kind: "move" | "handle"; orig: Drawing[]; li0: number; p0: number; handle?: number; id?: string }
const isTyping = (t: EventTarget | null) => t instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName);

function paint(g: CanvasRenderingContext2D, ps: Prim[], d: Drawing) {
  const s = d.style;
  for (const p of ps) {
    g.save(); g.globalAlpha = p.al ?? 1; g.lineCap = g.lineJoin = "round";
    const col = p.c ?? s.color, w = p.w ?? s.width; g.strokeStyle = col; g.lineWidth = w; g.setLineDash(DASH[p.dash ?? s.dash] ?? []);
    const fill = () => { if (p.fill) { g.save(); g.globalAlpha = (p.al ?? 1) * (p.fa ?? 0.15); g.fillStyle = p.fill; g.fill(); g.restore(); } };
    switch (p.k) {
      case "seg":
        g.beginPath(); g.moveTo(p.a.x, p.a.y); g.lineTo(p.b.x, p.b.y); g.stroke();
        if (p.arrow) { const a = Math.atan2(p.b.y - p.a.y, p.b.x - p.a.x), n = 8 + w; g.setLineDash([]); g.beginPath(); g.moveTo(p.b.x, p.b.y); g.lineTo(p.b.x - n * Math.cos(a - 0.4), p.b.y - n * Math.sin(a - 0.4)); g.lineTo(p.b.x - n * Math.cos(a + 0.4), p.b.y - n * Math.sin(a + 0.4)); g.closePath(); g.fillStyle = col; g.fill(); }
        break;
      case "poly":
        if (!p.pts.length) break;
        g.beginPath(); p.pts.forEach((q, i) => (i ? g.lineTo(q.x, q.y) : g.moveTo(q.x, q.y))); if (p.close !== false && p.pts.length > 2) g.closePath();
        fill(); if (w > 0) g.stroke(); break;
      case "ell": g.beginPath(); g.ellipse(p.cx, p.cy, Math.max(0, p.rx), Math.max(0, p.ry), 0, 0, Math.PI * 2); fill(); if (w > 0) g.stroke(); break;
      case "arc": g.beginPath(); g.arc(p.cx, p.cy, Math.max(0, p.r), p.a0, p.a1); g.stroke(); break;
      case "txt": {
        const size = p.size ?? 12, b = textBox(p);
        if (p.bg) { g.fillStyle = p.bg; g.globalAlpha = 0.9; g.fillRect(b.x, b.y, b.w, b.h); g.globalAlpha = p.al ?? 1; }
        g.fillStyle = p.tc ?? "#e2e8f0"; g.font = `${size}px ui-monospace, monospace`; g.textBaseline = "middle"; g.textAlign = "left";
        p.text.split("\n").forEach((l, i) => g.fillText(l, b.x + 4, b.y + 2 + (size + 3) * (i + 0.5)));
        break;
      }
      case "mark": {
        g.fillStyle = col; g.beginPath();
        if (p.kind === "up") { g.moveTo(p.x, p.y); g.lineTo(p.x - 8, p.y + 14); g.lineTo(p.x + 8, p.y + 14); }
        else if (p.kind === "down") { g.moveTo(p.x, p.y); g.lineTo(p.x - 8, p.y - 14); g.lineTo(p.x + 8, p.y - 14); }
        else { g.moveTo(p.x, p.y); g.lineTo(p.x, p.y - 24); g.lineTo(p.x + 16, p.y - 18); g.lineTo(p.x, p.y - 12); g.strokeStyle = col; g.lineWidth = 2; g.stroke(); }
        g.fill(); break;
      }
    }
    g.restore();
  }
}

/** Interactive drawing layer. Anchors live in market coordinates (time, price); pixels exist only while painting / hit-testing.
 *  Mouse events are taken in the CAPTURE phase (lightweight-charts 4.x listens to mousedown) so a drag on a drawing never pans the chart. */
export default function DrawingCanvas({ chart, series, rev }: { chart: IChartApi; series: ISeriesApi<"Candlestick">; rev: number }) {
  const cv = useRef<HTMLCanvasElement>(null);
  const symbol = useStore((s) => s.symbol), interval = useStore((s) => s.interval);
  const dr = useDrawings(), tool = useTool((s) => s.tool);
  const draft = useRef<Draft | null>(null), drag = useRef<Drag | null>(null), cursor = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => { useDrawings.getState().setSymbol(symbol); }, [symbol]);

  const geo = () => {
    const c = cv.current!, ts = chart.timeScale(), ms = INTERVAL_MS[useStore.getState().interval], k = live.klines;
    const W = c.clientWidth, H = c.clientHeight, plotW = W - (chart.priceScale("right").width() || 0), plotH = H - (ts.height() || 0);
    const S: Scale = { x: (t) => ts.logicalToCoordinate(idxOf(k, t, ms) as Logical) ?? NaN, y: (p) => series.priceToCoordinate(p) ?? NaN, W: plotW, H: plotH, interval: ms, kl: k, fmt: (p) => p.toFixed(live.precision) };
    const toPt = (x: number, y: number, mode: Magnet): { pt: Pt; li: number } | null => {
      const li = ts.coordinateToLogical(x) as number | null, p = series.coordinateToPrice(y);
      if (li === null || p === null) return null;
      return { li, pt: snap(k, ms, { t: timeAt(k, li, ms), p }, y, S.y, mode) };
    };
    return { S, plotW, plotH, ms, k, toPt };
  };
  const visible = () => { const D = useDrawings.getState(); return D.hideAll ? [] : visibleFor(D.list(), useStore.getState().interval).filter((d) => !d.hidden); };

  const redraw = useRef<() => void>(() => {});
  redraw.current = () => {
    const c = cv.current; if (!c) return;
    const dpr = devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight;
    if (c.width !== w * dpr || c.height !== h * dpr) { c.width = w * dpr; c.height = h * dpr; }
    const g = c.getContext("2d")!; g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
    const { S, plotW, plotH, toPt } = geo(), D = useDrawings.getState();
    g.save(); g.beginPath(); g.rect(0, 0, plotW, plotH); g.clip();
    for (const d of visible()) paint(g, buildPrims(d, S), d);
    const dft = draft.current;
    if (dft) { // live preview: remaining anchors follow the cursor
      const n = TOOL_BY_ID[dft.tool].n, cur = cursor.current && toPt(cursor.current.x, cursor.current.y, getS<Magnet>("draw.magnet"))?.pt;
      const pts = n === 0 ? dft.pts : [...dft.pts, ...Array(Math.max(0, n - dft.pts.length)).fill(cur ?? dft.pts[dft.pts.length - 1])];
      if (pts.length) { const tmp = makeDrawing(dft.tool, pts, "", { color: getS<string>("draw.color"), width: getS<number>("draw.width") }); g.globalAlpha = 0.85; paint(g, buildPrims(tmp, S), tmp); g.globalAlpha = 1; }
    }
    g.restore();
    const sel = new Set(D.selected);
    for (const d of visible()) {
      if (!sel.has(d.id)) continue;
      for (const hnd of handlesOf(d, S)) { if (!Number.isFinite(hnd.x + hnd.y)) continue; g.fillStyle = pal().bg; g.strokeStyle = d.locked || D.lockAll ? "#64748b" : "#fcd535"; g.lineWidth = 2; g.beginPath(); g.arc(hnd.x, hnd.y, 5, 0, Math.PI * 2); g.fill(); g.stroke(); }
    }
  };

  useEffect(() => { requestAnimationFrame(() => redraw.current()); }, [rev, dr.db, dr.selected, dr.hideAll, dr.lockAll, dr.symbol, interval, tool]);
  useEffect(() => { // chart moved / resized / price scale dragged
    let q = 0; const go = () => { cancelAnimationFrame(q); q = requestAnimationFrame(() => redraw.current()); };
    const wrap = cv.current!.parentElement!, ro = new ResizeObserver(go);
    chart.timeScale().subscribeVisibleLogicalRangeChange(go); ro.observe(wrap);
    wrap.addEventListener("wheel", go, { passive: true }); wrap.addEventListener("mousemove", go, { passive: true });
    return () => { chart.timeScale().unsubscribeVisibleLogicalRangeChange(go); ro.disconnect(); wrap.removeEventListener("wheel", go); wrap.removeEventListener("mousemove", go); cancelAnimationFrame(q); };
  }, [chart]);

  useEffect(() => {
    const wrap = cv.current!.parentElement!;
    wrap.classList.toggle("drawing-active", !!tool);
    return () => wrap.classList.remove("drawing-active");
  }, [tool]);

  useEffect(() => {
    const wrap = cv.current!.parentElement!;
    const local = (e: MouseEvent) => { const r = wrap.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    const stop = (e: Event) => { e.stopPropagation(); e.preventDefault(); };
    const locked = (d: Drawing) => d.locked || useDrawings.getState().lockAll;

    const finish = (pts: Pt[], toolId: string) => {
      const style = { color: getS<string>("draw.color"), width: getS<number>("draw.width") };
      const d = makeDrawing(toolId, pts, useStore.getState().interval, style, getS<boolean>("draw.allTf"));
      if (d.pos) d.pos = { account: getS("draw.account"), riskPct: getS("draw.risk"), leverage: getS("draw.leverage"), feeBps: getS("draw.fee") };
      if (TEXT_TOOLS.includes(toolId)) { const t = window.prompt("Text", ""); if (t === null) { draft.current = null; return; } d.style.text = t; }
      useDrawings.getState().add(d); draft.current = null;
      if (!getS<boolean>("draw.keep")) useTool.getState().set(null);
      redraw.current();
    };

    const onDown = (e: MouseEvent) => {
      if (e.button !== 0 || (e.target as HTMLElement).closest("button,input,select,textarea,[data-nodraw]")) return;
      const { x, y } = local(e), G = geo(), D = useDrawings.getState(), t = useTool.getState().tool;
      if (x > G.plotW || y > G.plotH) return; // axes keep their native scaling
      if (t) {
        const def = TOOL_BY_ID[t], hit = G.toPt(x, y, def.n === 0 ? "off" : getS<Magnet>("draw.magnet")); if (!hit) return;
        stop(e); if (D.hideAll) D.toggleHideAll();
        if (def.n === 0) { draft.current = { tool: t, pts: [hit.pt], down: null, pressed: true }; return; }
        if (!draft.current) draft.current = { tool: t, pts: [], down: { x, y }, pressed: true };
        draft.current.pts.push(hit.pt);
        if (draft.current.pts.length >= def.n) finish(draft.current.pts, t); else redraw.current();
        return;
      }
      if (D.hideAll) return;
      const hit = G.toPt(x, y, "off"); if (!hit) return;
      const list = visible();
      for (const d of list) { // endpoint handles of selected drawings win over bodies
        if (!D.selected.includes(d.id) || locked(d)) continue;
        const i = handlesOf(d, G.S).findIndex((h) => Math.hypot(h.x - x, h.y - y) <= HANDLE_R);
        if (i >= 0) { stop(e); D.snapshot(); drag.current = { kind: "handle", orig: D.list(), li0: hit.li, p0: hit.pt.p, handle: i, id: d.id }; return; }
      }
      const top = [...list].reverse().find((d) => hitPrims(buildPrims(d, G.S), x, y, 6));
      if (!top) { if (D.selected.length) D.select([]); return; }
      stop(e); D.select([top.id], e.shiftKey);
      if (!locked(top)) { D.snapshot(); drag.current = { kind: "move", orig: D.list(), li0: hit.li, p0: hit.pt.p }; }
    };

    const onMove = (e: MouseEvent) => {
      const { x, y } = local(e); cursor.current = { x, y };
      const dg = drag.current, dft = draft.current;
      if (!dg && !(dft && dft.pressed && TOOL_BY_ID[dft.tool].n === 0)) { if (dft) redraw.current(); return; }
      const G = geo();
      if (dft && TOOL_BY_ID[dft.tool].n === 0) { const h = G.toPt(x, y, "off"); if (h) dft.pts.push(h.pt); redraw.current(); return; }
      if (!dg) return;
      const h = G.toPt(x, y, dg.kind === "handle" ? getS<Magnet>("draw.magnet") : "off"); if (!h) return;
      const D = useDrawings.getState(), sel = new Set(D.selected);
      if (dg.kind === "handle") D.live(dg.orig.map((d) => (d.id === dg.id ? { ...d, pts: d.pts.map((p, i) => (i === dg.handle ? h.pt : p)) } : d)));
      else { // move by bar-index and price delta so gaps / future bars behave
        const di = h.li - dg.li0, dp = h.pt.p - dg.p0;
        D.live(dg.orig.map((d) => (sel.has(d.id) && !locked(d) ? { ...d, pts: d.pts.map((p) => ({ t: timeAt(G.k, idxOf(G.k, p.t, G.ms) + di, G.ms), p: p.p + dp })) } : d)));
      }
      redraw.current();
    };

    const onUp = (e: MouseEvent) => {
      if (drag.current) { drag.current = null; useDrawings.getState().endDrag(); redraw.current(); return; }
      const dft = draft.current; if (!dft) return;
      dft.pressed = false;
      if (TOOL_BY_ID[dft.tool].n === 0) { if (dft.pts.length >= 2) finish(dft.pts, dft.tool); else draft.current = null; return; }
      const { x, y } = local(e);
      if (dft.down && dft.pts.length === 1 && Math.hypot(x - dft.down.x, y - dft.down.y) > 6) { // press-drag-release style
        const h = geo().toPt(x, y, getS<Magnet>("draw.magnet")); if (h) { dft.pts.push(h.pt); if (dft.pts.length >= TOOL_BY_ID[dft.tool].n) finish(dft.pts, dft.tool); else redraw.current(); }
      }
      dft.down = null;
    };

    const onDbl = (e: MouseEvent) => { // edit text of a text-capable drawing
      if (useTool.getState().tool) return;
      const { x, y } = local(e), G = geo(), top = [...visible()].reverse().find((d) => hitPrims(buildPrims(d, G.S), x, y, 6));
      if (!top || !TEXT_TOOLS.includes(top.tool) || locked(top)) return;
      stop(e); const t = window.prompt("Text", top.style.text); if (t !== null) useDrawings.getState().patch(top.id, { style: { ...top.style, text: t } });
    };

    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target)) return;
      const D = useDrawings.getState(), mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
      if (e.key === "Escape") { draft.current = null; useTool.getState().set(null); D.select([]); redraw.current(); return; }
      if (e.key === "Delete" || e.key === "Backspace") { if (D.selected.length) { e.preventDefault(); D.remove(D.selected); } return; }
      if (mod && k === "z") { e.preventDefault(); if (e.shiftKey) D.redo(); else D.undo(); return; }
      if (mod && k === "y") { e.preventDefault(); D.redo(); return; }
      const dt = INTERVAL_MS[useStore.getState().interval] * 3, dp = (live.klines.at(-1)?.[4] ?? 0) * 0.002;
      if (mod && k === "c") { D.copy(); return; }
      if (mod && k === "v") { e.preventDefault(); D.paste(dt, dp); return; }
      if (mod && k === "d") { e.preventDefault(); D.duplicate(dt, dp); return; }
      if (e.altKey && !mod) { // Alt+key picks a tool (event.code so macOS Option layouts work)
        const def = TOOLS.find((t) => t.key && e.code === `Key${t.key.toUpperCase()}`);
        if (def) { e.preventDefault(); useTool.getState().set(def.id); }
      }
    };

    wrap.addEventListener("mousedown", onDown, true); wrap.addEventListener("dblclick", onDbl, true); wrap.addEventListener("mousemove", onMove);
    window.addEventListener("mousemove", onMove); window.addEventListener("mouseup", onUp); window.addEventListener("keydown", onKey);
    return () => {
      wrap.removeEventListener("mousedown", onDown, true); wrap.removeEventListener("dblclick", onDbl, true); wrap.removeEventListener("mousemove", onMove);
      window.removeEventListener("mousemove", onMove); window.removeEventListener("mouseup", onUp); window.removeEventListener("keydown", onKey);
    };
  }, [chart, series]);

  useEffect(() => { draft.current = null; }, [symbol, interval, tool]);
  return <canvas ref={cv} className="absolute inset-0 w-full h-full pointer-events-none z-[5]" />;
}
