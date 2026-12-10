import { useEffect, useState } from "react";
import { deleteBackup, listBackups, makeBackup, restoreBackup } from "../lib/backup";
import { INDICATORS, INDICATOR_BY_ID, canOverlay, unitOf } from "../lib/indicators";
import { useIndLayout } from "../lib/indicators/layout";
import { clampH, groupPanes, paneAccepts } from "../lib/indicators/panes";
import { useIndStatus } from "../lib/indicators/status";
import { useIndicators } from "../lib/indicators/store";
import { Splitter } from "../lib/layout";
import { resetPaneLayout } from "../lib/paneReset";
import { useSetting, useSettings } from "../lib/settings/store";
import { DRAWER_W, useUi, type DrawerTab } from "../lib/ui";
import { InstanceEditor, detail, dnd, field, label, openMenu, paneName } from "./InstanceEditor";

const CATEGORIES = ["Trend", "Momentum", "Volatility", "Volume", "Order Flow"] as const;
const icon = "px-1 text-slate-400 hover:text-strong";
const RAIL_W = 184;
const TABS: [DrawerTab, string][] = [["active", "Active"], ["library", "Library"], ["templates", "Templates"], ["backups", "Backups"]];

/** Slim quick-access list of the active indicators (collapsed drawer): visibility toggle per row, click to edit, right-click for actions. */
function Rail() {
  const list = useIndicators((s) => s.list), err = useIndStatus((s) => s.err), set = useUi.getState().setDrawer;
  return (<>
    <div className="flex items-center gap-1 px-1.5 h-9 border-b border-line shrink-0">
      <button className={icon} title="Expand the indicator drawer" aria-label="Expand drawer" onClick={() => set({ collapsed: false })}>«</button>
      <b className="text-slate-100 text-xs">Active {list.length}</b>
      <button className={`${icon} ml-auto`} aria-label="Close" title="Close" onClick={() => useUi.getState().close("ind")}>✕</button>
    </div>
    <div className="flex-1 min-h-0 overflow-y-auto p-1 space-y-0.5" aria-label="Active indicators">
      {!list.length && <div className="text-[11px] text-slate-500 p-1">None yet.</div>}
      {list.filter((i) => INDICATOR_BY_ID[i.id]).map((i) => (
        <div key={i.uid} className={`flex items-center gap-1 rounded px-1 h-6 hover:bg-line text-xs ${err[i.uid] ? "ring-1 ring-down" : ""}`} onContextMenu={(e) => openMenu(e, i.uid)} title={detail(i, paneName(list, i.pane))}>
          <span className="inline-block w-2 h-2 rounded-full shrink-0" style={{ background: Object.values(i.colors)[0] }} />
          <button className={`flex-1 min-w-0 truncate text-left ${i.visible ? "text-slate-200" : "text-slate-600 line-through"}`} onClick={() => useUi.getState().edit(i.uid)}>{label(i)}</button>
          <button className={icon} aria-label={i.visible ? "Hide indicator" : "Show indicator"} title={i.visible ? "Hide" : "Show"} onClick={() => useIndicators.getState().patch(i.uid, { visible: !i.visible })}>👁</button>
        </div>))}
    </div>
  </>);
}

