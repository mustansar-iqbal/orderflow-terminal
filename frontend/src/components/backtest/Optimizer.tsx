import type { OptRow, Optimization, Summary } from "../../lib/backtest/api";
import { Card, Notice, num, utc } from "../ui";
import { pct } from "./Results";

const S = ({ s }: { s?: Summary | null }) => s ? <>{num(s.net_profit_pct)}% · DD {num(s.max_drawdown_pct)}% · {s.trades}t · PF {num(s.profit_factor)}{s.score === null ? " · below min trades" : ""}</> : <>—</>;
const P = ({ p, keys }: { p: Record<string, unknown> | null; keys: string[] }) => <span className="mono">{p ? keys.map((k) => `${k}=${String(p[k])}`).join(" ") : "—"}</span>;

/** Read-only report. Parameters are never applied automatically: the user copies them into the form if they choose to. */
export default function Optimizer({ o, grid, onApply }: { o: Optimization; grid: Record<string, unknown[]>; onApply: (p: Record<string, unknown>) => void }) {
  const keys = Object.keys(grid);
  const row = (r: OptRow, k: string | number, mark?: string) => (
    <tr key={k} className="border-t border-line/60"><td className="py-1 pr-2"><P p={r.params} keys={keys} />{mark && <span className="ml-1 text-[10px] text-amber-400">{mark}</span>}</td>
      <td className="pr-2"><S s={r.train} /></td><td className="pr-2"><S s={r.test} /></td><td className="text-right"><button className="text-accent underline" onClick={() => onApply(r.params)} title="Copy into the form (does not run anything)">use in form</button></td></tr>);
  const wf = o.walk_forward;
  return (
    <div className="flex flex-col gap-3">
      {o.warnings.map((w) => <Notice key={w} tone={/OVERFITTING|not profitable|only \d/.test(w) ? "bad" : "warn"}>{w}</Notice>)}
      <Card title={`Train / out-of-sample · ${o.combinations} combinations`}>
        <p className="text-[11px] text-slate-500 mb-2">Score = {o.settings.score}. min trades {o.settings.min_trades}, drawdown penalty ×{o.settings.dd_penalty}. Train {o.split ? `${utc(o.split.train[0])} → ${utc(o.split.train[1])}` : "—"}; test {o.split ? `${utc(o.split.test[0])} → ${utc(o.split.test[1])}` : "—"}.</p>
        <div className="overflow-auto"><table className="w-full text-xs"><thead className="text-slate-400 text-left"><tr><th>Parameters</th><th>Train (in-sample)</th><th>Test (out-of-sample)</th><th /></tr></thead><tbody>
          {o.top.map((r, i) => row(r, i, i === 0 ? "best by score" : undefined))}
          {o.best_by_net_profit_only && !o.top.includes(o.best_by_net_profit_only) && row(o.best_by_net_profit_only, "naive", "highest net profit only (not recommended)")}
          {!o.top.length && <tr><td colSpan={4} className="py-2 text-slate-400">No parameter set reached the minimum trade count on the training window.</td></tr>}
        </tbody></table></div>
      </Card>
      <Card title={`Walk-forward · ${wf.summary.oos_profitable_folds}/${wf.summary.folds - wf.summary.folds_without_valid_pick} profitable OOS folds · OOS trades ${wf.summary.oos_trades} · Σ OOS return ${num(wf.summary.oos_net_profit_pct_sum)}% · worst DD ${num(wf.summary.oos_worst_drawdown_pct)}%`}>
        <div className="overflow-auto"><table className="w-full text-xs"><thead className="text-slate-400 text-left"><tr><th>Fold</th><th>Train window</th><th>Picked params</th><th>In-sample</th><th>Out-of-sample</th></tr></thead><tbody>
          {wf.folds.map((f) => <tr key={f.fold} className="border-t border-line/60"><td className="py-1">{f.fold}</td><td className="mono">{utc(f.train[0]).slice(5, 16)} → {utc(f.train[1]).slice(5, 16)}</td><td><P p={f.params} keys={keys} /></td><td><S s={f.in_sample} /></td><td><S s={f.out_of_sample} /></td></tr>)}
        </tbody></table></div>
      </Card>
      <details className="text-xs text-slate-400"><summary className="cursor-pointer">All {o.all.length} combinations (train window)</summary>
        <table className="w-full mt-1"><tbody>{o.all.map((r, i) => <tr key={i} className="border-t border-line/60"><td className="py-0.5"><P p={r.params} keys={keys} /></td><td><S s={r.train} /></td><td>{r.train.score === null ? "—" : num(r.train.score)}</td><td>{pct(r.train.win_rate, 0)}</td></tr>)}</tbody></table></details>
    </div>
  );
}
