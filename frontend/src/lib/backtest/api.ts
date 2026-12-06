/** Strategy-tester client: API types + calls + pure helpers (CSV export, trade filtering, comparison). No state, no React. */
export interface Trade {
  id: number; side: "long" | "short"; entry_t: number; exit_t: number; entry_price: number; exit_price: number; stop: number; take_profit: number | null; qty: number; notional: number;
  gross_pnl: number; fees: number; slippage: number; funding: number; net_pnl: number; r_multiple: number; exit_reason: string; ambiguous: boolean; ambiguity: string; session: string; bars_held: number; tag: string; balance_before: number; balance_after: number;
}
type N = number | null;
export interface Group { trades: number; net_pnl: number; win_rate: N; profit_factor: N; expectancy: N; fees: number }
export interface Metrics {
  profitability: { initial_capital: number; final_equity: number; net_profit: number; net_profit_pct: number; gross_profit: number; gross_loss: number; profit_factor: N; roi_pct: number };
  trading: { total_trades: number; winning_trades: number; losing_trades: number; win_rate: N; avg_win: number; avg_loss: number; expectancy: N; avg_r: N; avg_rr_realized: N; largest_win: number; largest_loss: number; avg_holding_minutes: N };
  risk: { max_drawdown: number; max_drawdown_pct: number; max_consecutive_wins: number; max_consecutive_losses: number; sharpe: N; sortino: N; recovery_factor: N; risk_of_ruin: N; risk_of_ruin_assumptions: string; sharpe_note: string };
  costs: { commissions: number; slippage: number; funding: number; gross_pnl_before_costs: number; net_pnl_after_costs: number };
  by_side: Record<"long" | "short", Group>; by_session: Record<string, Group>;
  monthly: { month: string; pnl: number; return_pct: number }[]; daily: { day: string; pnl: number }[]; r_histogram: { r: number; count: number }[];
  execution: { ambiguous_trades: number; ambiguous_assumed_stop_first: number; ambiguous_resolved_lower_tf: number }; warnings: string[];
}
export interface RunResult {
  id: string; strategy: { id: string; params: Record<string, unknown> }; strategy_name: string; config: Record<string, number | boolean>; symbol: string; interval: string; start: number; end: number;
  data: { hash: string; candles: number; funding_events: number; magnifier: boolean; coverage: { expected: number; present: number; missing: number; coverage_pct: number; missing_ranges: { from: number; to: number; candles: number }[]; missing_ranges_total: number } };
  metrics: Metrics; trades: Trade[]; curve: { t: number[]; equity: number[]; drawdown_pct: number[] }; engine: Record<string, number>; logs: string[];
}
export interface Summary { trades: number; net_profit_pct: number; max_drawdown_pct: number; profit_factor: N; win_rate: N; expectancy: N; sharpe: N; score: N }
export interface OptRow { params: Record<string, unknown>; train: Summary; test?: Summary }
export interface Optimization {
  combinations: number; split: { train: [number, number]; test: [number, number] } | null; settings: { min_trades: number; dd_penalty: number; score: string };
  best_by_score: OptRow | null; best_by_net_profit_only: OptRow; top: OptRow[]; all: OptRow[]; warnings: string[];
  walk_forward: { folds: { fold: number; train: number[]; test: number[]; params: Record<string, unknown> | null; in_sample: Summary | null; out_of_sample: Summary | null }[];
    summary: { folds: number; oos_trades: number; oos_net_profit_pct_sum: number; oos_profitable_folds: number; oos_worst_drawdown_pct: N; folds_without_valid_pick: number } };
}
export interface Job { id: string; kind: "run" | "optimize"; state: "queued" | "running" | "done" | "error" | "cancelled"; stage: string; progress: number; error: string | null; detail?: { kind: string; message: string; line: number | null; type?: string } | null; result?: { results?: RunResult[]; optimization?: Optimization; warnings?: string[] } }
export interface ParamDef { key: string; label: string; type: "int" | "float" | "bool" | "choice" | "multi" | "operand"; default: unknown; min: N; max: N; options: string[] | null }
export interface StrategyInfo { id: string; name: string; description: string; schema: ParamDef[] }
export interface SavedRun { id: string; created: number; name: string; symbol: string; interval: string; start: number; end: number; data_hash: string; net_profit: number; trades: number; strategy: { id: string } }

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`/api/bt${path}`, { ...init, headers: init?.body ? { "content-type": "application/json" } : undefined });
  if (!r.ok) {
    const b = await r.json().catch(() => null) as { detail?: unknown } | null, d = b?.detail;
    throw new Error(typeof d === "string" ? d : Array.isArray(d) ? d.map((x: { loc?: unknown[]; msg?: string }) => `${(x.loc ?? []).slice(1).join(".")}: ${x.msg}`).join("; ") : `HTTP ${r.status}`);
  }
  return r.json() as Promise<T>;
}
const post = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });
export const api = {
  strategies: () => call<StrategyInfo[]>("/strategies"),
  start: (body: unknown) => call<Job>("/jobs", post(body)),
  job: (id: string, result = true) => call<Job>(`/jobs/${id}?result=${result}`),
  cancel: (id: string) => call<Job>(`/jobs/${id}`, { method: "DELETE" }),
  save: (job_id: string, name: string) => call<string[]>("/runs", post({ job_id, name })),
  runs: () => call<SavedRun[]>("/runs"),
  run: (id: string) => call<RunResult>(`/runs/${id}`),
  remove: (id: string) => call<{ deleted: number }>(`/runs/${id}`, { method: "DELETE" }),
  candles: (symbol: string, interval: string, start: number, end: number) => call<number[][]>(`/candles?symbol=${symbol}&interval=${interval}&start=${start}&end=${end}`),
};

