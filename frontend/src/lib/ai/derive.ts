/** Pure helpers over a stored AnalysisResult: nothing is invented, derived values are labelled as derived by the caller. */
import type { AgentExecution, AgentName, AnalysisResult, TraderProposal } from "./types";

export type Decision = "LONG" | "SHORT" | "WAIT";
const finite = (v: number | null | undefined): v is number => typeof v === "number" && Number.isFinite(v);
/** WAIT status and a NO_TRADE proposal are both "WAIT" for display; a withheld (gate-blocked) proposal is never a decision.
 *  Fail-closed: a LONG/SHORT whose entry zone, stop loss or targets are absent or non-finite is not actionable, so it is shown as WAIT rather than as a direction without levels. */
export const decisionOf = (r: AnalysisResult): Decision => {
  const t = r.trader;
  if (r.status !== "COMPLETE" || !t || t.decision === "NO_TRADE") return "WAIT";
  return levelsCoherent(t) ? t.decision : "WAIT";
};
/** LONG: stop < entry zone < every target; SHORT: the mirror. Anything absent, non-finite or inverted is not a tradable setup. */
export function levelsCoherent(t: TraderProposal): boolean {
  const { entry_low: lo, entry_high: hi, stop_loss: sl, take_profits: tps } = t;
  if (!finite(lo) || !finite(hi) || !finite(sl) || !tps.length || !tps.every(finite) || lo > hi) return false;
  return t.decision === "LONG" ? sl < lo && tps.every((x) => x > hi) : t.decision === "SHORT" ? sl > hi && tps.every((x) => x < lo) : false;
}

/** Derived client-side from the returned levels (the service has no risk/reward field): risk = |entry mid − stop|, reward = |target − entry mid|. */
export function riskReward(t: TraderProposal | null): { risk: number; rewards: { tp: number; reward: number; rr: number }[] } | null {
  if (!t || !levelsCoherent(t)) return null;
  const mid = (t.entry_low! + t.entry_high!) / 2, risk = Math.abs(mid - t.stop_loss!);
  if (!(risk > 0)) return null;
  return { risk, rewards: t.take_profits.map((tp) => ({ tp, reward: Math.abs(tp - mid), rr: Math.abs(tp - mid) / risk })) };
}

export interface RunSummary { id: string; createdAt: string; status: AnalysisResult["status"]; decision: Decision; modelId: string | null; calls: number; tokensIn: number | null; tokensOut: number | null; snapshotId: string }
export const summarize = (r: AnalysisResult): RunSummary => ({ id: r.analysis_run_id, createdAt: r.created_at, status: r.status, decision: decisionOf(r), modelId: r.model_id, calls: r.model_calls,
  tokensIn: r.total_input_tokens, tokensOut: r.total_output_tokens, snapshotId: r.snapshot_id });

// ---------- workflow ----------
export type NodeId = "snapshot" | AgentName | "debate" | "final";
export type NodeState = "completed" | "failed" | "blocked" | "skipped" | "pending";
export interface WfNode { id: NodeId; label: string; role: string; column: number; deps: NodeId[]; state: NodeState; execution?: AgentExecution; note?: string }

const ANALYSTS: AgentName[] = ["trend", "structure", "orderflow", "momentum"];
const LABEL: Record<NodeId, [string, string]> = {
  snapshot: ["Market Snapshot", "one frozen snapshot read by every agent"], trend: ["Trend Analyst", "higher-timeframe trend"], structure: ["Structure Analyst", "BOS / CHOCH, zones"],
  orderflow: ["Orderflow Analyst", "footprint, book, funding, liquidations"], momentum: ["Momentum Analyst", "momentum / volatility"], bull: ["Bull Researcher", "strongest LONG case"],
  bear: ["Bear Researcher", "strongest SHORT case"], debate: ["Debate", "code only: no model call"], trader: ["Trader", "proposal, then code-side gates"], final: ["Final Decision", "LONG / SHORT / WAIT"],
};
const DEPS: Record<NodeId, NodeId[]> = { snapshot: [], trend: ["snapshot"], structure: ["snapshot"], orderflow: ["snapshot"], momentum: ["snapshot"], bull: ANALYSTS, bear: ANALYSTS, debate: ["bull", "bear"], trader: ["bull", "bear", "debate"], final: ["trader"] };
const COLUMN: Record<NodeId, number> = { snapshot: 0, trend: 1, structure: 1, orderflow: 1, momentum: 1, bull: 2, bear: 2, debate: 3, trader: 4, final: 5 };

/** Node states of a FINISHED run (no live progress exists): "ok" -> completed, "failed" -> failed, "not_run" -> blocked (an earlier stage did not complete).
 *  Without a result every node is "pending": nothing is ever shown as running. */
export function workflowNodes(r: AnalysisResult | null): WfNode[] {
  const ex = new Map(r?.executions.map((e) => [e.agent, e]));
  return (Object.keys(LABEL) as NodeId[]).map((id) => {
    const base = { id, label: LABEL[id][0], role: LABEL[id][1], column: COLUMN[id], deps: DEPS[id] };
    if (!r) return { ...base, state: "pending" as const };
    if (id === "snapshot") return { ...base, state: "completed" as const, note: `snapshot_id ${r.snapshot_id}` };
    if (id === "debate") return { ...base, state: r.debate ? "completed" as const : "blocked" as const, note: r.debate ? "computed in code from both theses" : "needs both researcher theses" };
    if (id === "final") return { ...base, state: r.status === "COMPLETE" ? "completed" as const : "blocked" as const, note: r.status === "COMPLETE" ? "all gates passed" : "WAIT: see reasons" };
    const e = ex.get(id);
    const state: NodeState = !e ? "pending" : e.status === "ok" ? "completed" : e.status === "failed" ? "failed" : e.status === "skipped" ? "skipped" : "blocked";
    return { ...base, state, execution: e, note: e?.error_code === "DIRECTIONAL_GATE" ? "proposal withheld by the directional gate" : e?.error_code ?? undefined };
  });
}
