import { createChart, IChartApi } from "lightweight-charts";
import { alignScales } from "../lib/alignScales";
import { setHoverLine } from "../lib/hoverLine";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { INDICATOR_BY_ID, canOverlay, unitOf, type IndicatorInstance } from "../lib/indicators";
import { useIndLayout } from "../lib/indicators/layout";
import { resetPaneLayout } from "../lib/paneReset";
import { input } from "../lib/viewport";
import { clampH, fitHeights, groupPanes, paneAccepts } from "../lib/indicators/panes";
import { computeIndicator, lastValues } from "../lib/indicators/run";
import { IndicatorSeries, type ChartLike } from "../lib/indicators/series";
import { useIndStatus } from "../lib/indicators/status";
import { useIndicators } from "../lib/indicators/store";
import { useSetting, useSettings, getS } from "../lib/settings/store";
import { chartColors, lwTheme, useChartColors } from "../lib/theme";
import { useUi } from "../lib/ui";
import { live } from "../store";
import ErrorBoundary from "./ErrorBoundary";
import { Chip, dnd, label } from "./InstanceEditor";
import { Splitter } from "../lib/layout";

const THROTTLE_MS = 200, DEBOUNCE_MS = 150, SLOW_MS = 1500;

/** Value that settles `ms` after the last change (parameter typing must not recalculate on every keystroke). */
function useDebounced<T>(v: T, ms: number): T {
  const [d, setD] = useState(v);
  useEffect(() => { const id = window.setTimeout(() => setD(v), ms); return () => clearTimeout(id); }, [v, ms]);
  return d;
}

/** One indicator instance <-> one IndicatorSeries on `chart`. Order is: validate -> calculate -> validate output -> create series -> write.
 *  Any failure is reported to the status store (shown next to the indicator) and leaves the chart and every other indicator untouched. Failures are
 *  remembered per (look, params, data) so a bad indicator is not retried on every live tick.
 *  ponytail: the whole indicator is recomputed per throttled tick (O(n), throttle auto-scales with measured cost); go incremental/worker only if profiling shows it. */