/** Pane list: per-pane visibility, height, collapse, order, delete (custom panes) and creation. Drop an indicator row on a pane row to move it there. */
function PaneManager() {
  const I = useIndicators(), lay = useIndLayout(), [def, min, max] = [useSetting<number>("ind.paneHeight"), useSetting<number>("ind.paneMin"), useSetting<number>("ind.paneMax")];
  const { panes } = groupPanes(I.list, lay.custom);
  const droppable = (id: string) => { const d = I.list.find((i) => i.uid === dnd.uid); return !!d && d.pane !== id && paneAccepts(I.list, id, unitOf(d.id)); };
  return (
    <div className="mt-2 pt-2 border-t border-line text-xs">
      <div className="flex items-center mb-1"><b className="text-slate-300">Panes</b>
        <button className="ml-auto px-1.5 rounded border border-line text-slate-300 hover:text-strong" title="Create an empty pane, then drag indicators onto it or use Placed in / right-click → Move to" onClick={() => I.addPane()}>+ New pane</button></div>
      {!panes.length && <div className="text-slate-500">No panes — oscillators and volume indicators open one each. Price indicators draw on the main chart.</div>}
      {panes.map((p, k) => { const custom = lay.custom.includes(p.id), hidden = !!lay.hidden[p.id]; return (
        <div key={p.id} data-pane-row={p.id} onDragOver={(e) => droppable(p.id) && e.preventDefault()} onDrop={(e) => { e.preventDefault(); if (dnd.uid && droppable(p.id)) I.setPane(dnd.uid, p.id); dnd.end(); }}
          className={`flex items-center gap-1 border border-line rounded px-1.5 h-7 mb-1 ${hidden ? "opacity-60" : ""}`}>
          <span className="shrink-0 text-slate-400">{custom ? "Custom" : "Pane"} {k + 1}</span>
          <span className="flex-1 min-w-0 truncate text-slate-500">{p.members.map((m) => INDICATOR_BY_ID[m.id].name).join(", ") || "empty"}</span>
          <input type="number" aria-label={`Pane ${k + 1} height`} title="Height (px)" className={`${field} w-14 h-5`} min={min} max={max} step={10} disabled={!p.members.length} value={clampH(lay.h[p.id], min, max, def)} onChange={(e) => { const v = e.target.valueAsNumber; if (Number.isFinite(v)) lay.setH(p.id, clampH(v, min, max, def)); }} />
          <button className={icon} title={lay.collapsed[p.id] ? "Expand" : "Collapse"} aria-label="Toggle pane collapse" onClick={() => lay.toggle(p.id)}>{lay.collapsed[p.id] ? "▸" : "▾"}</button>
          <button className={icon} title={hidden ? "Show pane" : "Hide pane"} aria-label={hidden ? "Show pane" : "Hide pane"} aria-pressed={hidden} onClick={() => lay.toggleHidden(p.id)}>{hidden ? "🚫" : "👁"}</button>
          {!!p.members.length && <><button className={icon} disabled={k === 0} title="Move up" aria-label="Move pane up" onClick={() => I.movePane(p.id, -1)}>▲</button>
            <button className={icon} disabled={k === panes.length - 1} title="Move down" aria-label="Move pane down" onClick={() => I.movePane(p.id, 1)}>▼</button></>}
          {custom && <button className="px-1 text-down" title="Delete pane (its indicators return to their default placement)" aria-label="Delete pane" onClick={() => I.deletePane(p.id)}>🗑</button>}
        </div>); })}
    </div>
  );
}

function Backups() {
  const [list, setList] = useState(listBackups), [msg, setMsg] = useState("");
  const count = (data: Record<string, string>) => { try { return (JSON.parse(data["of.indicators.v1"] ?? "[]") as unknown[]).length; } catch { return 0; } };
  return (
    <div className="space-y-2 text-xs">
      <div className="text-slate-500">Automatic backups of ALL saved data (indicators, layouts, presets, drawings, settings) are taken at start-up and before any destructive action (remove all, preset / template apply, layout reset, deleting presets or drawing sets). The newest 20 are kept. Restoring first backs up the current state, then reloads the page.</div>
      <div className="flex items-center gap-2"><button className="px-2 h-6 rounded border border-line text-slate-300 hover:text-strong" onClick={() => { setMsg(makeBackup("manual backup") ? "Backup saved." : "Nothing changed since the last backup."); setList(listBackups()); }}>Back up now</button><span className="text-slate-400">{msg}</span></div>
      {!list.length && <div className="text-slate-500">No backups yet.</div>}
      {list.map((b) => (
        <div key={b.id} className="flex items-center gap-1 border border-line rounded px-2 py-1">
          <div className="flex-1 min-w-0"><div className="truncate text-slate-200">{b.reason}</div><div className="text-slate-500">{new Date(b.at).toLocaleString()} · {count(b.data)} indicators · {Object.keys(b.data).length} keys</div></div>
          <button className="px-1.5 rounded border border-line text-slate-300 hover:text-strong" onClick={() => { if (window.confirm(`Restore the backup from ${new Date(b.at).toLocaleString()} (${count(b.data)} indicators)?\nYour current data is backed up first, then the page reloads.`) && restoreBackup(b.id)) window.location.reload(); }}>Restore</button>
          <button className="text-down px-1" aria-label="Delete backup" onClick={() => { deleteBackup(b.id); setList(listBackups()); }}>✕</button>
        </div>))}
    </div>
  );
}

