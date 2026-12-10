import { IChartApi, ISeriesApi, Logical, MouseEventParams } from "lightweight-charts";
import { useEffect, useRef, useState } from "react";
import { coverageOf, detailFor, fmtQty, FP_MODES, FpCandle, FpMode, Imbalance, imbalanceFor, IMBALANCE_MODES, levelOf, levelReadout, pocLevel, totals } from "../lib/footprint";
import { getS, useSettings } from "../lib/settings/store";
import { live, useStore } from "../store";
import { pal } from "../lib/theme";

interface Props { chart: IChartApi; series: ISeriesApi<"Candlestick">; rev: number }
interface Derived { trades: number; key: string; poc: number | null; max: number; im: Imbalance | null; tot: ReturnType<typeof totals> }
interface Hover { t: number; lvl: number; x: number; y: number }

const FONT = (px: number) => `${px}px ui-monospace, Menlo, monospace`;
const rgb = (hex: string) => `${parseInt(hex.slice(1, 3), 16)},${parseInt(hex.slice(3, 5), 16)},${parseInt(hex.slice(5, 7), 16)}`;
const STRIP_W = 5, POC = "#fcd535";
/** Per-candle derived values (POC, busiest level, imbalances). FpCandle is mutated in place, so `trades` is its version. */
const cache = new WeakMap<FpCandle, Derived>();
function derive(c: FpCandle, mode: FpMode, ratio: number, minVol: number, stack: number): Derived {
  const key = `${mode}|${ratio}|${minVol}|${stack}`, d = cache.get(c);
  if (d && d.trades === c.trades && d.key === key) return d;
  let max = 0;
  for (const [b, a] of c.levels.values()) max = Math.max(max, b + a);
  const n: Derived = { trades: c.trades, key, poc: pocLevel(c), max, im: imbalanceFor(c, mode, ratio, minVol, stack), tot: totals(c) };
  cache.set(c, n);
  return n;
}

/** Footprint clusters drawn on the SAME chart as the candles: shares the time scale, price scale and crosshair, so zoom/scroll/resize can never
 *  misalign it. Cells come only from executed trades (live.fp); candles without trade coverage are marked, never synthesised from OHLCV. */
