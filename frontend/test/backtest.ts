/** Backtest payload fixtures shared by component tests. Lives outside src/ (not a coverage target). */
import type { Group, Metrics, OptRow, Optimization, RunResult, Summary, Trade } from "../src/lib/backtest/api";

export const trade = (over: Partial<Trade> = {}): Trade => ({
  id: 1, side: "long", entry_t: 1_700_000_000_000, exit_t: 1_700_000_600_000, entry_price: 100, exit_price: 102, stop: 99, take_profit: 103, qty: 1, notional: 100,
  gross_pnl: 2, fees: 0.1, slippage: 0.05, funding: 0, net_pnl: 1.85, r_multiple: 1.85, exit_reason: "tp", ambiguous: false, ambiguity: "", session: "ny", bars_held: 2, tag: "",
  balance_before: 1000, balance_after: 1001.85, ...over,
});

const group = (over: Partial<Group> = {}): Group => ({ trades: 2, net_pnl: 3, win_rate: 0.5, profit_factor: 1.5, expectancy: 1.5, fees: 0.2, ...over });

export const metrics = (over: Partial<Metrics> = {}): Metrics => ({
  profitability: { initial_capital: 1000, final_equity: 1003, net_profit: 3, net_profit_pct: 0.3, gross_profit: 5, gross_loss: -2, profit_factor: 2.5, roi_pct: 0.3 },
  trading: { total_trades: 2, winning_trades: 1, losing_trades: 1, win_rate: 0.5, avg_win: 3, avg_loss: -1, expectancy: 1, avg_r: 0.5, avg_rr_realized: 3, largest_win: 3, largest_loss: -1, avg_holding_minutes: 90 },
  risk: { max_drawdown: 10, max_drawdown_pct: 1, max_consecutive_wins: 1, max_consecutive_losses: 1, sharpe: 1.2, sortino: 1.5, recovery_factor: 3, risk_of_ruin: 0.01, risk_of_ruin_assumptions: "iid trades", sharpe_note: "annualised on daily returns" },
  costs: { commissions: 0.2, slippage: 0.1, funding: 0, gross_pnl_before_costs: 3.3, net_pnl_after_costs: 3 },
  by_side: { long: group(), short: group({ net_pnl: -1, win_rate: null, profit_factor: null }) }, by_session: { ny: group(), asia: group({ net_pnl: -2 }) },
  monthly: [{ month: "2024-01", pnl: 3, return_pct: 0.3 }], daily: [{ day: "2024-01-02", pnl: 3 }], r_histogram: [{ r: -1, count: 1 }, { r: 2, count: 2 }],
  execution: { ambiguous_trades: 0, ambiguous_assumed_stop_first: 0, ambiguous_resolved_lower_tf: 0 }, warnings: [], ...over,
});

export const runResult = (over: Partial<RunResult> = {}): RunResult => ({
  id: "run1", strategy: { id: "ema_cross", params: { fast: 9 } }, strategy_name: "EMA cross", config: { fee_bps: 4, slippage_bps: 1 }, symbol: "BTCUSDT", interval: "1m",
  start: 1_700_000_000_000, end: 1_700_003_600_000,
  data: { hash: "abcdef0123456789", candles: 60, funding_events: 3, magnifier: false, coverage: { expected: 60, present: 60, missing: 0, coverage_pct: 100, missing_ranges: [], missing_ranges_total: 0 } },
  metrics: metrics(), trades: [trade(), trade({ id: 2, side: "short", net_pnl: -1, exit_reason: "sl", session: "asia", take_profit: null, entry_t: 1_700_001_000_000, exit_t: 1_700_001_300_000, balance_before: 1001.85, balance_after: 1000.85 })],
  curve: { t: [1_700_000_000_000, 1_700_086_400_000, 1_700_172_800_000], equity: [1000, 1003, 1001], drawdown_pct: [0, 0, 0.2] }, engine: { version: 3, bars: 60 }, logs: ["start", "done"], ...over,
});

export const summary = (over: Partial<Summary> = {}): Summary => ({ trades: 12, net_profit_pct: 4.5, max_drawdown_pct: 2, profit_factor: 1.8, win_rate: 0.55, expectancy: 0.5, sharpe: 1, score: 3.2, ...over });
export const optRow = (over: Partial<OptRow> = {}): OptRow => ({ params: { fast: 9, slow: 21 }, train: summary(), test: summary({ net_profit_pct: -1 }), ...over });

export const optimization = (over: Partial<Optimization> = {}): Optimization => {
  const best = optRow();
  return {
    combinations: 4, split: { train: [1_700_000_000_000, 1_700_086_400_000], test: [1_700_086_400_000, 1_700_172_800_000] }, settings: { min_trades: 10, dd_penalty: 0.5, score: "net_profit_pct" },
    best_by_score: best, best_by_net_profit_only: optRow({ params: { fast: 3, slow: 50 } }), top: [best, optRow({ params: { fast: 5, slow: 21 } })], all: [best, optRow({ train: summary({ score: null, win_rate: null }) })],
    warnings: ["OVERFITTING risk: test far below train", "only 3 folds", "check the data window"],
    walk_forward: {
      folds: [{ fold: 1, train: [1_700_000_000_000, 1_700_086_400_000], test: [1_700_086_400_000, 1_700_172_800_000], params: { fast: 9, slow: 21 }, in_sample: summary(), out_of_sample: summary({ score: null }) },
        { fold: 2, train: [1_700_000_000_000, 1_700_086_400_000], test: [1_700_086_400_000, 1_700_172_800_000], params: null, in_sample: null, out_of_sample: null }],
      summary: { folds: 2, oos_trades: 5, oos_net_profit_pct_sum: 1.5, oos_profitable_folds: 1, oos_worst_drawdown_pct: 3, folds_without_valid_pick: 1 },
    }, ...over,
  };
};
