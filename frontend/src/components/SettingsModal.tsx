import { useMemo, useRef, useState } from "react";
import { CATS, DEFS, type Cat, type Def, type Stage } from "../lib/settings/defs";
import { allPresetNames, getS, useSettings } from "../lib/settings/store";
import { useUi } from "../lib/ui";
import { useStore } from "../store";

const STAGES: Stage[] = ["Data", "Calculation", "Visualization", "Alerts"];
const STAGE_HINT: Record<Stage, string> = { Data: "collection / buffering", Calculation: "analysis & detection", Visualization: "what is drawn", Alerts: "notifications" };
const field = "bg-bg border border-line rounded px-1.5 py-0.5 text-slate-200";

function Control({ d }: { d: Def }) {
  const S = useSettings(), v = (useStore(() => d.get?.()) ?? S.values[d.key] ?? d.def) as never, set = (x: unknown) => S.set(d.key, x);
  switch (d.type) {
    case "bool": return <input type="checkbox" checked={!!v} onChange={(e) => set(e.target.checked)} aria-label={d.label} />;
    case "num": return <input type="number" className={`${field} w-28`} min={d.min} max={d.max} step={d.step} value={v as number} onChange={(e) => { if (e.target.value !== "" && Number.isFinite(e.target.valueAsNumber)) set(e.target.valueAsNumber); }} aria-label={d.label} />;
    case "range": return <span className="flex items-center gap-2"><input type="range" min={d.min} max={d.max} step={d.step} value={v as number} onChange={(e) => set(e.target.valueAsNumber)} aria-label={d.label} /><b className="mono w-12 text-right">{v}</b></span>;
    case "color": return <input type="color" value={v as string} onChange={(e) => set(e.target.value)} aria-label={d.label} />;
    case "select": return <select className={field} value={String(v)} onChange={(e) => set(e.target.value)} aria-label={d.label}>{d.options!.map((o) => <option key={String(o.v)} value={String(o.v)}>{o.l}</option>)}</select>;
    case "multi": { const cur = (v as unknown as string[]) ?? []; return <span className="flex gap-3">{d.options!.map((o) => <label key={String(o.v)} className="flex items-center gap-1"><input type="checkbox" checked={cur.includes(String(o.v))} onChange={(e) => set(e.target.checked ? [...cur, String(o.v)] : cur.filter((x) => x !== o.v))} />{o.l}</label>)}</span>; }
  }
}

