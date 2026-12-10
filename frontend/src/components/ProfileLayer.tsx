import type { IChartApi, ISeriesApi, Logical, MouseEventParams } from "lightweight-charts";
import { useEffect, useRef, useState } from "react";
import { fmtQty, INTERVAL_MS } from "../lib/footprint";
import { Developing, nodes, profStats, rebin, type Prof, type Session } from "../lib/profile";
import { sourceProfile, visibleSessions } from "../lib/profileSource";
import { getS, useSettings } from "../lib/settings/store";
import { live, useStore } from "../store";
import { pal } from "../lib/theme";
import Layer, { MONO, rgb, type Frame } from "./layerKit";

interface Spec { id: string; tag: string; prof: Prof; anchorX: number; dir: 1 | -1; maxW: number; lineFrom: number; lineTo: number; labels: boolean; bracket?: [number, number] }
interface Hit { x0: number; x1: number; n: number; rows: Prof; tag: string; total: number }
interface Tip { x: number; y: number; lines: string[] }

let nextId = 0;
const developing = new Developing(), ids = new WeakMap<object, number>();
const idOf = (o: object): number => { let v = ids.get(o); if (v === undefined) { v = ++nextId; ids.set(o, v); } return v; };
const num = (x: number) => x.toFixed(live.precision);

