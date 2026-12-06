import { comparable, type RunResult } from "../../lib/backtest/api";
import { Card, Notice, num } from "../ui";
import { Bars } from "./Charts";
import { pct } from "./Results";

const COLORS = ["#f0b90b", "#26a69a", "#ef5350", "#60a5fa", "#c084fc", "#fb923c"];
const label = (r: RunResult) => `${r.strategy_name}`;

const ROWS: [string, (r: RunResult) => number | null, (v: number | null) => string][] = [
  ["Net profit ($)", (r) => r.metrics.profitability.net_profit, (v) => num(v)], ["Net profit (%)", (r) => r.metrics.profitability.net_profit_pct, (v) => num(v)],
  ["Profit factor", (r) => r.metrics.profitability.profit_factor, (v) => num(v)], ["Win rate", (r) => r.metrics.trading.win_rate, (v) => pct(v, 1)],
  ["Max drawdown (%)", (r) => r.metrics.risk.max_drawdown_pct, (v) => num(v)], ["Expectancy ($/trade)", (r) => r.metrics.trading.expectancy, (v) => num(v)],
  ["Trades", (r) => r.metrics.trading.total_trades, (v) => num(v, 0)], ["Sharpe", (r) => r.metrics.risk.sharpe, (v) => num(v)],
  ["Long net ($)", (r) => r.metrics.by_side.long.net_pnl, (v) => num(v)], ["Short net ($)", (r) => r.metrics.by_side.short.net_pnl, (v) => num(v)],
  ["Long win rate", (r) => r.metrics.by_side.long.win_rate, (v) => pct(v, 1)], ["Short win rate", (r) => r.metrics.by_side.short.win_rate, (v) => pct(v, 1)],
];

function Overlay({ runs }: { runs: RunResult[] }) {
  const all = runs.flatMap((r) => r.curve.equity), lo = Math.min(...all), hi = Math.max(...all), span = hi - lo || 1, W = 1000, H = 180;
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="w-full" style={{ height: H }} role="img" aria-label="equity overlay">
        {runs.map((r, k) => { const n = r.curve.equity.length; return n > 1 && <polyline key={r.id} fill="none" stroke={COLORS[k % COLORS.length]} strokeWidth={1.5} vectorEffect="non-scaling-stroke"
          points={r.curve.equity.map((v, i) => `${(i / (n - 1)) * W},${H - 4 - ((v - lo) / span) * (H - 8)}`).join(" ")} />; })}
      </svg>
      <div className="flex gap-3 text-xs flex-wrap">{runs.map((r, k) => <span key={r.id}><i className="inline-block w-3 h-1 mr-1 align-middle" style={{ background: COLORS[k % COLORS.length] }} />{label(r)}</span>)}</div>
    </div>
  );
}

/** Side-by-side comparison. Refuses to present a "comparison" unless every run used identical candles and execution assumptions. */
export default function Compare({ runs }: { runs: RunResult[] }) {
  if (runs.length < 2) return <Notice tone="info">Select two or more results to compare.</Notice>;
  const ok = comparable(runs);
  return (
    <div className="flex flex-col gap-3">
      {!ok && <Notice>These results were NOT simulated on identical data/assumptions (different data hash, symbol, timeframe or execution config). Differences below are not a fair strategy comparison.</Notice>}
      {ok && <Notice tone="info">Identical market data (hash {runs[0].data.hash.slice(0, 12)}) and execution assumptions for all runs.</Notice>}
      <Card title="Metrics"><div className="overflow-auto"><table className="w-full text-xs mono"><thead className="text-slate-400"><tr><th className="text-left py-1">Metric</th>{runs.map((r, k) => <th key={r.id} className="text-right px-2" style={{ color: COLORS[k % COLORS.length] }}>{label(r)}</th>)}</tr></thead>
        <tbody>{ROWS.map(([name, get, fmt]) => <tr key={name} className="border-t border-line/60"><td className="py-1">{name}</td>{runs.map((r) => <td key={r.id} className="text-right px-2">{fmt(get(r))}</td>)}</tr>)}</tbody></table></div></Card>
      <Card title="Equity curves"><Overlay runs={runs} /></Card>
      <div className="grid md:grid-cols-3 gap-3">
        {([["Net profit ($)", (r: RunResult) => r.metrics.profitability.net_profit], ["Max drawdown (%)", (r: RunResult) => -r.metrics.risk.max_drawdown_pct], ["Profit factor − 1", (r: RunResult) => (r.metrics.profitability.profit_factor ?? 1) - 1]] as const)
          .map(([t, f]) => <Card key={t} title={t}><Bars items={runs.map((r) => ({ label: label(r), value: f(r) }))} /></Card>)}
      </div>
    </div>
  );
}