export default function FootprintLayer({ chart, series, rev }: Props) {
  const cv = useRef<HTMLCanvasElement>(null), hover = useRef<Hover | null>(null);
  const group = useStore((s) => s.group), vals = useSettings((s) => s.values);
  const [tip, setTip] = useState<{ x: number; y: number; lines: string[] } | null>(null);
  const draw = useRef<() => void>(() => {});

  draw.current = () => {
    const c = cv.current; if (!c) return;
    const w = c.clientWidth, h = c.clientHeight, dpr = devicePixelRatio || 1;
    if (c.width !== w * dpr || c.height !== h * dpr) { c.width = w * dpr; c.height = h * dpr; }
    const g = c.getContext("2d")!; g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
    const k = live.klines, ts = chart.timeScale(), vr = ts.getVisibleLogicalRange();
    if (!k.length || !vr) return;
    const mode = getS<FpMode>("fp.mode"), ratio = getS<number>("fp.ratio"), minVol = getS<number>("fp.minVol"), stack = getS<number>("fp.stack");
    const fs = getS<number>("fp.fontSize"), dec = getS<string | number>("fp.decimals"), decimals = dec === "auto" ? "auto" : Number(dec), compact = getS<boolean>("fp.compact");
    const buyC = rgb(getS<string>("fp.buyColor")), sellC = rgb(getS<string>("fp.sellColor")), opacity = getS<number>("fp.opacity");
    const widthPct = getS<number>("fp.cellWidth") / 100, showPoc = getS<boolean>("fp.poc"), footer = getS<boolean>("fp.footer"), strip = getS<boolean>("fp.strip");
    const perCandle = getS<string>("fp.normalize") === "candle";
    const f = (q: number) => fmtQty(q, decimals, compact);
    const plotW = w - (chart.priceScale("right").width() || 0), plotH = h - (ts.height() || 0);
    const i0 = Math.max(0, Math.floor(vr.from) - 1), i1 = Math.min(k.length - 1, Math.ceil(vr.to) + 1);
    const xa = ts.logicalToCoordinate(i0 as Logical), xb = ts.logicalToCoordinate((i0 + 1) as Logical);
    if (xa === null || xb === null) return;
    const spacing = xb - xa, colW = spacing * widthPct, step = group * live.tick;
    const yOf = (p: number) => series.priceToCoordinate(p);
    const refLvl = Math.floor(k[k.length - 1][4] / step), yTop0 = yOf((refLvl + 1) * step), yBot0 = yOf(refLvl * step);
    const rowH = yTop0 !== null && yBot0 !== null ? Math.abs(yBot0 - yTop0) : 0;
    const footH = footer ? 3 * (fs + 3) + 4 : 0, bottom = plotH - footH;
    const twoNum = mode === "bidask" || IMBALANCE_MODES.includes(mode);
    const detail = detailFor(colW - (strip ? STRIP_W + 2 : 0), rowH, fs, twoNum);

    let visMax = 0;
    if (!perCandle) for (let i = i0; i <= i1; i++) { const fp = live.fp.get(k[i][0]); if (fp) visMax = Math.max(visMax, derive(fp, mode, ratio, minVol, stack).max); }
    g.save(); g.beginPath(); g.rect(0, 0, plotW, plotH); g.clip();
    g.font = FONT(fs); g.textBaseline = "middle";
    const hv = hover.current;
    if (colW < 10) { g.fillStyle = "rgba(252,213,53,0.85)"; g.textAlign = "right"; g.fillText("Footprint cells hidden at this zoom — scroll to zoom in", plotW - 8, plotH - footH - 8); g.textAlign = "left"; }
    else if (detail !== "text" && rowH > 0) { // wide enough for clusters but rows are too thin to print numbers: tell the user which Group to pick
      const need = group * (fs + 2) / rowH, sug = [1, 2, 5, 10, 20, 50, 100].find((o) => o >= need) ?? 100;
      g.fillStyle = "rgba(252,213,53,0.85)"; g.textAlign = "right"; g.fillText(`Rows ${rowH.toFixed(1)}px — too thin for numbers: set Group to ${sug}× or zoom the price axis`, plotW - 8, plotH - footH - 8); g.textAlign = "left";
    }

    for (let i = i0; i <= i1; i++) {
      const kl = k[i], cx = ts.logicalToCoordinate(i as Logical); if (cx === null) continue;
      const x0 = cx - colW / 2, fp = live.fp.get(kl[0]), cov = coverageOf(kl[0], !!fp, live.coverageStart);
      const yH = yOf(kl[2]), yL = yOf(kl[3]);
        if (colW < 10) { // too narrow for clusters: plain candle so zoomed-out view stays readable (coverage is shown in the bar)
        const yO = yOf(kl[1]), yC = yOf(kl[4]);
        if (yH !== null && yL !== null && yO !== null && yC !== null) {
          g.fillStyle = kl[4] >= kl[1] ? `rgb(${buyC})` : `rgb(${sellC})`; const bw = Math.max(1, colW * 0.8);
          g.fillRect(cx - 0.5, yH, 1, yL - yH); g.fillRect(cx - bw / 2, Math.min(yO, yC), bw, Math.max(1, Math.abs(yC - yO)));
        }
        continue;
      }
      if (strip && colW >= 10) { // exchange candle: wick + body, so the cluster stays tied to the real OHLC
        const yO = yOf(kl[1]), yC = yOf(kl[4]), col = kl[4] >= kl[1] ? `rgb(${buyC})` : `rgb(${sellC})`;
        if (yH !== null && yL !== null && yO !== null && yC !== null) {
          g.fillStyle = col; g.fillRect(x0 + STRIP_W / 2 - 0.5, yH, 1, yL - yH); g.fillRect(x0, Math.min(yO, yC), STRIP_W, Math.max(1, Math.abs(yC - yO)));
        }
      }
      if (!fp) { // no executed trades for this candle: show the gap, never fill it
        if (yH !== null && yL !== null) {
          g.save(); g.setLineDash([3, 3]); g.strokeStyle = "rgba(148,163,184,0.35)"; g.strokeRect(x0 + (strip ? STRIP_W + 2 : 0), yH, colW - (strip ? STRIP_W + 2 : 0), Math.max(2, yL - yH)); g.restore();
          if (colW >= 80 && yL - yH >= fs + 4) { g.fillStyle = "rgba(148,163,184,0.7)"; g.textAlign = "center"; g.fillText("no trade data", cx + (strip ? STRIP_W / 2 : 0), (yH + yL) / 2); }
        }
        continue;
      }
      const d = derive(fp, mode, ratio, minVol, stack), max = perCandle ? d.max : visMax || 1;
      const cx0 = x0 + (strip ? STRIP_W + 2 : 0), cw = x0 + colW - cx0, mid = cx0 + cw / 2;
      if (detail !== "none") for (const [lvl, [b, a]] of fp.levels) {
        const yT = yOf((lvl + 1) * step), yB = yOf(lvl * step); if (yT === null || yB === null || yB < 0 || yT > bottom) continue;
        const ch = yB - yT, gap = ch >= 5 ? 1 : 0, y = yT + gap / 2, hh = Math.max(1, ch - gap), tot = b + a, dl = a - b;
        const inten = Math.min(1, tot / max), side = dl === 0 ? "148,163,184" : dl > 0 ? buyC : sellC;
        if (mode === "profile") {
          const bw = cw * Math.min(1, tot / max), sw = bw * (tot ? b / tot : 0);
          g.fillStyle = `rgba(${sellC},${opacity})`; g.fillRect(cx0, y, sw, hh); g.fillStyle = `rgba(${buyC},${opacity})`; g.fillRect(cx0 + sw, y, bw - sw, hh);
        } else {
          const strong = mode === "delta" || mode === "deltavol" ? Math.min(1, Math.abs(dl) / (max * 0.6 || 1)) : inten;
          g.fillStyle = `rgba(${side},${opacity * (0.12 + 0.88 * strong)})`; g.fillRect(cx0, y, cw, hh);
        }
        const im = d.im, onlyStack = mode === "stacked";
        const buyHit = !!im && (onlyStack ? im.stackedBuy.has(lvl) : im.buy.has(lvl)), sellHit = !!im && (onlyStack ? im.stackedSell.has(lvl) : im.sell.has(lvl));
        if (buyHit) { g.fillStyle = `rgba(${buyC},0.55)`; g.fillRect(mid, y, cw / 2, hh); }
        if (sellHit) { g.fillStyle = `rgba(${sellC},0.55)`; g.fillRect(cx0, y, cw / 2, hh); }
        if (showPoc && lvl === d.poc) { g.strokeStyle = POC; g.lineWidth = 1; g.strokeRect(cx0 + 0.5, y + 0.5, cw - 1, Math.max(1, hh - 1)); }
        if (hv && hv.t === kl[0] && hv.lvl === lvl) { g.strokeStyle = pal().text; g.lineWidth = 1; g.strokeRect(cx0 + 0.5, y + 0.5, cw - 1, Math.max(1, hh - 1)); }
        if (detail !== "text") continue;
        const ty = y + hh / 2;
        if (mode === "volume") { g.fillStyle = pal().text; g.textAlign = "center"; g.fillText(f(tot), mid, ty); }
        else if (mode === "delta") { g.fillStyle = pal().text; g.textAlign = "center"; g.fillText(`${dl > 0 ? "+" : ""}${f(dl)}`, mid, ty); }
        else if (mode === "deltavol") { g.fillStyle = pal().text; g.textAlign = "center"; g.fillText(`${f(dl)} / ${f(tot)}`, mid, ty); }
        else if (mode === "profile") { g.fillStyle = pal().text; g.textAlign = "right"; g.fillText(f(tot), cx0 + cw - 3, ty); }
        else {
          g.textAlign = "right"; g.fillStyle = sellHit ? pal().textStrong : pal().textDim; g.font = (sellHit ? "bold " : "") + FONT(fs); g.fillText(f(b), mid - 3, ty);
          g.textAlign = "left"; g.fillStyle = buyHit ? pal().textStrong : pal().textDim; g.font = (buyHit ? "bold " : "") + FONT(fs); g.fillText(f(a), mid + 3, ty);
          g.font = FONT(fs);
        }
      }
      if (cov === "partial" && yH !== null) { // candle opened before our trade history: its numbers are incomplete
        g.save(); g.setLineDash([4, 3]); g.strokeStyle = POC; g.beginPath(); g.moveTo(x0, yH - 3); g.lineTo(x0 + colW, yH - 3); g.stroke(); g.restore();
      }
    }
    g.restore();
    if (hv) { const lines = tipLines(hv.t, hv.lvl, group); setTip((o) => (o && o.lines.join("\n") !== lines.join("\n") ? { ...o, lines } : o)); } // live trades update a hovered forming candle

    if (footer) { // per-candle totals from the same trades as the cells (delta = ask - bid)
      g.fillStyle = pal().labelStrong; g.fillRect(0, bottom, plotW, footH); g.fillStyle = pal().border; g.fillRect(0, bottom, plotW, 1);
      g.font = FONT(fs); g.textAlign = "center";
      for (let i = i0; i <= i1; i++) {
        const cx = ts.logicalToCoordinate(i as Logical), fp = live.fp.get(k[i][0]); if (cx === null || !fp || colW < 40 || cx > plotW) continue;
        const t = derive(fp, mode, ratio, minVol, stack).tot, lh = fs + 3, partial = coverageOf(k[i][0], true, live.coverageStart) === "partial";
        g.fillStyle = t.delta >= 0 ? `rgb(${buyC})` : `rgb(${sellC})`; g.fillText(`Δ ${fmtQty(t.delta, decimals, compact)}`, cx, bottom + lh * 0.7 + 2);
        g.fillStyle = pal().textDim; g.fillText(`V ${fmtQty(t.volume, decimals, compact)}`, cx, bottom + lh * 1.7 + 2);
        g.fillStyle = pal().axis; g.fillText(`${t.deltaPct.toFixed(1)}%${partial ? " ◐" : ""}`, cx, bottom + lh * 2.7 + 2);
      }
    }
  };

  useEffect(() => {
    let q = 0; const go = () => { cancelAnimationFrame(q); q = requestAnimationFrame(() => draw.current()); };
    const ts = chart.timeScale(); ts.subscribeVisibleLogicalRangeChange(go);
    const onMove = (p: MouseEventParams) => {
      const group = useStore.getState().group, prev = hover.current;
      if (!p.point || p.time === undefined) { if (prev) { hover.current = null; setTip(null); go(); } return; }
      const t = (p.time as number) * 1000, price = series.coordinateToPrice(p.point.y);
      if (price === null) return;
      const lvl = levelOf(price, live.tick, group);
      if (prev && prev.t === t && prev.lvl === lvl) { hover.current = { t, lvl, x: p.point.x, y: p.point.y }; setTip((o) => o && { ...o, x: p.point!.x, y: p.point!.y }); return; }
      hover.current = { t, lvl, x: p.point.x, y: p.point.y };
      setTip({ x: p.point.x, y: p.point.y, lines: tipLines(t, lvl, group) }); go();
    };
    chart.subscribeCrosshairMove(onMove);
    const wrap = cv.current!.parentElement!, ro = new ResizeObserver(go); ro.observe(wrap);
    go();
    return () => { ts.unsubscribeVisibleLogicalRangeChange(go); chart.unsubscribeCrosshairMove(onMove); ro.disconnect(); cancelAnimationFrame(q); };
  }, [chart, series]);
  useEffect(() => { // footer + OHLC need room: reserve it under the lowest price so cells are never hidden behind the footer
    const apply = () => {
      const hgt = cv.current?.clientHeight ?? 0, fs = getS<number>("fp.fontSize");
      const px = getS<boolean>("fp.footer") ? 3 * (fs + 3) + 14 : 8;
      if (hgt > 0) chart.priceScale("right").applyOptions({ scaleMargins: { top: 0.06, bottom: Math.min(0.4, px / hgt) } });
    };
    apply(); const ro = new ResizeObserver(apply); ro.observe(cv.current!.parentElement!);
    return () => { ro.disconnect(); chart.priceScale("right").applyOptions({ scaleMargins: { top: 0.2, bottom: 0.1 } }); };
  }, [chart, vals]);
  useEffect(() => { requestAnimationFrame(() => draw.current()); }, [rev, vals, group]);

  return (
    <>
      <canvas ref={cv} className="absolute inset-0 z-[3] w-full h-full pointer-events-none" />
      {tip && <div className="absolute z-20 pointer-events-none mono text-[11px] leading-4 bg-panel/95 border border-line rounded px-2 py-1 shadow-lg whitespace-pre"
        style={{ left: Math.min(tip.x + 14, (cv.current?.clientWidth ?? 600) - 220), top: Math.max(4, Math.min(tip.y + 10, (cv.current?.clientHeight ?? 400) - 150)) }}>{tip.lines.join("\n")}</div>}
    </>
  );
}

