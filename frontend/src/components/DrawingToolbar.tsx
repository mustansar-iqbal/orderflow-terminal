import { useRef, useState } from "react";
import { useDrawings } from "../lib/drawings/store";
import { CATS, FIB_PALETTE, SCOPE_ALL, TOOLS, TOOL_BY_ID, type Dash, type Drawing, type FibLevel } from "../lib/drawings/tools";
import { useTool } from "../lib/drawings/ui";
import { useSettings, useSetting } from "../lib/settings/store";
import { useStore } from "../store";

const IC: Record<string, string> = { Lines: "╱", Fibonacci: "ϕ", Geometric: "▭", Annotation: "T", Measure: "↔" };
const b = "px-1.5 h-6 rounded border border-line text-slate-300 bg-bg/80 hover:text-white disabled:opacity-30 disabled:hover:text-slate-300";
const on = "border-accent text-accent";
const download = (name: string, text: string) => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type: "application/json" })); a.download = name; a.click(); URL.revokeObjectURL(a.href); };

function Editor({ d }: { d: Drawing }) {
  const D = useDrawings(), interval = useStore((s) => s.interval), s = d.style;
  const st = (p: Partial<Drawing["style"]>) => D.patch(d.id, { style: { ...s, ...p } });
  const fib = (f: FibLevel[]) => D.patch(d.id, { fib: f });
  const def = TOOL_BY_ID[d.tool], textual = ["text", "callout", "pricenote"].includes(d.tool);
  return (
    <div data-nodraw className="absolute top-8 left-0 z-30 w-72 max-h-[70vh] overflow-y-auto bg-panel border border-line rounded p-2 text-xs space-y-1.5 shadow-xl">
      <div className="font-semibold text-slate-100">{def?.label ?? d.tool}</div>
      <label className="flex items-center gap-2">Colour <input type="color" value={s.color} onChange={(e) => st({ color: e.target.value })} />
        Width <input type="number" min={1} max={8} value={s.width} onChange={(e) => st({ width: Math.max(1, Math.min(8, +e.target.value || 1)) })} className="w-12 bg-bg border border-line rounded px-1" />
        <select value={s.dash} onChange={(e) => st({ dash: +e.target.value as Dash })} className="bg-bg border border-line rounded"><option value={0}>Solid</option><option value={1}>Dashed</option><option value={2}>Dotted</option></select></label>
      <label className="flex items-center gap-2">Fill <input type="color" value={s.fill} onChange={(e) => st({ fill: e.target.value })} />
        <input type="range" min={0} max={0.8} step={0.02} value={s.fillOpacity} onChange={(e) => st({ fillOpacity: +e.target.value })} className="flex-1" /></label>
      {(textual || d.tool === "pricelabel") && <>
        <textarea value={s.text} onChange={(e) => st({ text: e.target.value })} rows={2} placeholder="Text" className="w-full bg-bg border border-line rounded px-1" />
        <label className="flex items-center gap-2">Size <input type="number" min={8} max={48} value={s.fontSize} onChange={(e) => st({ fontSize: Math.max(8, Math.min(48, +e.target.value || 13)) })} className="w-12 bg-bg border border-line rounded px-1" />
          Bg <input type="color" value={s.bg} onChange={(e) => st({ bg: e.target.value })} />
          <select value={s.align} onChange={(e) => st({ align: e.target.value as "left" })} className="bg-bg border border-line rounded"><option>left</option><option>center</option><option>right</option></select></label></>}
      <label className="flex items-center gap-2">Timeframes
        <select value={d.tf === SCOPE_ALL ? "all" : "this"} onChange={(e) => D.patch(d.id, { tf: e.target.value === "all" ? SCOPE_ALL : interval })} className="bg-bg border border-line rounded"><option value="all">All</option><option value="this">Only {interval}</option></select></label>
      <div className="flex gap-1">
        <button className={`${b} ${d.locked ? on : ""}`} onClick={() => D.patch(d.id, { locked: !d.locked })}>{d.locked ? "Locked" : "Lock"}</button>
        <button className={`${b} ${d.hidden ? on : ""}`} onClick={() => D.patch(d.id, { hidden: !d.hidden })}>{d.hidden ? "Hidden" : "Hide"}</button>
        <button className={b} onClick={() => D.remove([d.id])} disabled={d.locked}>Delete</button>
        {d.fib && <label className="flex items-center gap-1 ml-auto"><input type="checkbox" checked={d.showPrices !== false} onChange={(e) => D.patch(d.id, { showPrices: e.target.checked })} />prices</label>}
        {d.fib && <label className="flex items-center gap-1"><input type="checkbox" checked={!!d.extendRight} onChange={(e) => D.patch(d.id, { extendRight: e.target.checked })} />extend →</label>}
      </div>
      {d.fib && <div className="space-y-0.5">
        <div className="text-slate-400">Levels (reorder, recolour, hide, remove)</div>
        {d.fib.map((l, i) => (
          <div key={i} className="flex items-center gap-1">
            <input type="checkbox" checked={l.visible} onChange={(e) => fib(d.fib!.map((x, j) => (j === i ? { ...x, visible: e.target.checked } : x)))} />
            <input type="number" step={0.001} value={l.v} onChange={(e) => { const v = +e.target.value; if (Number.isFinite(v)) fib(d.fib!.map((x, j) => (j === i ? { ...x, v } : x))); }} className="w-20 bg-bg border border-line rounded px-1" />
            <input type="color" value={l.color} onChange={(e) => fib(d.fib!.map((x, j) => (j === i ? { ...x, color: e.target.value } : x)))} />
            <button className={b} disabled={i === 0} onClick={() => { const a = [...d.fib!]; [a[i - 1], a[i]] = [a[i], a[i - 1]]; fib(a); }}>↑</button>
            <button className={b} disabled={i === d.fib!.length - 1} onClick={() => { const a = [...d.fib!]; [a[i + 1], a[i]] = [a[i], a[i + 1]]; fib(a); }}>↓</button>
            <button className={b} onClick={() => fib(d.fib!.filter((_, j) => j !== i))}>✕</button>
          </div>))}
        <button className={b} onClick={() => fib([...d.fib!, { v: 1.5, color: FIB_PALETTE[d.fib!.length % FIB_PALETTE.length], visible: true }])}>+ level</button>
      </div>}
      {d.pos && <div className="grid grid-cols-2 gap-1">
        {([["account", "Account USDT"], ["riskPct", "Risk %"], ["leverage", "Leverage ×"], ["feeBps", "Fee bps/side"]] as const).map(([k, l]) => (
          <label key={k} className="flex items-center gap-1">{l}<input type="number" min={0} value={d.pos![k]} onChange={(e) => { const v = +e.target.value; if (Number.isFinite(v) && v >= 0) D.patch(d.id, { pos: { ...d.pos!, [k]: v } }); }} className="w-16 bg-bg border border-line rounded px-1" /></label>))}
        <div className="col-span-2 text-[11px] text-amber-400">Planning only — never sent to the exchange.</div>
      </div>}
    </div>
  );
}

