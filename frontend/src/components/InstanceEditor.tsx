import { useEffect, useRef, useState, type DragEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { create } from "zustand";
import { INDICATOR_BY_ID, canOverlay, unitOf, type IndicatorInstance } from "../lib/indicators";
import { useIndLayout } from "../lib/indicators/layout";
import { groupPanes, paneAccepts } from "../lib/indicators/panes";
import { useIndStatus } from "../lib/indicators/status";
import { useIndicators } from "../lib/indicators/store";
import { useUi } from "../lib/ui";

export const field = "bg-bg border border-line rounded px-1 text-slate-200";

/** "RSI (14)" */
export const label = (i: IndicatorInstance) => { const d = INDICATOR_BY_ID[i.id]; return d ? `${d.name}${d.params.length ? ` (${d.params.map((p) => i.params[p.key]).join(", ")})` : ""}` : i.id; };
/** Full tooltip text: name, every parameter, placement. */
export const detail = (i: IndicatorInstance, paneName: string) => {
  const d = INDICATOR_BY_ID[i.id];
  return d ? `${d.name} · ${d.group}\n${d.params.map((p) => `${p.label}: ${i.params[p.key]}`).join("\n") || "No parameters"}\nPlacement: ${paneName}` : i.id;
};
/** "Main chart" or "Pane 2" for the instance's current placement. */
export const paneName = (list: readonly IndicatorInstance[], pane: string) => pane === "main" ? "Main chart" : `Pane ${groupPanes(list, useIndLayout.getState().custom).panes.findIndex((p) => p.id === pane) + 1}`;

/** Drag-and-drop carrier: dragover cannot read dataTransfer, so the dragged indicator's uid lives here. */
let dragUid: string | null = null;
export const dnd = {
  start: (e: DragEvent, uid: string) => { dragUid = uid; e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", uid); },
  end: () => { dragUid = null; },
  get uid() { return dragUid; },
};
export const saveAsTemplate = (inst: IndicatorInstance) => { const n = window.prompt("Save this indicator's settings as a template named:", label(inst)); if (n?.trim()) useIndicators.getState().saveTemplate(n, inst.uid); };

const useMenu = create<{ at: { x: number; y: number; uid: string } | null }>(() => ({ at: null }));
/** Right-click handler for any indicator label/row. */
export const openMenu = (e: ReactMouseEvent, uid: string) => { e.preventDefault(); e.stopPropagation(); useMenu.setState({ at: { x: e.clientX, y: e.clientY, uid } }); };

/** The one shared right-click menu (mounted once in App): Edit, hide/show, duplicate, move to pane, save as template, remove. */
export function InstanceMenu() {
  const at = useMenu((s) => s.at), I = useIndicators(), custom = useIndLayout((s) => s.custom), box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!at) return;
    const close = () => useMenu.setState({ at: null }), down = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) close(); }, key = (e: KeyboardEvent) => e.key === "Escape" && close();
    document.addEventListener("mousedown", down); document.addEventListener("keydown", key); window.addEventListener("blur", close); window.addEventListener("resize", close);
    return () => { document.removeEventListener("mousedown", down); document.removeEventListener("keydown", key); window.removeEventListener("blur", close); window.removeEventListener("resize", close); };
  }, [at]);
  const inst = at && I.list.find((i) => i.uid === at.uid), d = inst && INDICATOR_BY_ID[inst.id];
  if (!at || !inst || !d) return null;
  const unit = unitOf(inst.id), { panes } = groupPanes(I.list, custom), run = (f: () => void) => () => { useMenu.setState({ at: null }); f(); };
  const item = "block w-full text-left px-3 py-1 hover:bg-line text-slate-300 whitespace-nowrap", head = "px-3 pt-1 text-[10px] uppercase text-slate-500";
  return (
    <div ref={box} role="menu" aria-label={`${d.name} actions`} className="fixed z-[70] min-w-[190px] max-h-[70vh] overflow-y-auto py-1 bg-panel border border-line rounded shadow-xl text-xs"
      style={{ left: Math.min(at.x, window.innerWidth - 220), top: Math.min(at.y, window.innerHeight - 340) }} onContextMenu={(e) => e.preventDefault()}>
      <div className="px-3 py-1 text-slate-100 font-semibold truncate max-w-[260px]">{label(inst)}</div>
      <button role="menuitem" className={item} onClick={run(() => useUi.getState().edit(inst.uid))}>✎ Edit settings…</button>
      <button role="menuitem" className={item} onClick={run(() => I.patch(inst.uid, { visible: !inst.visible }))}>{inst.visible ? "Hide" : "Show"}</button>
      <button role="menuitem" className={item} onClick={run(() => I.duplicate(inst.uid))}>⧉ Duplicate</button>
      <button role="menuitem" className={item} onClick={run(() => saveAsTemplate(inst))}>💾 Save as template…</button>
      <div className={head}>Move to</div>
      {inst.pane !== "main" && canOverlay(inst.id) && <button role="menuitem" className={item} onClick={run(() => I.setPane(inst.uid, "main"))}>Main chart</button>}
      {panes.map((p, k) => p.id !== inst.pane && paneAccepts(I.list, p.id, unit) && <button key={p.id} role="menuitem" className={item} onClick={run(() => I.setPane(inst.uid, p.id))}>Pane {k + 1}{p.members.length ? `: ${p.members.map((m) => INDICATOR_BY_ID[m.id].name).join(", ").slice(0, 26)}` : " (empty)"}</button>)}
      <button role="menuitem" className={item} onClick={run(() => I.setPane(inst.uid, "new"))}>New pane</button>
      <div className="border-t border-line mt-1" />
      <button role="menuitem" className={`${item} !text-down`} onClick={run(() => I.remove(inst.uid))}>✕ Remove</button>
    </div>
  );
}