/** Hover text for one candle/level. Absent data is stated, not estimated; "nothing traded" is told apart from "no data" and "incomplete data". */
function tipLines(t: number, lvl: number, group: number): string[] {
  const step = group * live.tick, p = live.precision, fp = live.fp.get(t), cov = coverageOf(t, !!fp, live.coverageStart);
  const head = `${new Date(t).toISOString().slice(0, 16).replace("T", " ")}Z  ${(lvl * step).toFixed(p)} – ${((lvl + 1) * step).toFixed(p)}`;
  const r = levelReadout(fp, lvl, live.tick, group, cov);
  if (r.kind === "unavailable" || !fp) return [head, "No executed-trade data for this candle", "(outside trade coverage; not estimated)"];
  const tt = totals(fp), range = r.low !== null && r.high !== null ? `${r.low.toFixed(p)} – ${r.high.toFixed(p)}` : "";
  const level = r.kind === "traded"
    ? [`bid (aggr. sell) ${fmtQty(r.bid, 3, false)}`, `ask (aggr. buy)  ${fmtQty(r.ask, 3, false)}`, `delta ${fmtQty(r.ask - r.bid, 3, false)}   vol ${fmtQty(r.ask + r.bid, 3, false)}`]
    : r.kind === "outside-range" ? ["no executions: price outside this candle's traded range", `candle traded ${range}`]
    : r.kind === "partial-zero" ? ["0 seen here, but trade history is incomplete for this candle", "(this level may have traded before coverage began)"]
    : ["no executions at this level (0 bid / 0 ask)", `candle traded ${range}`];
  return [head, ...level, `candle Δ ${fmtQty(tt.delta, 3, false)}  V ${fmtQty(tt.volume, 3, false)}  ${fp.trades} aggTrades`,
    ...(cov === "partial" ? ["◐ partial: candle opened before trade history began"] : [])];
}

