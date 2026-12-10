import { useEffect, useRef, useState } from "react";
import { getS, useSettings } from "../lib/settings/store";
import { useUi } from "../lib/ui";

const GROUPS: [string, [string, string][]][] = [
  ["Volume profile", [["vp.visible", "Visible range"], ["vp.session", "Session"], ["vp.composite", "Composite"], ["vp.fixed", "Fixed range"], ["vp.developing", "Developing POC / VA"], ["vp.hvn", "HVN"], ["vp.lvn", "LVN"]]],
  ["Levels", [["lv.pd", "Prev day H/L"], ["lv.pw", "Prev week H/L"], ["lv.sess", "Session H/L"], ["lv.ib", "Initial balance"], ["lv.or", "Opening range"], ["lv.avwap", "Anchored VWAP"]]],
];
const btn = "px-2 h-6 rounded border border-line text-slate-300 hover:text-strong";

/** Quick toggles for profiles and reference levels (every option also lives in Settings → Volume Profile / Levels). */
export default function AuctionMenu({ onFixVisible, onAnchorVwap }: { onFixVisible: () => void; onAnchorVwap: () => void }) {
  const [open, setOpen] = useState(false), box = useRef<HTMLDivElement>(null), S = useSettings(), fpMode = getS<string>("fp.mode");
  const any = GROUPS.some(([, rows]) => rows.some(([k]) => getS<boolean>(k)));
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    window.addEventListener("mousedown", off); return () => window.removeEventListener("mousedown", off);
  }, [open]);
  return (
    <div ref={box} className="relative">
      <button title="Volume profiles and reference levels" aria-expanded={open} aria-pressed={any} onClick={() => setOpen((v) => !v)}
        className={`px-1.5 rounded border ${any ? "border-violet-400 text-violet-300 bg-bg/80" : "border-line text-slate-300 bg-bg/80 hover:text-strong"}`}>Profile ▾</button>
      {open && (
        <div className="absolute right-0 top-6 z-30 w-60 bg-panel border border-line rounded shadow-xl p-2 text-xs text-slate-300 space-y-2">
          {GROUPS.map(([title, rows]) => (
            <div key={title}><div className="text-[10px] uppercase tracking-wide text-slate-500 mb-1">{title}</div>
              <div className="grid grid-cols-2 gap-x-2 gap-y-0.5">{rows.map(([k, l]) => (
                <label key={k} className="flex items-center gap-1.5 cursor-pointer"><input type="checkbox" checked={getS<boolean>(k)} onChange={(e) => S.set(k, e.target.checked)} />{l}</label>))}
                {title === "Volume profile" && <label className="flex items-center gap-1.5 cursor-pointer" title="Footprint mode 'Volume Profile': one profile inside every candle"><input type="checkbox" checked={fpMode === "profile"} onChange={(e) => S.set("fp.mode", e.target.checked ? "profile" : "bidask")} />Per-candle</label>}
              </div></div>
          ))}
          <div className="flex flex-wrap gap-1">
            <button className={btn} onClick={() => { onFixVisible(); S.set("vp.fixed", true); }} title="Store the current time range as the fixed-range profile">Fix to visible</button>
            <button className={btn} onClick={() => { onAnchorVwap(); S.set("lv.avwap", true); }} title="Anchor the VWAP at the first visible candle">Anchor VWAP here</button>
            <button className={btn} onClick={() => { setOpen(false); useUi.getState().open("settings", "vp."); }}>Settings…</button>
          </div>
        </div>
      )}
    </div>
  );
}