/** Categorised drawing toolbar + chart interaction controls. Every action goes through the drawing store (undoable, persisted). */
export default function DrawingToolbar() {
  const D = useDrawings(), tool = useTool((s) => s.tool), setTool = useTool((s) => s.set), show = useSetting<boolean>("draw.toolbar");
  const magnet = useSetting<string>("draw.magnet");
  const [open, setOpen] = useState<string | null>(null), [edit, setEdit] = useState(false), [msg, setMsg] = useState("");
  const file = useRef<HTMLInputElement>(null);
  if (!show) return null;
  const list = D.list(), sel = list.find((d) => d.id === D.selected[0]);
  const tip = (m: string) => { setMsg(m); setTimeout(() => setMsg(""), 4000); };
  return (
    <div data-nodraw className="absolute top-8 left-3 z-20 flex flex-col items-start gap-1 text-[11px]">
      <div className="flex gap-1 flex-wrap max-w-[620px]">
        {CATS.map((c) => (
          <div key={c} className="relative">
            <button title={c} className={`${b} ${TOOLS.some((t) => t.cat === c && t.id === tool) ? on : ""}`} onClick={() => setOpen(open === c ? null : c)}>{IC[c]} {c} ▾</button>
            {open === c && <div className="absolute top-7 left-0 z-30 w-52 bg-panel border border-line rounded shadow-xl py-1">
              {TOOLS.filter((t) => t.cat === c).map((t) => (
                <button key={t.id} className={`w-full text-left px-2 py-0.5 hover:bg-line ${tool === t.id ? "text-accent" : "text-slate-300"}`} onClick={() => { setTool(tool === t.id ? null : t.id); setOpen(null); }}>
                  {t.label}{t.key && <span className="float-right text-slate-500">Alt+{t.key.toUpperCase()}</span>}</button>))}
            </div>}
          </div>))}
        <button className={`${b} ${!tool ? on : ""}`} title="Select / edit (Esc)" onClick={() => setTool(null)}>Cursor</button>
        <button className={`${b} ${magnet !== "off" ? on : ""}`} title="Magnet: snap anchors to candle OHLC" onClick={() => useSettings.getState().set("draw.magnet", magnet === "off" ? "weak" : magnet === "weak" ? "strong" : "off")}>Magnet {magnet}</button>
        <button className={b} title="Undo (Ctrl+Z)" disabled={!D.past.length} onClick={D.undo}>↶</button>
        <button className={b} title="Redo (Ctrl+Shift+Z)" disabled={!D.future.length} onClick={D.redo}>↷</button>
        <button className={`${b} ${D.lockAll ? on : ""}`} title="Lock every drawing against edits" onClick={D.toggleLockAll}>{D.lockAll ? "Locked all" : "Lock all"}</button>
        <button className={`${b} ${D.hideAll ? on : ""}`} title="Hide/show all drawings (data is kept)" onClick={D.toggleHideAll}>{D.hideAll ? "Show all" : "Hide all"}</button>
        <button className={b} disabled={!D.selected.length} title="Edit style of selected" onClick={() => setEdit(!edit)}>Style</button>
        <button className={b} disabled={!D.selected.length} onClick={() => D.remove(D.selected)}>Remove selected</button>
        <button className={b} disabled={!list.length} onClick={() => { if (window.confirm(`Remove all ${list.length} drawings in set "${D.setName()}"?`)) D.clear(); }}>Remove all</button>
        <button className={b} disabled={!D.selected.length} onClick={D.bringToFront} title="Bring to front">⤒</button>
        <button className={b} disabled={!D.selected.length} onClick={D.sendToBack} title="Send to back">⤓</button>
        <button className={b} disabled={!D.selected.length} onClick={() => D.duplicate(0, 0)} title="Duplicate (Ctrl+D)">⧉</button>
      </div>
      <div className="flex gap-1 items-center bg-bg/80 rounded px-1">
        <span className="text-slate-500">Set</span>
        <select value={D.setName()} onChange={(e) => D.switchSet(e.target.value)} className="bg-bg border border-line rounded text-slate-200">{D.setNames().map((n) => <option key={n}>{n}</option>)}</select>
        <button className={b} onClick={() => { const n = window.prompt("New drawing set name"); if (n) D.createSet(n); }}>+</button>
        <button className={b} onClick={() => { const n = window.prompt("Rename set", D.setName()); if (n) D.renameSet(n); }}>Rename</button>
        <button className={b} disabled={D.setName() === "Default"} onClick={() => { if (window.confirm(`Delete set "${D.setName()}" and its drawings?`)) D.deleteSet(D.setName()); }}>Delete set</button>
        <button className={b} onClick={() => download(`drawings-${D.symbol}-${D.setName()}.json`, D.exportJson())}>Export</button>
        <button className={b} onClick={() => file.current?.click()}>Import</button>
        <input ref={file} type="file" accept="application/json" hidden onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ""; if (!f) return; const r = D.importJson(await f.text()); tip(r.ok ? `Imported ${r.count} drawings` : `Import failed: ${r.error}`); }} />
        <span className="text-slate-500">{list.length} in set</span>
        {msg && <span className="text-amber-400">{msg}</span>}
      </div>
      {tool && <div className="bg-bg/90 border border-line rounded px-2 text-slate-300">Drawing: <b className="text-accent">{TOOL_BY_ID[tool].label}</b> — {TOOL_BY_ID[tool].n === 0 ? "press and drag" : `${TOOL_BY_ID[tool].n} point(s): click each anchor or press-drag`} · Esc cancels</div>}
      {edit && sel && <div className="relative w-full"><Editor d={sel} /></div>}
    </div>
  );
}
