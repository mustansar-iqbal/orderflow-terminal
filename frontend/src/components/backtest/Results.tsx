import { useMemo, useState } from "react";
import { filterTrades, NO_FILTER, tradesCsv, type Group, type RunResult, type Trade, type TradeFilter } from "../../lib/backtest/api";
import { btn, Card, Notice, num, Stat, utc } from "../ui";
import { Bars, LineChart, TradeChart } from "./Charts";

export const pct = (v: number | null | undefined, d = 2) => (v === null || v === undefined ? "—" : `${(v * 100).toFixed(d)}%`);
const usd = (v: number | null | undefined) => (v === null || v === undefined ? "—" : `${v < 0 ? "-" : ""}$${Math.abs(v).toFixed(2)}`);
const tone = (v: number | null | undefined) => (v === null || v === undefined || v === 0 ? undefined : v > 0 ? "text-up" : "text-down");
const dur = (min: number | null) => (min === null ? "—" : min >= 1440 ? `${(min / 1440).toFixed(1)} d` : min >= 60 ? `${(min / 60).toFixed(1)} h` : `${min.toFixed(0)} m`);

const Grid = ({ children }: { children: React.ReactNode }) => <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-x-4 gap-y-3">{children}</div>;
const groupItems = (g: Record<string, Group>) => Object.entries(g).map(([k, v]) => ({ label: `${k} (${v.trades})`, value: v.net_pnl }));

export function downloadCsv(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  a.click(); URL.revokeObjectURL(url);
}

function TradeTable({ run, onSelect, selected, filter, setFilter, rows }: { run: RunResult; onSelect: (t: Trade | null) => void; selected: Trade | null; filter: TradeFilter; setFilter: (f: TradeFilter) => void; rows: Trade[] }) {
  const exits = useMemo(() => [...new Set(run.trades.map((t) => t.exit_reason))].sort(), [run]), sessions = useMemo(() => [...new Set(run.trades.map((t) => t.session))].sort(), [run]);
  const sel = (k: keyof TradeFilter, opts: string[]) => (
    <label className="text-xs text-slate-400 flex items-center gap-1">{k}<select className="bg-bg border border-line rounded h-7 px-1 text-slate-200" value={filter[k]} onChange={(e) => setFilter({ ...filter, [k]: e.target.value } as TradeFilter)}>
      {["all", ...opts].map((o) => <option key={o}>{o}</option>)}</select></label>);
  const csv = () => downloadCsv(`trades_${run.symbol}_${run.interval}_${run.strategy.id}_${run.id}.csv`, tradesCsv(rows));
  return (
    <Card title={`Trades (${rows.length}/${run.trades.length})`} right={<button className={btn} onClick={csv} disabled={!rows.length}>Export CSV</button>}>
      <div className="flex flex-wrap gap-3 mb-2">{sel("side", ["long", "short"])}{sel("result", ["win", "loss"])}{sel("exit", exits)}{sel("session", sessions)}
        <button className={btn} onClick={() => setFilter(NO_FILTER)}>Reset</button></div>
      <div className="overflow-auto max-h-[420px] border border-line rounded">
        <table className="w-full text-xs mono whitespace-nowrap">
          <thead className="sticky top-0 bg-panel text-slate-400"><tr>{["#", "Dir", "Entry time", "Exit time", "Entry", "Exit", "SL", "TP", "Size", "Gross", "Fees", "Slip", "Fund", "Net", "Bal before", "Bal after", "R", "Exit reason"].map((h) => <th key={h} className="px-2 py-1 text-right first:text-left">{h}</th>)}</tr></thead>
          <tbody>{rows.map((t) => (
            <tr key={t.id} onClick={() => onSelect(selected?.id === t.id ? null : t)} className={`cursor-pointer border-t border-line/60 hover:bg-line/30 ${selected?.id === t.id ? "bg-line/60" : ""}`}>
              <td className="px-2 py-1">{t.id}</td><td className={`px-2 ${t.side === "long" ? "text-up" : "text-down"}`}>{t.side}</td><td className="px-2">{utc(t.entry_t)}</td><td className="px-2">{utc(t.exit_t)}</td>
              <td className="px-2 text-right">{num(t.entry_price, 2)}</td><td className="px-2 text-right">{num(t.exit_price, 2)}</td><td className="px-2 text-right">{num(t.stop, 2)}</td><td className="px-2 text-right">{t.take_profit === null ? "—" : num(t.take_profit, 2)}</td>
              <td className="px-2 text-right">{t.qty}</td><td className={`px-2 text-right ${tone(t.gross_pnl)}`}>{num(t.gross_pnl)}</td><td className="px-2 text-right">{num(t.fees)}</td><td className="px-2 text-right">{num(t.slippage)}</td><td className="px-2 text-right">{num(t.funding)}</td>
              <td className={`px-2 text-right font-bold ${tone(t.net_pnl)}`}>{num(t.net_pnl)}</td><td className="px-2 text-right">{num(t.balance_before, 2)}</td><td className={`px-2 text-right font-bold ${tone(t.balance_after - t.balance_before)}`}>{num(t.balance_after, 2)}</td><td className={`px-2 text-right ${tone(t.r_multiple)}`}>{num(t.r_multiple)}</td>
              <td className="px-2 text-right">{t.exit_reason}{t.ambiguous && <span title={`same-candle SL/TP ambiguity: ${t.ambiguity}`} className="text-amber-400"> ⚠</span>}</td></tr>))}</tbody>
        </table>
      </div>
    </Card>
  );
}