/** Searchable settings: category navigation, per-stage filter (data / calculation / visualization / alerts), reset per category or all, export/import. */
export default function SettingsModal() {
  const open = useUi((s) => s.settings), initial = useUi((s) => s.settingsQuery), S = useSettings();
  const [q, setQ] = useState(initial), [cat, setCat] = useState<Cat>(CATS[0]), [stages, setStages] = useState<Stage[]>([]), [msg, setMsg] = useState(""), [name, setName] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const rows = useMemo(() => {
    const t = q.trim().toLowerCase();
    return DEFS.filter((d) => !d.hidden && (t ? `${d.label} ${d.desc ?? ""} ${d.cat} ${d.stage} ${d.key}`.toLowerCase().includes(t) : d.cat === cat) && (!stages.length || stages.includes(d.stage)));
  }, [q, cat, stages]);
  if (!open) return null;
  const dirty = (d: Def) => JSON.stringify(getS(d.key)) !== JSON.stringify(d.def);
  const download = () => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([S.exportJson()], { type: "application/json" })); a.download = "orderflow-settings.json"; a.click(); URL.revokeObjectURL(a.href); };
  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center" onMouseDown={(e) => e.target === e.currentTarget && useUi.getState().close("settings")}>
      <div role="dialog" aria-label="Settings" className="bg-panel border border-line rounded w-[980px] max-w-[96vw] h-[640px] max-h-[92vh] flex flex-col text-sm">
        <div className="flex items-center gap-3 px-3 h-11 border-b border-line">
          <b className="text-slate-100">Settings</b>
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search all settings…" className={`${field} h-7 w-72`} />
          <div className="flex gap-1">{STAGES.map((s) => <button key={s} title={STAGE_HINT[s]} aria-pressed={stages.includes(s)} onClick={() => setStages(stages.includes(s) ? stages.filter((x) => x !== s) : [...stages, s])} className={`px-2 h-6 rounded border text-xs ${stages.includes(s) ? "border-accent text-accent" : "border-line text-slate-400"}`}>{s}</button>)}</div>
          <button className="ml-auto text-slate-400 hover:text-strong" onClick={() => useUi.getState().close("settings")} aria-label="Close">✕</button>
        </div>
        <div className="flex-1 min-h-0 flex">
          <nav className="w-52 border-r border-line overflow-y-auto py-1">
            {CATS.map((c) => <button key={c} onClick={() => { setCat(c); setQ(""); }} className={`w-full text-left px-3 py-1 ${!q && c === cat ? "bg-line text-accent" : "text-slate-300 hover:bg-line/60"}`}>{c}</button>)}
          </nav>
          <div className="flex-1 overflow-y-auto p-3">
            <div className="flex items-center mb-2"><b className="text-slate-100">{q ? `Results for “${q}” (${rows.length})` : cat}</b>
              {!q && <button className="ml-auto text-xs px-2 h-6 rounded border border-line text-slate-300" onClick={() => window.confirm(`Reset “${cat}” to defaults?`) && S.resetCat(cat)}>Reset category</button>}</div>
            {!rows.length && <div className="text-slate-500">No settings match.</div>}
            {rows.map((d) => (
              <div key={d.key} className="flex items-center gap-3 py-1.5 border-b border-line/40">
                <div className="flex-1 min-w-0"><div className="text-slate-200">{d.label} {dirty(d) && <span title="Changed from default" className="text-accent">•</span>}</div>
                  <div className="text-[11px] text-slate-500">{q && <>{d.cat} · </>}<span className="text-slate-400">{d.stage}</span>{d.desc && <> — {d.desc}</>}</div></div>
                <Control d={d} />
                <button title="Reset to default" disabled={!dirty(d)} className="text-xs text-slate-400 hover:text-strong disabled:opacity-20" onClick={() => S.set(d.key, d.def)}>↺</button>
              </div>))}
          </div>
        </div>
        <div className="flex items-center gap-2 px-3 h-11 border-t border-line text-xs">
          <span className="text-slate-500">Presets</span>
          <select className={field} value={S.activePreset} onChange={(e) => e.target.value && S.applyPreset(e.target.value)}><option value="">Custom</option>{allPresetNames(S.presets).map((n) => <option key={n}>{n}</option>)}</select>
          <input className={`${field} w-32`} placeholder="Save as…" value={name} onChange={(e) => setName(e.target.value)} />
          <button className="px-2 h-6 rounded border border-line disabled:opacity-40" disabled={!name.trim()} onClick={() => { S.savePreset(name); setName(""); }}>Save preset</button>
          <button className="px-2 h-6 rounded border border-line disabled:opacity-40" disabled={!S.presets[S.activePreset]} onClick={() => S.resetPreset(S.activePreset)} title="Delete your saved version (built-ins fall back to the factory definition)">Revert / delete</button>
          <span className="ml-auto text-amber-400">{msg}</span>
          <button className="px-2 h-6 rounded border border-line" onClick={download}>Export</button>
          <button className="px-2 h-6 rounded border border-line" onClick={() => file.current?.click()}>Import</button>
          <input ref={file} hidden type="file" accept="application/json" onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ""; if (!f) return; const r = S.importJson(await f.text()); setMsg(r.ok ? "Imported" : `Import failed: ${r.error}`); }} />
          <button className="px-2 h-6 rounded border border-down text-down" onClick={() => window.confirm("Reset ALL settings to defaults?") && S.resetAll()}>Reset all</button>
        </div>
      </div>
    </div>
  );
}