function useIndicatorSeries(chart: IChartApi | null, inst: IndicatorInstance, rev: number, inPane: boolean) {
  const enabled = useSetting<boolean>("ind.enabled"), scaleMode = useSetting<string>("ind.scaleValues"), lastValue = scaleMode === "all" || (scaleMode === "panes" && inPane), h = useRef<IndicatorSeries | null>(null), bad = useRef(""), [tick, setTick] = useState(0);
  const nonce = useIndStatus((s) => s.nonce[inst.uid] ?? 0);
  const look = JSON.stringify([inst.colors, inst.width, inst.style, inst.visible, enabled, inst.id, lastValue]), pkey = useDebounced(JSON.stringify(inst.params), DEBOUNCE_MS);
  const fail = (msg: string, ctx: unknown) => { console.error(`indicator ${inst.id} (${inst.uid}) failed: ${msg}`, ctx); useIndStatus.getState().setErr(inst.uid, msg); };

  useEffect(() => () => { h.current?.dispose(); h.current = null; bad.current = ""; }, [chart, look, nonce]); // series are rebuilt lazily by the data effect

  useEffect(() => {
    const st = useIndStatus.getState(), def = INDICATOR_BY_ID[inst.id], k = live.klines;
    if (!chart || !enabled || !inst.visible) { st.setErr(inst.uid, null); st.setNote(inst.uid, null); return; }
    if (!def) { fail("Unknown indicator", inst); return; }
    if (!k.length) return;
    const gen = live.gen, key = `${look}|${pkey}|${nonce}|${gen}|${k.length}|${k[0][0]}`;
    if (bad.current === key) return;
    const hd = h.current, now = performance.now();
    if (hd && !hd.needsFull(k, gen, pkey) && now - hd.lastApplied < Math.max(THROTTLE_MS, hd.costMs * 4)) { const id = window.setTimeout(() => setTick((x) => x + 1), THROTTLE_MS); return () => clearTimeout(id); }
    const params = JSON.parse(pkey) as Record<string, number>, res = computeIndicator(def, { params, colors: inst.colors }, k);
    if (!res.ok) { bad.current = key; fail(res.error, { params }); return; }
    if (res.ms > SLOW_MS) { bad.current = key; fail(`Too slow (${Math.round(res.ms)} ms per update) — reduce the length or remove it`, { params }); return; }
    try {
      const s = hd ?? (h.current = new IndicatorSeries(chart as unknown as ChartLike, def, inst, lastValue, inPane ? undefined : () => getS<boolean>("chart.scaleCandlesOnly")));
      s.apply(res.rows, k, gen, pkey); s.lastApplied = now; s.costMs = res.ms;
      st.setErr(inst.uid, null); st.setNote(inst.uid, res.note ?? null); st.setVal(inst.uid, lastValues(res.rows));
    } catch (e) { // roll back: drop this indicator's series, keep everything else
      h.current?.dispose(); h.current = null; bad.current = key; fail(`Could not draw on chart: ${e instanceof Error ? e.message : String(e)}`, e);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rev, tick, look, pkey, chart, nonce]);
}

const Overlay = ({ chart, inst, rev }: { chart: IChartApi; inst: IndicatorInstance; rev: number }) => { useIndicatorSeries(chart, inst, rev, false); return null; };
const PaneSeries = ({ chart, inst, rev }: { chart: IChartApi; inst: IndicatorInstance; rev: number }) => { useIndicatorSeries(chart, inst, rev, true); return null; };

/** Each instance gets its own boundary: a crash is recorded against that indicator (legend shows it with Retry/Edit/Disable/Remove) and nothing else unmounts.
 *  Retry bumps the nonce, which re-keys the boundary and re-runs the instance. */
function Isolated({ inst, children }: { inst: IndicatorInstance; children: ReactNode }) {
  const nonce = useIndStatus((s) => s.nonce[inst.uid] ?? 0);
  return <ErrorBoundary key={`${inst.uid}:${nonce}`} label={`Indicator ${label(inst)}`} fallback={() => null}
    onError={(e) => useIndStatus.getState().setErr(inst.uid, `Crashed: ${e.message}`)}>{children}</ErrorBoundary>;
}

/** Indicators assigned to the price chart (no DOM of their own). */
export function IndicatorOverlays({ chart, rev }: { chart: IChartApi; rev: number }) {
  const list = useIndicators((s) => s.list);
  return <>{groupPanes(list).main.map((i) => <Isolated key={i.uid} inst={i}><Overlay chart={chart} inst={i} rev={rev} /></Isolated>)}</>;
}

/** One lightweight-charts instance for a pane, time-synced with the main chart. Every member is an isolated series on this chart (shared axis). */
function PaneChart({ main, members, rev }: { main: IChartApi; members: IndicatorInstance[]; rev: number }) {
  const el = useRef<HTMLDivElement>(null), [chart, setChart] = useState<IChartApi | null>(null), cc = useChartColors();
  useEffect(() => {
    const th = lwTheme(chartColors());
    const c = createChart(el.current!, {
      autoSize: true, layout: { ...th.layout, fontSize: 11 }, grid: th.grid,
      // follower of the main chart: never shifts on its own
      timeScale: { ...th.timeScale, visible: false, shiftVisibleRangeOnNewBar: false },
      rightPriceScale: th.rightPriceScale, crosshair: { horzLine: { visible: false, labelVisible: false } },
    });
    let lock = false;
    const link = (from: IChartApi, to: IChartApi, upstream: boolean) => { const f = (r: { from: number; to: number } | null) => { if (lock || !r || (upstream && !input.gesture)) return; lock = true; try { to.timeScale().setVisibleLogicalRange(r); } finally { lock = false; } }; from.timeScale().subscribeVisibleLogicalRangeChange(f); return f; };
    const a = link(main, c, false), b = link(c, main, true), r0 = main.timeScale().getVisibleLogicalRange();
    if (r0) c.timeScale().setVisibleLogicalRange(r0);
    const unalign = alignScales(c);
    c.subscribeCrosshairMove((p) => setHoverLine(p.time ? (p.time as number) * 1000 : null));
    setChart(c);
    return () => {
      unalign(); setHoverLine(null);
      // The main chart is torn down before its children when the whole chart view unmounts; unsubscribing from a disposed chart throws, and a throw in cleanup unmounts the app.
      try { main.timeScale().unsubscribeVisibleLogicalRangeChange(a); } catch { /* main chart already disposed: its listeners are gone */ }
      try { c.timeScale().unsubscribeVisibleLogicalRangeChange(b); } catch { /* own chart already disposed */ }
      c.remove(); setChart(null);
    };
  }, [main]);
  useEffect(() => { chart?.applyOptions(lwTheme(cc)); }, [chart, cc.bg, cc.grid, cc.border, cc.axis]); // light / dark switch or a changed chart colour
  return <><div ref={el} className="h-full" />{chart && members.map((i) => <Isolated key={i.uid} inst={i}><PaneSeries chart={chart} inst={i} rev={rev} /></Isolated>)}</>;
}

const HEADER_H = 22;
/** TradingView-style pane: title bar (collapse, labels, hide, reorder) + chart + drag handle underneath. A collapsed pane unmounts its chart, so it costs nothing until expanded.
 *  The title bar is also a drop target: drag an indicator label onto it to move that indicator here (only compatible scales are accepted). */
function PaneView({ main, id, n, members, rev, first, last, fit, onResize }: { main: IChartApi; id: string; n: number; members: IndicatorInstance[]; rev: number; first: boolean; last: boolean; fit?: number; onResize: (id: string, h: number) => void }) {
  const lay = useIndLayout(), [def, min, max, labels, values] = [useSetting<number>("ind.paneHeight"), useSetting<number>("ind.paneMin"), useSetting<number>("ind.paneMax"), useSetting<boolean>("ind.labels"), useSetting<boolean>("ind.values")];
  const h = fit ?? clampH(lay.h[id], min, max, def), collapsed = !!lay.collapsed[id], I = useIndicators.getState(), custom = lay.custom.includes(id), empty = !members.length, [over, setOver] = useState(false);
  const btn = "px-1 hover:text-strong disabled:opacity-30 disabled:hover:text-slate-400";
  const droppable = () => { const list = useIndicators.getState().list, d = list.find((i) => i.uid === dnd.uid); return !!d && d.pane !== id && paneAccepts(list, id, unitOf(d.id)); };
  return (
    <div className="shrink-0 border-t border-line" data-pane={id}>
      <div className={`flex items-center gap-1.5 px-1 text-[11px] text-slate-400 bg-panel/60 overflow-x-auto ${over ? "ring-1 ring-inset ring-accent bg-accent/10" : ""}`} style={{ height: HEADER_H }}
        onDragOver={(e) => { if (droppable()) { e.preventDefault(); setOver(true); } }} onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); if (dnd.uid && droppable()) useIndicators.getState().setPane(dnd.uid, id); dnd.end(); }}>
        <button className={btn} aria-expanded={!collapsed} title={collapsed ? "Expand pane" : "Collapse pane"} onClick={() => useIndLayout.getState().toggle(id)}>{collapsed ? "▸" : "▾"}</button>
        <span className="text-slate-500 shrink-0">{custom ? "Custom pane" : "Pane"} {n}</span>
        {empty && <span className="text-slate-500 italic shrink-0">empty — drag an indicator label here, or right-click one → Move to</span>}
        {labels && members.map((m) => <Chip key={m.uid} inst={m} showValue={values} />)}
        <span className="ml-auto flex shrink-0">
          <button className={btn} title="Hide pane (re-show it in the Indicators panel)" aria-label="Hide pane" onClick={() => useIndLayout.getState().toggleHidden(id)}>👁</button>
          {custom && <button className={btn} title="Delete pane (its indicators move back to their default placement)" aria-label="Delete pane" onClick={() => useIndicators.getState().deletePane(id)}>🗑</button>}
          {!empty && <><button className={btn} disabled={first} title="Move pane up" aria-label="Move pane up" onClick={() => I.movePane(id, -1)}>▲</button>
          <button className={btn} disabled={last} title="Move pane down" aria-label="Move pane down" onClick={() => I.movePane(id, 1)}>▼</button></>}
        </span>
      </div>
      {!collapsed && !empty && <>
        <div style={{ height: h }}><PaneChart main={main} members={members} rev={rev} /></div>
        <Splitter axis="y" value={h} onChange={(v) => onResize(id, clampH(v, min, max, def))} min={min} max={max} dir={1} reset={def} />
      </>}
    </div>
  );
}