function Drawer() {
  const I = useIndicators(), enabled = useSetting<boolean>("ind.enabled"), err = useIndStatus((s) => s.err), { drawer, tab, editUid } = useUi(), ui = useUi.getState();
  const [q, setQ] = useState(""), [tpl, setTpl] = useState(""), [over, setOver] = useState<string | null>(null);
  useEffect(() => { if (editUid) document.querySelector(`[data-row="${editUid}"]`)?.scrollIntoView({ block: "nearest" }); }, [editUid, tab]);
  const tabBtn = ([t, text]: [DrawerTab, string]) => <button key={t} role="tab" aria-selected={tab === t} onClick={() => ui.setTab(t)} className={`px-3 h-8 border-b-2 ${tab === t ? "border-accent text-slate-100" : "border-transparent text-slate-400 hover:text-strong"}`}>{text}{t === "active" ? ` (${I.list.length})` : ""}</button>;
  const hits = INDICATORS.filter((d) => `${d.name} ${d.group} ${d.id}`.toLowerCase().includes(q.trim().toLowerCase()));
  const count = (id: string) => I.list.filter((i) => i.id === id).length, hdr = "text-xs px-1.5 rounded border border-line text-slate-300 hover:text-strong";
  return (<>
    <div className="flex items-center gap-1.5 px-2 h-9 border-b border-line shrink-0">
      <button className={icon} title="Collapse to the quick-access list" aria-label="Collapse drawer" onClick={() => ui.setDrawer({ collapsed: true })}>»</button>
      <b className="text-slate-100">Indicators</b>
      <button className={hdr} aria-pressed={!enabled} title="Hide / show every indicator without changing the list" onClick={() => useSettings.getState().set("ind.enabled", !enabled)}>{enabled ? "👁 Hide all" : "🚫 Show all"}</button>
      <button className={hdr} title="Default placement and sizes; nothing is removed or hidden" onClick={resetPaneLayout}>⟲ Layout</button>
      <button className={`${hdr} ml-auto`} aria-pressed={drawer.mode === "dock"} title={drawer.mode === "dock" ? "Docked: the chart narrows to make room. Click to float over the chart." : "Floating: overlays the chart, chart size unchanged. Click to dock."} onClick={() => ui.setDrawer({ mode: drawer.mode === "dock" ? "float" : "dock" })}>{drawer.mode === "dock" ? "⇱ Docked" : "⧉ Floating"}</button>
      <button className={icon} onClick={() => ui.close("ind")} aria-label="Close" title="Close">✕</button>
    </div>
    <div role="tablist" className="flex border-b border-line text-xs shrink-0">{TABS.map(tabBtn)}</div>

    <div className="flex-1 min-h-0 overflow-y-auto p-2">
      {tab === "active" && <div className="space-y-1">
        {!I.list.length && <div className="text-slate-500 text-xs">No active indicators. Open the Library tab — the same indicator can be added several times.</div>}
        {I.list.filter((i) => INDICATOR_BY_ID[i.id]).map((i) => (
          <div key={i.uid} data-row={i.uid} draggable onDragStart={(e) => dnd.start(e, i.uid)} onDragEnd={() => { dnd.end(); setOver(null); }} onDragOver={(e) => { if (dnd.uid) { e.preventDefault(); setOver(i.uid); } }} onDragLeave={() => setOver(null)}
            onDrop={(e) => { e.preventDefault(); if (dnd.uid) I.reorder(dnd.uid, i.uid); dnd.end(); setOver(null); }}
            onDoubleClick={() => ui.edit(editUid === i.uid ? null : i.uid)} onContextMenu={(e) => openMenu(e, i.uid)}
            className={`border rounded p-1.5 ${over === i.uid ? "border-accent bg-accent/10" : err[i.uid] ? "border-down" : editUid === i.uid ? "border-accent/60" : "border-line"}`} title={`${detail(i, paneName(I.list, i.pane))}\n(double-click to edit · right-click for actions · drag to reorder)`}>
            <div className="flex items-center gap-1">
              <span className="cursor-grab text-slate-500" aria-hidden title="Drag to reorder">⠿</span>
              <span className="inline-block w-2 h-2 rounded-full" style={{ background: Object.values(i.colors)[0] }} />
              <span className={`flex-1 min-w-0 truncate ${i.visible ? "text-slate-200" : "text-slate-600 line-through"}`}>{label(i)}</span>
              <span className="text-[10px] text-slate-500 shrink-0">{paneName(I.list, i.pane)}</span>
              <button className={icon} title={i.visible ? "Hide" : "Show"} aria-label={i.visible ? "Hide indicator" : "Show indicator"} onClick={() => I.patch(i.uid, { visible: !i.visible })}>👁</button>
              <button className={icon} title="Edit settings" aria-expanded={editUid === i.uid} onClick={() => ui.edit(editUid === i.uid ? null : i.uid)}>✎</button>
              <button className={icon} title="Duplicate" onClick={() => I.duplicate(i.uid)}>⧉</button>
              <button className={icon} title="Remove" aria-label="Remove indicator" onClick={() => I.remove(i.uid)}>✕</button>
            </div>
            {editUid === i.uid ? <div className="mt-1.5 pt-1.5 border-t border-line"><InstanceEditor inst={i} /></div> : err[i.uid] && <div role="alert" className="text-xs text-down truncate" title={err[i.uid]}>⚠ {err[i.uid]}</div>}
          </div>))}
        {!!I.list.length && <button className="text-xs mt-1 px-2 rounded border border-line text-slate-300" title="A backup is taken first (Backups tab)" onClick={() => window.confirm("Remove all indicators?\n(A backup is saved first — see the Backups tab.)") && I.replaceAll([])}>Remove all</button>}
        <PaneManager />
      </div>}

      {tab === "library" && <div>
        <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search indicators…" aria-label="Search indicators" className={`${field} h-7 w-full mb-2`} />
        {CATEGORIES.map((g) => { const rows = hits.filter((d) => d.group === g); return rows.length ? (
          <div key={g} className="mb-2"><div className="text-xs text-slate-500 uppercase">{g}</div>
            {rows.map((d) => (
              <div key={d.id} className="flex items-center rounded hover:bg-line">
                <button className="flex-1 text-left px-2 py-0.5 text-slate-300 min-w-0 truncate" title={canOverlay(d.id) ? "Drawn on the price chart (can also be moved to a pane)" : "Opens in its own pane (can be merged with compatible indicators)"} onClick={() => I.add(d.id)}>
                  + {d.name} <span className="text-slate-600 text-xs">{canOverlay(d.id) ? "overlay" : "pane"}</span></button>
                {count(d.id) > 0 && <><span className="text-xs text-emerald-400 px-1" title="Active instances">×{count(d.id)}</span>
                  <button className={icon} title="Remove the most recently added" aria-label={`Remove ${d.name}`} onClick={() => { const last = [...I.list].reverse().find((i) => i.id === d.id); if (last) I.remove(last.uid); }}>−</button></>}
              </div>))}
          </div>) : null; })}
        {!hits.length && <div className="text-slate-500 text-xs p-2">No indicator matches “{q}”.</div>}
      </div>}

      {tab === "templates" && <div className="space-y-2 text-xs">
        <div className="text-slate-500">A template stores indicators with their parameters, colours, style and pane placement. Save ALL active indicators here, or ONE via its ✎ editor / right-click → “Save as template”. “Add” appends to the chart; “Replace” swaps the whole list (backed up first).</div>
        <div className="flex gap-1"><input className={`${field} flex-1 h-7`} placeholder="Template name" value={tpl} onChange={(e) => setTpl(e.target.value)} />
          <button className="px-2 rounded border border-line text-slate-300 disabled:opacity-40" disabled={!tpl.trim() || !I.list.length} onClick={() => { I.saveTemplate(tpl); setTpl(""); }}>Save all active</button></div>
        {!Object.keys(I.templates).length && <div className="text-slate-500">No saved templates.</div>}
        {Object.keys(I.templates).map((n) => <div key={n} className="flex items-center gap-1 border border-line rounded px-2 h-7"><span className="flex-1 truncate" title={I.templates[n].map(label).join(", ")}>{n}</span><span className="text-slate-500" title="Indicators in this template">{I.templates[n].length === 1 ? label(I.templates[n][0]) : `${I.templates[n].length} indicators`}</span>
          <button className="px-1.5 rounded border border-line text-slate-300" onClick={() => I.loadTemplate(n, true)}>Add</button>
          <button className="px-1.5 rounded border border-line text-slate-300" onClick={() => (!I.list.length || window.confirm(`Replace all ${I.list.length} active indicators with “${n}”?\n(A backup is saved first.)`)) && I.loadTemplate(n)}>Replace</button>
          <button className="text-down px-1" aria-label={`Delete ${n}`} onClick={() => window.confirm(`Delete template “${n}”?`) && I.deleteTemplate(n)}>✕</button></div>)}
      </div>}

      {tab === "backups" && <Backups />}
    </div>
  </>);
}