/** Parameters, colours, line style, label and placement of ONE instance. Used inline in the Indicators panel and in each indicator's quick-settings popover. */
export function InstanceEditor({ inst }: { inst: IndicatorInstance }) {
  const I = useIndicators(), d = INDICATOR_BY_ID[inst.id], err = useIndStatus((s) => s.err[inst.uid]), custom = useIndLayout((s) => s.custom);
  if (!d) return null;
  const unit = unitOf(inst.id), { panes } = groupPanes(I.list, custom);
  return (
    <div className="space-y-1.5 text-xs">
      {err && <div role="alert" className="text-down">⚠ {err} <button className="underline" onClick={() => useIndStatus.getState().retry(inst.uid)}>Retry</button></div>}
      <div className="flex flex-wrap gap-2">
        {d.params.map((p) => (
          <label key={p.key} className="flex items-center gap-1">{p.label}
            <input type="number" className={`${field} w-16`} min={p.min} max={p.max} step={p.step ?? 1} value={inst.params[p.key]} onChange={(e) => { const v = e.target.valueAsNumber; if (Number.isFinite(v)) I.setParam(inst.uid, p.key, v); }} /></label>))}
        {!d.params.length && <span className="text-slate-500">No parameters</span>}
      </div>
      <div className="flex flex-wrap gap-2 items-center">
        {d.lines.map((l) => <label key={l.key} className="flex items-center gap-1">{l.label}<input type="color" value={inst.colors[l.key] ?? l.color} onChange={(e) => I.patch(inst.uid, { colors: { ...inst.colors, [l.key]: e.target.value } })} /></label>)}
        <label className="flex items-center gap-1">Width<input type="number" min={1} max={4} className={`${field} w-12`} value={inst.width} onChange={(e) => { const v = e.target.valueAsNumber; if (v >= 1 && v <= 4) I.patch(inst.uid, { width: v }); }} /></label>
        <select aria-label="Line style" className={field} value={inst.style} onChange={(e) => I.patch(inst.uid, { style: +e.target.value as 0 })}><option value={0}>Solid</option><option value={1}>Dashed</option><option value={2}>Dotted</option></select>
      </div>
      <div className="flex flex-wrap gap-3 items-center">
        <label className="flex items-center gap-1" title="Only panes holding the same kind of scale are offered">Placed in
          <select aria-label="Pane" className={field} value={inst.pane} onChange={(e) => I.setPane(inst.uid, e.target.value)}>
            {canOverlay(inst.id) && <option value="main">Main chart</option>}
            {panes.filter((p) => paneAccepts(I.list, p.id, unit) || p.id === inst.pane).map((p, k) => <option key={p.id} value={p.id}>Pane {panes.indexOf(p) + 1 || k + 1}: {p.members.map((m) => INDICATOR_BY_ID[m.id].name).join(", ").slice(0, 28)}</option>)}
            <option value="new">New pane</option>
          </select></label>
        <label className="flex items-center gap-1"><input type="checkbox" checked={inst.showLabel} onChange={(e) => I.patch(inst.uid, { showLabel: e.target.checked })} />Show label</label>
        <button className="ml-auto hover:text-strong text-slate-400" title="Save this indicator's parameters, colours and style as a reusable template" onClick={() => saveAsTemplate(inst)}>💾 Save as template</button>
      </div>
    </div>
  );
}