/** Volume profiles on the SAME chart as the candles (shared time / price scale). Built only from executed-trade data: candles without coverage add nothing. */
export default function ProfileLayer({ chart, series, rev }: { chart: IChartApi; series: ISeriesApi<"Candlestick">; rev: number }) {
  const vals = useSettings((s) => s.values), group = useStore((s) => s.group), interval = useStore((s) => s.interval);
  const hits = useRef<Hit[]>([]), [tip, setTip] = useState<Tip | null>(null);

  const paint = (g: CanvasRenderingContext2D, f: Frame) => {
    hits.current = [];
    const k = live.klines, ts = chart.timeScale(), vr = ts.getVisibleLogicalRange(); if (!k.length || !vr) return;
    live.vis = { i0: Math.max(0, Math.floor(vr.from) - 1), i1: Math.min(k.length - 1, Math.ceil(vr.to) + 1) };
    const on = { vis: getS<boolean>("vp.visible"), ses: getS<boolean>("vp.session"), fix: getS<boolean>("vp.fixed"), com: getS<boolean>("vp.composite"), dev: getS<boolean>("vp.developing") };
    if (!Object.values(on).some(Boolean)) return;
    const ms = INTERVAL_MS[interval], step = group * live.tick, off = getS<number>("vp.sessionHour") * 3_600_000, pct = getS<number>("vp.vaPct") / 100;
    const i0 = Math.max(0, Math.floor(vr.from) - 1), i1 = Math.min(k.length - 1, Math.ceil(vr.to) + 1), maxW0 = getS<number>("vp.width");
    const X = (t: number) => { let lo = 0, hi = k.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (k[m][0] < t) lo = m + 1; else hi = m; } return ts.logicalToCoordinate(lo as Logical); };
    const xa = ts.logicalToCoordinate(i0 as Logical), xb = ts.logicalToCoordinate((i0 + 1) as Logical); if (xa === null || xb === null) return;
    const spacing = xb - xa, specs: Spec[] = [], sessions: Session[] = [];
    const base = { offsetMs: off, compositeDays: getS<number>("vp.compositeDays"), fixedFrom: getS<number>("vp.fixedFrom"), fixedTo: getS<number>("vp.fixedTo") };

    if ((on.ses || on.dev) && ms < 86_400_000) sessions.push(...visibleSessions(k, live.fp, off, i0, i1));
    if (on.ses && ms < 86_400_000) sessions.forEach((s, j) => {
      const x0 = X(s.candles[0].t); if (x0 === null) return;
      const last = j === sessions.length - 1, endX = last ? f.plotW : (X(s.end) ?? f.plotW), a = x0 - spacing / 2;
      specs.push({ id: `s${s.start}`, tag: "Sess", prof: profOf(s), anchorX: a, dir: 1, maxW: Math.min(maxW0, Math.max(24, (endX - a) * 0.6)), lineFrom: a, lineTo: Math.min(endX, f.plotW), labels: last });
    });
    if (on.com && ms < 86_400_000) { const p = sourceProfile("composite", k, live.fp, null, base); if (p) specs.push({ id: "comp", tag: "Comp", prof: p.prof, anchorX: 2, dir: 1, maxW: maxW0, lineFrom: 0, lineTo: f.plotW, labels: true }); }
    if (on.vis) { const p = sourceProfile("visible", k, live.fp, { i0, i1 }, base); if (p) specs.push({ id: "vis", tag: "VR", prof: p.prof, anchorX: f.plotW - 2, dir: -1, maxW: maxW0, lineFrom: 0, lineTo: f.plotW, labels: true }); }
    if (on.fix && base.fixedTo > base.fixedFrom) {
      const p = sourceProfile("fixed", k, live.fp, null, base), xs = X(base.fixedFrom), xe = X(base.fixedTo);
      if (p && xs !== null) { const end = xe ?? f.plotW, a = xs - spacing / 2; specs.push({ id: "fix", tag: "Fix", prof: p.prof, anchorX: a, dir: 1, maxW: Math.min(maxW0, Math.max(24, (end - a) * 0.8)), lineFrom: a, lineTo: Math.min(end, f.plotW), labels: true, bracket: [a, end] }); }
    }
    for (const sp of specs) drawProfile(g, f, sp, step, hits.current);
    if (on.dev && ms < 86_400_000) for (const s of sessions) drawDeveloping(g, s, X, step, pct, spacing);
  };
  const profOf = (s: Session): Prof => { const m: Prof = new Map(); for (const c of s.candles) for (const [l, [b, a]] of c.levels) { const x = m.get(l); if (x) { x[0] += b; x[1] += a; } else m.set(l, [b, a]); } return m; };

  function drawProfile(g: CanvasRenderingContext2D, f: Frame, sp: Spec, step: number, hs: Hit[]) {
    const Y = (p: number) => series.priceToCoordinate(p); if (!sp.prof.size) return;
    const pct = getS<number>("vp.vaPct") / 100, rowPx = getS<number>("vp.rowPx"), op = getS<number>("vp.opacity"), split = getS<boolean>("vp.split");
    const buyC = rgb(getS<string>("vp.buyColor")), sellC = rgb(getS<string>("vp.sellColor")), vaC = getS<string>("vp.vaColor"), pocC = getS<string>("vp.pocColor");
    const st = profStats(sp.prof, pct); if (!st) return;
    const ref = Y((st.poc + 1) * step), ref0 = Y(st.poc * step), rh = ref !== null && ref0 !== null ? Math.abs(ref0 - ref) : 0, n = rh > 0 ? Math.max(1, Math.ceil(rowPx / rh)) : 1;
    const rows = rebin(sp.prof, n); let max = 0; for (const [b, a] of rows.values()) max = Math.max(max, b + a); if (!(max > 0)) return;
    const x0 = sp.anchorX, d = sp.dir, shade = getS<boolean>("vp.vaShade");
    if (shade) { const yT = Y((st.vah + 1) * step), yB = Y(st.val * step); if (yT !== null && yB !== null) { g.fillStyle = `rgba(${rgb(vaC)},0.07)`; g.fillRect(Math.min(x0, x0 + d * sp.maxW), yT, sp.maxW, yB - yT); } }
    for (const [kk, [b, a]] of rows) {
      const yT = Y((kk + 1) * n * step), yB = Y(kk * n * step); if (yT === null || yB === null || yB < 0 || yT > f.plotH) continue;
      const w = (sp.maxW * (b + a)) / max, inVa = (kk + 1) * n - 1 >= st.val && kk * n <= st.vah, h = Math.max(1, yB - yT - (yB - yT >= 4 ? 1 : 0)), al = op * (inVa ? 1 : 0.55);
      if (split) { const sw = w * (b / (a + b || 1)), xs = d > 0 ? x0 : x0 - sw; g.fillStyle = `rgba(${sellC},${al})`; g.fillRect(xs, yT, sw, h); g.fillStyle = `rgba(${buyC},${al})`; g.fillRect(d > 0 ? x0 + sw : x0 - w, yT, w - sw, h); }
      else { g.fillStyle = `rgba(${rgb(vaC)},${al})`; g.fillRect(d > 0 ? x0 : x0 - w, yT, w, h); }
    }
    const line = (price: number, col: string, dash: number[], lw: number, label?: string, alpha = 0.9) => {
      const y = Y(price); if (y === null || y < 0 || y > f.plotH) return;
      g.save(); g.strokeStyle = col; g.globalAlpha = alpha; g.lineWidth = lw; g.setLineDash(dash); g.beginPath(); g.moveTo(sp.lineFrom, y); g.lineTo(sp.lineTo, y); g.stroke(); g.restore();
      if (label && sp.labels && getS<boolean>("vp.labels")) { g.font = MONO(10); g.textAlign = d < 0 ? "right" : "left"; g.fillStyle = pal().label; const tw = g.measureText(label).width, lx = d < 0 ? x0 - sp.maxW - 4 : x0 + sp.maxW + 4;
        g.fillRect(d < 0 ? lx - tw - 2 : lx - 2, y - 11, tw + 4, 11); g.fillStyle = col; g.textBaseline = "alphabetic"; g.fillText(label, lx, y - 2); }
    };
    if (getS<boolean>("vp.hvn") || getS<boolean>("vp.lvn")) {
      const nd = nodes(rows, getS<number>("vp.hvnRatio"), getS<number>("vp.lvnRatio")); // on the drawn rows: 0.1-tick noise would flag everything
      if (getS<boolean>("vp.hvn")) for (const l of nd.hvn) line((l + 0.5) * n * step, getS<string>("vp.hvnColor"), [], 1, undefined, 0.8);
      if (getS<boolean>("vp.lvn")) for (const l of nd.lvn) line((l + 0.5) * n * step, getS<string>("vp.lvnColor"), [2, 3], 1, undefined, 0.9);
    }
    if (getS<boolean>("vp.va")) { line((st.vah + 1) * step, vaC, [5, 3], 1, `${sp.tag} VAH ${num((st.vah + 1) * step)}`, 0.8); line(st.val * step, vaC, [5, 3], 1, `${sp.tag} VAL ${num(st.val * step)}`, 0.8); }
    if (getS<boolean>("vp.poc")) line((st.poc + 0.5) * step, pocC, [], 1.5, `${sp.tag} POC ${num((st.poc + 0.5) * step)}`, 0.95);
    if (sp.bracket) { g.save(); g.strokeStyle = "rgba(148,163,184,0.45)"; g.setLineDash([3, 4]); for (const x of sp.bracket) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, f.plotH); g.stroke(); } g.restore(); }
    hs.push({ x0: Math.min(x0, x0 + d * sp.maxW), x1: Math.max(x0, x0 + d * sp.maxW), n, rows, tag: sp.tag, total: st.total });
  }

  function drawDeveloping(g: CanvasRenderingContext2D, s: Session, X: (t: number) => number | null, step: number, pct: number, spacing: number) {
    const Y = (p: number) => series.priceToCoordinate(p), pts = developing.of(s, pct, `${idOf(live.fp)}|${group}|${live.gen}`);
    const trace = (pick: (p: (typeof pts)[number]) => number, col: string, dash: number[], off: number) => {
      g.save(); g.strokeStyle = col; g.lineWidth = 1; g.setLineDash(dash); g.beginPath(); let started = false, py = 0;
      for (const p of pts) {
        const x = X(p.t), y = Y((pick(p) + off) * step); if (x === null || y === null) continue;
        if (!started) { g.moveTo(x - spacing / 2, y); started = true; } else { g.lineTo(x - spacing / 2, py); g.lineTo(x - spacing / 2, y); }
        py = y;
      }
      if (started) { const lx = X(pts[pts.length - 1].t); if (lx !== null) g.lineTo(lx + spacing / 2, py); }
      g.stroke(); g.restore();
    };
    trace((p) => p.poc, getS<string>("vp.pocColor"), [], 0.5); trace((p) => p.vah, getS<string>("vp.vaColor"), [3, 3], 1); trace((p) => p.val, getS<string>("vp.vaColor"), [3, 3], 0);
  }

  useEffect(() => { // hover: volume of the row under the pointer, when it is over a drawn histogram
    const onMove = (p: MouseEventParams) => {
      if (!p.point) return setTip(null);
      const { x, y } = p.point, h = hits.current.find((q) => x >= q.x0 && x <= q.x1), price = series.coordinateToPrice(y);
      if (!h || price === null) return setTip(null);
      const step = useStore.getState().group * live.tick, kk = Math.floor(price / step / h.n), r = h.rows.get(kk);
      if (!r) return setTip(null);
      const [b, a] = r, tot = a + b;
      setTip({ x, y, lines: [`${h.tag} profile  ${num(kk * h.n * step)} – ${num((kk + 1) * h.n * step)}`, `bid (aggr. sell) ${fmtQty(b, 3, false)}`, `ask (aggr. buy)  ${fmtQty(a, 3, false)}`, `delta ${fmtQty(a - b, 3, false)}  vol ${fmtQty(tot, 3, false)}  (${((tot / h.total) * 100).toFixed(1)}% of profile)`] });
    };
    chart.subscribeCrosshairMove(onMove); return () => chart.unsubscribeCrosshairMove(onMove);
  }, [chart, series]);

  return (
    <>
      <Layer chart={chart} series={series} paint={paint} deps={[rev, vals, group, interval]} z={2} />
      {tip && <div className="absolute z-20 pointer-events-none mono text-[11px] leading-4 bg-panel/95 border border-line rounded px-2 py-1 shadow-lg whitespace-pre" style={{ left: Math.max(4, tip.x - 250), top: tip.y + 12 }}>{tip.lines.join("\n")}</div>}
    </>
  );
}