/** Polls until the job leaves queued/running. `onTick` gets cheap status polls (no result payload). */
export async function waitJob(id: string, onTick: (j: Job) => void, signal: AbortSignal): Promise<Job> {
  for (;;) {
    if (signal.aborted) throw new Error("aborted");
    const j = await api.job(id, false);
    onTick(j);
    if (j.state === "done") return api.job(id, true);
    if (j.state !== "queued" && j.state !== "running") return j;
    await new Promise((r) => setTimeout(r, 400));
  }
}

export const TRADE_COLS = ["id", "side", "entry_t", "exit_t", "entry_price", "exit_price", "stop", "take_profit", "qty", "gross_pnl", "fees", "slippage", "funding", "net_pnl", "balance_before", "balance_after", "r_multiple", "exit_reason", "session", "ambiguity"] as const;
/** RFC-4180 CSV; ms timestamps are written as ISO-8601 UTC. Cells starting with = + - @ are prefixed so spreadsheets never evaluate them as formulas (only text columns can, numbers are written raw). */
export function tradesCsv(trades: Trade[]): string {
  const cell = (k: string, v: unknown): string => {
    if (v === null || v === undefined) return "";
    if ((k === "entry_t" || k === "exit_t") && typeof v === "number") return new Date(v).toISOString();
    const s = String(v);
    const safe = typeof v === "string" && /^[=+\-@]/.test(s) ? `'${s}` : s;
    return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return [TRADE_COLS.join(","), ...trades.map((t) => TRADE_COLS.map((k) => cell(k, t[k])).join(","))].join("\n");
}

export interface TradeFilter { side: "all" | "long" | "short"; result: "all" | "win" | "loss"; exit: string; session: string }
export const NO_FILTER: TradeFilter = { side: "all", result: "all", exit: "all", session: "all" };
export const filterTrades = (ts: Trade[], f: TradeFilter): Trade[] => ts.filter((t) =>
  (f.side === "all" || t.side === f.side) && (f.result === "all" || (f.result === "win" ? t.net_pnl > 0 : t.net_pnl <= 0)) && (f.exit === "all" || t.exit_reason === f.exit) && (f.session === "all" || t.session === f.session));

/** Results are comparable only if they were simulated on the same candles, execution assumptions, symbol and timeframe. */
export const comparable = (rs: RunResult[]): boolean => rs.length > 1 && rs.every((r) => r.data.hash === rs[0].data.hash && r.symbol === rs[0].symbol && r.interval === rs[0].interval && JSON.stringify(r.config) === JSON.stringify(rs[0].config));
