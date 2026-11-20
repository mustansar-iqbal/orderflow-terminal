import { coverageOf, fmtQty, imbalances, pocLevel, totals } from "../lib/footprint";
import { getS } from "../lib/settings/store";
import { live, useStore } from "../store";

const num = "px-2 text-right tabular-nums";

/** Per-candle order-flow table, newest first. Numbers come only from executed trades (live.fp); candles without trade coverage show "no trades" rather than OHLCV-derived values. */
export default function OrderFlowTable() {
  useStore((s) => s.rev);
  const k = live.klines, step = useStore.getState().group * live.tick, p = live.precision;
  const ratio = getS<number>("fp.ratio"), minVol = getS<number>("fp.minVol"), stack = getS<number>("fp.stack"), maxRows = getS<number>("of.rows");
  const rows = [];
  for (let i = k.length - 1; i >= 0 && rows.length < maxRows; i--) {
    const t = k[i][0], fp = live.fp.get(t);
    rows.push({ t, fp, cov: coverageOf(t, !!fp, live.coverageStart) });
  }
  return (
    <div className="h-full overflow-auto text-xs font-mono">
      <table className="w-full whitespace-nowrap">
        <thead className="sticky top-0 bg-panel text-slate-500 font-sans"><tr>
          <th className="px-2 text-left">Time (UTC)</th><th className={num}>Bid vol</th><th className={num}>Ask vol</th><th className={num}>Volume</th>
          <th className={num}>Delta</th><th className={num}>Delta %</th><th className={num}>POC</th><th className={num}>Imb ▲/▼</th><th className={num}>Stacked ▲/▼</th><th className="px-2 text-left">Coverage</th>
        </tr></thead>
        <tbody>{rows.map(({ t, fp, cov }) => {
          const iso = new Date(t).toISOString().slice(5, 16).replace("T", " ");
          if (!fp) return <tr key={t} className="text-slate-600"><td className="px-2">{iso}</td><td colSpan={8} className="px-2">no trades recorded</td><td className="px-2">{cov}</td></tr>;
          const tt = totals(fp), im = imbalances(fp, ratio, minVol, stack), poc = pocLevel(fp);
          return (
            <tr key={t} className="hover:bg-white/5">
              <td className="px-2 text-slate-400">{iso}</td><td className={`${num} text-down`}>{fmtQty(tt.bid)}</td><td className={`${num} text-up`}>{fmtQty(tt.ask)}</td><td className={num}>{fmtQty(tt.volume)}</td>
              <td className={`${num} ${tt.delta >= 0 ? "text-up" : "text-down"}`}>{fmtQty(tt.delta)}</td><td className={`${num} ${tt.delta >= 0 ? "text-up" : "text-down"}`}>{tt.deltaPct.toFixed(1)}%</td>
              <td className={num}>{poc === null ? "–" : (poc * step).toFixed(p)}</td>
              <td className={num}><span className="text-up">{im.buy.size}</span>/<span className="text-down">{im.sell.size}</span></td>
              <td className={num}><span className="text-up">{im.stackedBuy.size}</span>/<span className="text-down">{im.stackedSell.size}</span></td>
              <td className="px-2 text-slate-500">{cov}</td>
            </tr>
          );
        })}</tbody>
      </table>
    </div>
  );
}