/** The indicator drawer, rendered in one of two slots: "dock" (a flex column in App's main row — the chart narrows, its time range is locked) or "float" (fixed overlay — chart untouched).
 *  Only the slot matching the saved mode renders. Collapsed = quick-access rail. State lives in useUi so switching modes keeps tab, editor and scroll target. */
export default function IndicatorsPanel({ slot }: { slot: "dock" | "float" }) {
  const open = useUi((s) => s.ind), { mode, w, collapsed } = useUi((s) => s.drawer), setDrawer = useUi.getState().setDrawer;
  if (!open || mode !== slot) return null;
  const inner = <>
    {!collapsed && <Splitter axis="x" value={w} onChange={(v) => setDrawer({ w: v })} min={DRAWER_W.min} max={DRAWER_W.max} dir={-1} reset={DRAWER_W.def} />}
    <aside className="bg-panel flex flex-col min-h-0 text-sm" style={{ width: collapsed ? RAIL_W : w, maxWidth: slot === "dock" ? "40vw" : undefined }}>{collapsed ? <Rail /> : <Drawer />}</aside>
  </>;
  return slot === "dock"
    ? <div role="complementary" aria-label="Indicators" className="shrink-0 flex min-h-0 border-l border-line">{inner}</div>
    : <div role="dialog" aria-label="Indicators" className="absolute top-2 right-2 bottom-2 max-w-[96%] z-40 flex border border-line rounded shadow-2xl bg-panel">{inner}</div>; // anchored to the chart area, so the Order Book stays visible and live
}