/** Mode + imbalance controls (everything else lives in Settings → Footprint). */
export function FootprintBar() {
  const S = useSettings(), mode = getS<FpMode>("fp.mode"), cov = live.coverageStart, gaps = useStore((s) => s.footprintGaps), ready = useStore((s) => s.snapshotReady);
  const num = "w-14 bg-bg border border-line rounded px-1 text-slate-200";
  return (
    <div className="flex items-center gap-2 px-3 h-7 shrink-0 text-xs text-slate-400 border-b border-line bg-panel whitespace-nowrap overflow-x-auto" data-nodraw>
      <span>Footprint</span>
      <select aria-label="Footprint mode" value={mode} onChange={(e) => S.set("fp.mode", e.target.value)} className="bg-bg border border-line rounded px-1 text-slate-200">
        {FP_MODES.map(([m, l]) => <option key={m} value={m}>{l}</option>)}
      </select>
      {IMBALANCE_MODES.includes(mode) && <>
        <label>ratio <input type="number" min={1.1} step={0.5} className={num} value={getS<number>("fp.ratio")} onChange={(e) => e.target.value !== "" && S.set("fp.ratio", e.target.value)} /></label>
        <label>min vol <input type="number" min={0} className={num} value={getS<number>("fp.minVol")} onChange={(e) => e.target.value !== "" && S.set("fp.minVol", e.target.value)} /></label>
        <label>stack <input type="number" min={2} max={12} className="w-12 bg-bg border border-line rounded px-1 text-slate-200" value={getS<number>("fp.stack")} onChange={(e) => e.target.value !== "" && S.set("fp.stack", e.target.value)} /></label>
      </>}
      <button className="px-1.5 rounded border border-line hover:text-strong" onClick={() => S.set("fp.footer", !getS<boolean>("fp.footer"))} aria-pressed={getS<boolean>("fp.footer")}>Δ footer</button>
      <span className="ml-auto mono" title="Cells use executed aggTrades only. Candles before this time have no footprint (shown dashed, never estimated). ◐ = partially covered candle.">
        {!ready ? "loading trades…" : cov ? `trade coverage from ${new Date(cov).toISOString().slice(0, 16).replace("T", " ")}Z` : "no trade coverage"}{gaps ? ` · ${gaps} gap${gaps > 1 ? "s" : ""}` : ""}
      </span>
    </div>
  );
}