/** Full dashboard for one run. Every number comes from the API payload; nothing is computed or defaulted here. */
export default function Results({ run }: { run: RunResult }) {
  const m = run.metrics, [filter, setFilter] = useState<TradeFilter>(NO_FILTER), [selected, setSelected] = useState<Trade | null>(null);
  const rows = useMemo(() => filterTrades(run.trades, filter), [run, filter]), c = run.data.coverage;
  return (
    <div className="flex flex-col gap-3">
      {c.missing > 0 && <Notice>Data coverage {c.coverage_pct}%: {c.missing} candle(s) missing in {c.missing_ranges_total} range(s). They were not filled; the simulation treats each hole as a gap.</Notice>}
      {m.warnings.map((w) => <Notice key={w}>{w}</Notice>)}
      {m.execution.ambiguous_trades > 0 && <Notice tone="info">{m.execution.ambiguous_trades} trade(s) touched SL and TP in one candle (⚠ in the table): {m.execution.ambiguous_resolved_lower_tf} resolved with 1m candles, {m.execution.ambiguous_assumed_stop_first} assumed stop-first (conservative).</Notice>}
      {m.trading.total_trades === 0 && <Notice tone="info">The strategy produced no trades in this period. Nothing is fabricated.</Notice>}
      <Card title="Profitability"><Grid>
        <Stat label="Initial capital" value={usd(m.profitability.initial_capital)} /><Stat label="Final equity" value={usd(m.profitability.final_equity)} tone={tone(m.profitability.net_profit)} />
        <Stat label="Net profit" value={usd(m.profitability.net_profit)} tone={tone(m.profitability.net_profit)} sub={`${num(m.profitability.net_profit_pct)}%`} /><Stat label="ROI" value={`${num(m.profitability.roi_pct)}%`} tone={tone(m.profitability.roi_pct)} />
        <Stat label="Gross profit" value={usd(m.profitability.gross_profit)} /><Stat label="Gross loss" value={usd(m.profitability.gross_loss)} /><Stat label="Profit factor" value={num(m.profitability.profit_factor)} />
      </Grid></Card>
      <Card title="Trading statistics"><Grid>
        <Stat label="Trades" value={m.trading.total_trades} /><Stat label="Winners / losers" value={`${m.trading.winning_trades} / ${m.trading.losing_trades}`} /><Stat label="Win rate" value={pct(m.trading.win_rate, 1)} />
        <Stat label="Expectancy / trade" value={usd(m.trading.expectancy)} tone={tone(m.trading.expectancy)} /><Stat label="Avg win" value={usd(m.trading.avg_win)} /><Stat label="Avg loss" value={usd(m.trading.avg_loss)} />
        <Stat label="Avg R" value={num(m.trading.avg_r)} /><Stat label="Realised avg win / avg loss" value={num(m.trading.avg_rr_realized)} /><Stat label="Largest win" value={usd(m.trading.largest_win)} /><Stat label="Largest loss" value={usd(m.trading.largest_loss)} /><Stat label="Avg holding" value={dur(m.trading.avg_holding_minutes)} />
      </Grid></Card>
      <Card title="Risk"><Grid>
        <Stat label="Max drawdown" value={usd(m.risk.max_drawdown)} sub={`${num(m.risk.max_drawdown_pct)}%`} tone="text-down" /><Stat label="Max consecutive wins" value={m.risk.max_consecutive_wins} /><Stat label="Max consecutive losses" value={m.risk.max_consecutive_losses} />
        <Stat label="Sharpe" value={num(m.risk.sharpe)} title={m.risk.sharpe_note} /><Stat label="Sortino" value={num(m.risk.sortino)} title={m.risk.sharpe_note} /><Stat label="Recovery factor" value={num(m.risk.recovery_factor)} />
        <Stat label="Risk of ruin (−50%)" value={pct(m.risk.risk_of_ruin, 1)} title={m.risk.risk_of_ruin_assumptions} />
      </Grid><p className="text-[11px] text-slate-500 mt-2">{m.risk.sharpe_note}. Risk of ruin: {m.risk.risk_of_ruin_assumptions} {m.risk.risk_of_ruin === null && "(needs ≥ 30 trades)"}</p></Card>
      <Card title="Trading costs"><Grid>
        <Stat label="Gross P&L (before costs)" value={usd(m.costs.gross_pnl_before_costs)} /><Stat label="Commissions" value={usd(-m.costs.commissions)} /><Stat label="Slippage" value={usd(-m.costs.slippage)} /><Stat label="Funding" value={usd(-m.costs.funding)} sub={run.data.funding_events ? undefined : "no funding data"} />
        <Stat label="Net P&L after costs" value={usd(m.costs.net_pnl_after_costs)} tone={tone(m.costs.net_pnl_after_costs)} />
      </Grid></Card>
      <div className="grid lg:grid-cols-2 gap-3">
        <Card title="Equity curve"><LineChart t={run.curve.t} y={run.curve.equity} baseline={m.profitability.initial_capital} unit="$" /></Card>
        <Card title="Drawdown"><LineChart t={run.curve.t} y={run.curve.drawdown_pct} color="#ef5350" area baseline={0} unit="%" /></Card>
        <Card title="Monthly returns (%)"><Bars items={m.monthly.map((x) => ({ label: x.month.slice(2), value: x.return_pct }))} unit="%" /></Card>
        <Card title="Daily P&L ($)"><Bars items={m.daily.map((x) => ({ label: x.day.slice(5), value: x.pnl }))} unit="$" /></Card>
        <Card title="Long vs short (net P&L, trades)"><Bars items={groupItems(m.by_side)} unit="$" /></Card>
        <Card title="By session (net P&L, trades; NY-time sessions)"><Bars items={groupItems(m.by_session)} unit="$" /></Card>
        <Card title="Win/loss distribution (R-multiple, trade count)"><Bars items={m.r_histogram.map((x) => ({ label: `${x.r}R`, value: x.r < 0 ? -x.count : x.count }))} /></Card>
        <Card title="Side detail"><table className="w-full text-xs mono"><thead className="text-slate-400"><tr><th className="text-left">Side</th><th>Trades</th><th>Win%</th><th>PF</th><th>Net $</th></tr></thead>
          <tbody>{(["long", "short"] as const).map((s) => <tr key={s}><td>{s}</td><td className="text-center">{m.by_side[s].trades}</td><td className="text-center">{pct(m.by_side[s].win_rate, 1)}</td><td className="text-center">{num(m.by_side[s].profit_factor)}</td><td className={`text-center ${tone(m.by_side[s].net_pnl)}`}>{num(m.by_side[s].net_pnl)}</td></tr>)}</tbody></table></Card>
      </div>
      <Card title={`Price chart · ${run.symbol} ${run.interval}${selected ? ` · trade #${selected.id}` : " · click a trade row to inspect it"}`}><TradeChart run={run} selected={selected} trades={rows} /></Card>
      <TradeTable run={run} rows={rows} filter={filter} setFilter={setFilter} selected={selected} onSelect={setSelected} />
      <details className="text-xs text-slate-400"><summary className="cursor-pointer">Execution log ({run.logs.length}) · data {run.data.hash.slice(0, 12)} · run {run.id}</summary>
        <pre className="mono max-h-48 overflow-auto p-2 bg-panel border border-line rounded">{run.logs.join("\n") || "(empty)"}</pre>
        <div className="mono">{Object.entries(run.engine).map(([k, v]) => `${k}=${v}`).join("  ")}</div></details>
    </div>
  );
}
