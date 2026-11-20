import { profStats, rebin } from "../lib/profile";
import { ProfSource, sourceProfile } from "../lib/profileSource";
import { getS, useSetting } from "../lib/settings/store";
import { fmtQty } from "../lib/footprint";
import { live, useStore } from "../store";

const ROWS = 48;

/** Right-panel volume profile for the source chosen in Settings (same sourceProfile() the chart overlay uses). Executed trades only. */
export default function VolumeProfilePanel() {
  useStore((s) => s.rev); // ponytail: repaints on data ticks; a pure pan with no new data updates on the next tick
  const src = useSetting<ProfSource>("vp.panelSource"), step = useStore.getState().group * live.tick, p = live.precision;
  const sp = sourceProfile(src, live.klines, live.fp, live.vis, { offsetMs: getS<number>("vp.sessionHour") * 3_600_000, compositeDays: getS<number>("vp.compositeDays"), fixedFrom: getS<number>("vp.fixedFrom"), fixedTo: getS<number>("vp.fixedTo") });
  if (!sp) return <div className="p-3 text-xs text-slate-500">Volume profile ({src}): no executed-trade coverage in this range yet.</div>;
  const st = profStats(sp.prof, getS<number>("vp.vaPct") / 100);
  if (!st) return <div className="p-3 text-xs text-slate-500">No volume.</div>;
  const n = Math.max(1, Math.ceil((st.hi - st.lo + 1) / ROWS)), rows = rebin(sp.prof, n);
  let max = 0; for (const [b, a] of rows.values()) max = Math.max(max, b + a);
  const keys = [...rows.keys()].sort((a, b) => b - a), px = (l: number) => (l * step).toFixed(p);
  return (
    <div className="h-full flex flex-col text-xs font-mono">
      <div className="px-2 py-1 border-b border-line text-slate-400 font-sans">{sp.label} · {sp.candles} candles · POC <b className="text-accent">{px(st.poc + 0.5)}</b> · VAH {px(st.vah + 1)} · VAL {px(st.val)} · Vol {fmtQty(st.total)}</div>
      <div className="flex-1 min-h-0 overflow-auto">{keys.map((kk) => {
        const [b, a] = rows.get(kk)!, inVa = (kk + 1) * n - 1 >= st.val && kk * n <= st.vah, isPoc = st.poc >= kk * n && st.poc < (kk + 1) * n;
        return (
          <div key={kk} className={`flex items-center h-4 ${isPoc ? "bg-accent/10" : ""}`}>
            <span className="w-16 shrink-0 text-right pr-1 text-slate-500">{px(kk * n)}</span>
            <div className="flex-1 h-3 flex"><div style={{ width: `${(100 * (b + a)) / max}%`, opacity: inVa ? 1 : 0.5 }} className="flex h-full">
              <div className="bg-down h-full" style={{ width: `${(100 * b) / (a + b || 1)}%` }} /><div className="bg-up h-full flex-1" />
            </div></div>
          </div>
        );
      })}</div>
    </div>
  );
}