/** Pane stack under the chart. Panes with every member hidden, or hidden by the user, are not drawn (the Indicators panel still lists them). */
export function IndicatorPanes({ main, rev, avail }: { main: IChartApi; rev: number; avail: number }) {
  const list = useIndicators((s) => s.list), enabled = useSetting<boolean>("ind.enabled"), custom = useIndLayout((s) => s.custom), hidden = useIndLayout((s) => s.hidden), lay = useIndLayout();
  const [def, min, max] = [useSetting<number>("ind.paneHeight"), useSetting<number>("ind.paneMin"), useSetting<number>("ind.paneMax")];
  if (!enabled) return null;
  const panes = groupPanes(list, custom).panes.map((p, k) => ({ ...p, n: k + 1 })).filter((p) => !hidden[p.id] && (!p.members.length || p.members.some((m) => m.visible)));
  // Fit the open panes into the space the chart layout grants the stack (title bars + handles are fixed cost) so none is clipped; user sizes win when they fit.
  const open = panes.filter((p) => p.members.length && !lay.collapsed[p.id]), fixed = panes.length * HEADER_H + open.length * 6;
  const fitted = avail > 0 ? fitHeights(open.map((p) => clampH(lay.h[p.id], min, max, def)), Math.min(min, max), avail - fixed) : null;
  // Pin every open pane to the height it is actually showing before applying a drag; otherwise a squeezed pane's stored height (bigger than shown) makes "grow" shrink it.
  const resize = (id: string, v: number) => { const st = useIndLayout.getState(); if (fitted) open.forEach((p, k) => st.setH(p.id, fitted[k])); st.setH(id, v); };
  const fitOf = (id: string) => { const k = open.findIndex((p) => p.id === id); return fitted && k >= 0 ? fitted[k] : undefined; };
  return <>{panes.map((p, k) => <ErrorBoundary key={p.id} label={`Pane ${p.n}`} fallback={() => <div className="h-6 text-xs text-down px-2 border-t border-line">Pane {p.n} failed to render — reload or remove its indicators in the Indicators panel</div>}>
    <PaneView main={main} id={p.id} n={p.n} members={p.members} rev={rev} first={k === 0} last={k === panes.length - 1} fit={fitOf(p.id)} onResize={resize} /></ErrorBoundary>)}</>;
}