/** Dropdown anchored to its trigger with fixed positioning, so it is never clipped by a scrolling pane stack. Closes on outside click / Escape. */
export function Popover({ trigger, title, children }: { trigger: string; title: string; children: ReactNode }) {
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null), box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!pos) return;
    const down = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setPos(null); }, key = (e: KeyboardEvent) => e.key === "Escape" && setPos(null);
    document.addEventListener("mousedown", down); document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", down); document.removeEventListener("keydown", key); };
  }, [pos]);
  return (
    <span ref={box} className="inline-flex">
      <button title={title} aria-label={title} aria-expanded={!!pos} className="px-0.5 hover:text-strong" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setPos(pos ? null : { x: Math.min(r.left, window.innerWidth - 340), y: Math.min(r.bottom + 4, window.innerHeight - 260) }); }}>{trigger}</button>
      {pos && <div role="dialog" aria-label={title} className="fixed z-[60] w-80 bg-panel border border-line rounded p-2 shadow-xl text-slate-300" style={{ left: Math.max(4, pos.x), top: pos.y }}>{children}</div>}
    </span>
  );
}

/** One indicator's label: name + latest value, with quick settings, show/hide, duplicate, remove. A failed indicator always shows its error (labels hidden or not). */
export function Chip({ inst, showValue }: { inst: IndicatorInstance; showValue: boolean }) {
  const I = useIndicators(), err = useIndStatus((s) => s.err[inst.uid]), note = useIndStatus((s) => s.note[inst.uid]), val = useIndStatus((s) => s.val[inst.uid]);
  if (!inst.showLabel && !err) return null;
  const dim = !inst.visible && !err;
  return (
    <span title={`${detail(inst, paneName(I.list, inst.pane))}\n(double-click to edit · right-click for actions · drag to reorder / move to a pane)`}
      draggable onDragStart={(e) => dnd.start(e, inst.uid)} onDragEnd={dnd.end} onDoubleClick={() => useUi.getState().edit(inst.uid)} onContextMenu={(e) => openMenu(e, inst.uid)}
      onDragOver={(e) => { if (dnd.uid && dnd.uid !== inst.uid && I.list.find((i) => i.uid === dnd.uid)?.pane === inst.pane) e.preventDefault(); }}
      onDrop={(e) => { const from = dnd.uid; if (from && from !== inst.uid && I.list.find((i) => i.uid === from)?.pane === inst.pane) { e.preventDefault(); e.stopPropagation(); I.reorder(from, inst.uid); dnd.end(); } }}
      className={`cursor-grab px-1.5 rounded border bg-bg/85 flex gap-1 items-center whitespace-nowrap ${err ? "border-down text-slate-200" : note ? "border-amber-500" : "border-line"} ${dim ? "text-slate-600 line-through" : "text-slate-300"}`}>
      <span className="inline-block w-2 h-2 rounded-full shrink-0" style={{ background: Object.values(inst.colors)[0] }} />
      <span className="max-w-[170px] truncate">{label(inst)}</span>
      {showValue && val && inst.visible && !err && <span className="text-slate-400 tabular-nums">{val}</span>}
      {err && <span role="alert" className="text-down max-w-[220px] truncate" title={err}>⚠ {err}</span>}
      {!err && note && <span className="text-amber-400 max-w-[160px] truncate" title={note}>{note}</span>}
      {err && <button className="hover:text-strong" onClick={() => useIndStatus.getState().retry(inst.uid)}>Retry</button>}
      <button title={inst.visible ? "Hide" : "Show"} aria-label={inst.visible ? "Hide indicator" : "Show indicator"} className="hover:text-strong" onClick={() => I.patch(inst.uid, { visible: !inst.visible })}>👁</button>
      <Popover trigger="⚙" title={`Settings: ${label(inst)}`}>
        <div className="flex items-center gap-2 mb-1.5 text-xs"><b className="text-slate-100 truncate">{INDICATOR_BY_ID[inst.id]?.name}</b>
          <button className="ml-auto hover:text-strong" title="Duplicate" onClick={() => I.duplicate(inst.uid)}>⧉ Duplicate</button>
          <button className="text-down" title="Remove" onClick={() => I.remove(inst.uid)}>✕ Remove</button></div>
        <InstanceEditor inst={inst} />
      </Popover>
      <button title="Remove" aria-label="Remove indicator" className="hover:text-strong" onClick={() => I.remove(inst.uid)}>✕</button>
    </span>
  );
}
