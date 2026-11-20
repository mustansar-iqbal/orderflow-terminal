import { useState } from "react";
import { KIND_LABEL, listZones, SrFilter, SrSort, SRC, SRC_LABEL, topSources, zoneLines } from "../lib/sr";
import { useNow } from "../lib/feedStatus";
import { live, useStore } from "../store";

const KIND_CLS = { S: "text-up", R: "text-down", L: "text-accent", M: "text-slate-300" } as const;
const sel = "bg-bg border border-line rounded px-1 h-6 text-xs text-slate-200";
const sortLabels: [SrSort, string][] = [["score", "Highest confluence"], ["near", "Nearest to price"], ["liquidity", "Largest liquidity"], ["reaction", "Strongest historical reaction"]];

/** Dedicated Liquidity & S/R panel: strongest nearby candidates with a transparent component breakdown. */
export default function SrPanel() {
  const msg = useStore((s) => s.zones), selId = useStore((s) => s.srSel), now = useNow(1000);
  const [sort, setSort] = useState<SrSort>("score"), [filter, setFilter] = useState<SrFilter>("all"), [open, setOpen] = useState<string | null>(null);
  const p = live.precision;
  if (!msg) return <div className="p-3 text-slate-400 text-sm">Waiting for the confluence engine (needs trades + book + closed-candle history)…</div>;
  const zones = listZones([...msg.zones], sort, filter), age = now - msg.ts;
  return (
    <div className="h-full flex flex-col">
      <div className="px-3 py-1 flex flex-wrap items-center gap-2 border-b border-line text-xs">
        <select className={sel} value={sort} onChange={(e) => setSort(e.target.value as SrSort)} aria-label="Sort zones">{sortLabels.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        {(["all", "support", "resistance"] as const).map((f) => <button key={f} onClick={() => setFilter(f)} aria-pressed={filter === f} className={`px-2 h-6 rounded border ${filter === f ? "border-accent text-accent" : "border-line text-slate-400"}`}>{f === "all" ? "All zones" : f === "support" ? "Support only" : "Resistance only"}</button>)}
        <span className="flex gap-1 ml-auto items-center">
          {SRC.map((s) => <span key={s} title={msg.sources[s].reason} className={`px-1.5 rounded border ${msg.sources[s].available ? "border-emerald-700 text-up" : "border-red-800 text-down line-through"}`}>{SRC_LABEL[s].split(" (")[0]}</span>)}
          <span className={age > 6000 ? "text-down" : "text-slate-500"}>{age > 6000 ? `STALE ${(age / 1000).toFixed(0)}s` : `upd ${(Math.max(0, age) / 1000).toFixed(0)}s ago`}</span>
        </span>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto text-xs mono">
        <div className="grid grid-cols-[1.6fr_0.7fr_1.2fr_0.6fr_0.8fr_1.6fr_0.7fr] gap-x-2 px-3 py-0.5 text-[10px] uppercase text-slate-500 font-sans sticky top-0 bg-panel">
          <span>Zone</span><span>Dist</span><span>Type</span><span>Score</span><span>Strength</span><span>Main sources</span><span>Updated</span>
        </div>
        {zones.map((z) => (
          <div key={z.id} className={`border-b border-line/50 ${selId === z.id ? "bg-accent/10" : ""}`}>
            <button className="w-full grid grid-cols-[1.6fr_0.7fr_1.2fr_0.6fr_0.8fr_1.6fr_0.7fr] gap-x-2 px-3 py-0.5 text-left hover:bg-bg/60"
              onClick={() => { setOpen(open === z.id ? null : z.id); useStore.getState().set({ srSel: z.id }); }}>
              <span>{z.lo.toFixed(p)} – {z.hi.toFixed(p)}{z.status === "invalidated" ? " ⚠" : ""}</span>
              <span>{z.dist_pct > 0 ? "+" : ""}{z.dist_pct.toFixed(2)}%</span>
              <span className={KIND_CLS[z.kind]}>{KIND_LABEL[z.kind]}</span>
              <span>{z.score.toFixed(0)}</span><span>{z.strength}</span>
              <span className="truncate" title={SRC.filter((s) => z.components[s].available).map((s) => `${SRC_LABEL[s]} ${z.components[s].score}`).join(" · ")}>{topSources(z).map((s) => SRC_LABEL[s].split(" ")[0]).join(", ") || "—"}</span>
              <span>{new Date(z.updated_ms).toISOString().slice(11, 19)}</span>
            </button>
            {open === z.id && <div className="px-4 pb-1 text-slate-300 whitespace-pre-wrap">{zoneLines(z, msg.sources, p).map((l, i) => <div key={i}>{l}</div>)}</div>}
          </div>
        ))}
        {!zones.length && <div className="px-3 py-2 text-slate-500 font-sans">No zone reaches the minimum confluence score ({filter} filter). Missing sources are excluded, not scored as zero.</div>}
        <div className="px-3 py-1 text-slate-500 font-sans">{msg.liq_note}. Potential levels derived from observed data; not guaranteed support/resistance.</div>
      </div>
    </div>
  );
}