/** Grouped legend for indicators on the price chart: one collapsible block (no overlapping chips), global show/hide, reset layout. */
export function IndicatorLegend() {
  const list = useIndicators((s) => s.list), enabled = useSetting<boolean>("ind.enabled"), labels = useSetting<boolean>("ind.labels"), values = useSetting<boolean>("ind.values"), open = useSetting<boolean>("ind.legendOpen");
  const set = useSettings.getState().set;
  if (!list.length) return null;
  const { main } = groupPanes(list), hidden = list.filter((i) => !i.visible).length, tb = "px-1 hover:text-strong";
  return (
    <div data-nodraw className="absolute left-12 bottom-8 z-30 flex flex-col gap-1 text-[11px] max-w-[75%]"
      onDragOver={(e) => { const d = list.find((i) => i.uid === dnd.uid); if (d && d.pane !== "main" && canOverlay(d.id)) e.preventDefault(); }}
      onDrop={(e) => { const d = list.find((i) => i.uid === dnd.uid); if (d && d.pane !== "main" && canOverlay(d.id)) { e.preventDefault(); useIndicators.getState().setPane(d.uid, "main"); } dnd.end(); }}>
      <div className="flex items-center gap-1 self-start rounded border border-line bg-bg/85 px-1 text-slate-400">
        <button className={tb} aria-expanded={open} title="Collapse / expand the legend" onClick={() => set("ind.legendOpen", !open)}>{open ? "▾" : "▸"} Indicators {list.length}{hidden ? ` · ${hidden} hidden` : ""}</button>
        <button className={tb} title={enabled ? "Hide all indicators (list is kept)" : "Show all indicators"} aria-pressed={!enabled} onClick={() => set("ind.enabled", !enabled)}>{enabled ? "👁" : "🚫"}</button>
        <button className={tb} title={labels ? "Hide labels" : "Show labels"} aria-pressed={!labels} onClick={() => set("ind.labels", !labels)}>🏷</button>
        <button className={tb} title="Manage indicators" onClick={() => useUi.getState().open("ind")}>☰</button>
        <button className={tb} title="Reset pane layout (nothing is removed or hidden)" onClick={resetPaneLayout}>⟲</button>
      </div>
      {open && enabled && labels && <div className="flex flex-wrap items-start gap-1 max-h-[46px] overflow-y-auto">{main.map((i) => <Chip key={i.uid} inst={i} showValue={values} />)}</div>}
      {!enabled && <span className="self-start px-1.5 rounded border border-amber-500 text-amber-400 bg-bg/85">Indicators hidden — click 🚫 to show</span>}
    </div>
  );
}
