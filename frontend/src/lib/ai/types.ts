/** Wire types of the AI service (ai/orderflow_ai: schemas.py, analysis_schemas.py). Mirrors the Pydantic models field-for-field; nothing here is invented.
 *  Only the fields the UI reads are typed strictly; every optional field is `| null` exactly as the service sends it. */

export interface AiHealth {
  status: "ok"; service: string; execution_mode: "PAPER"; symbol: "BTCUSDT"; server_ms: number;
  /** `configured` = settings present (the service emits it only when AI_BEDROCK_ENABLED is true); AWS access is NOT verified. */
  provider: { provider: "bedrock"; state: "disabled" | "configured" | "not_configured"; detail: string };
}

export type AgentName = "trend" | "structure" | "orderflow" | "momentum" | "bull" | "bear" | "trader";
export type Bias = "bullish" | "bearish" | "neutral";
export interface Evidence { claim: string; source: string }
export interface Quality { level: "good" | "degraded" | "poor"; issues: string[] }

export interface TrendReport { direction: Bias; trend_strength: string; timeframe_alignment: string; supporting_evidence: Evidence[]; contradicting_evidence: Evidence[]; data_quality: Quality; reasoning_summary: string }
export interface StructureReport {
  structure_bias: Bias | "insufficient_data"; market_condition: string; events: { kind: string; direction: string; timeframe: string; level: number; candle_open_time: string }[];
  zones: { kind: string; timeframe: string; low: number; high: number }[]; invalidation_levels: number[];
  supporting_evidence: Evidence[]; contradicting_evidence: Evidence[]; data_quality: Quality; reasoning_summary: string;
}
export interface OrderflowReport {
  directional_bias: Bias | "insufficient_data"; reliable_evidence: Evidence[]; incomplete_evidence: Evidence[]; unverified_evidence: Evidence[];
  missing_data: string[]; data_quality: Quality; reasoning_summary: string;
}
export interface MomentumReport {
  momentum: Bias | "insufficient_data"; volatility_regime: string; overextension: string; indicators_unavailable: string[];
  supporting_evidence: Evidence[]; contradicting_evidence: Evidence[]; data_quality: Quality; reasoning_summary: string;
}
export interface Thesis {
  side: "bull" | "bear"; thesis: string; conviction: "low" | "moderate" | "high"; evidence: Evidence[]; required_conditions: string[];
  invalidation_conditions: string[]; opposing_evidence_challenged: string[]; missing_or_unreliable_data: string[]; data_quality: Quality;
}
export interface DebateSynthesis { bull_conviction: string; bear_conviction: string; stronger_side: "bull" | "bear" | "balanced"; disagreements: string[]; shared_limitations: string[] }
export interface TraderProposal {
  decision: "LONG" | "SHORT" | "NO_TRADE"; entry_low: number | null; entry_high: number | null; stop_loss: number | null; take_profits: number[];
  setup_expiry_minutes: number | null; rationale: string; supporting_evidence: Evidence[]; contradicting_evidence: Evidence[];
  bull_bear_disagreement: string; missing_data_and_limitations: string[]; no_trade_reason: string | null;
}
export interface AgentExecution {
  agent: AgentName; status: "ok" | "failed" | "skipped" | "not_run"; snapshot_id: string; schema_version: "2"; decision_time: string; model_id: string | null;
  input_tokens: number | null; output_tokens: number | null; latency_ms: number | null; error_code: string | null; error_detail: string | null;
}
export interface TimeframeQuality {
  timeframe: string; candles_available: boolean; candle_count: number; candles_complete: boolean; candles_stale: boolean;
  footprint_verified: number; footprint_incomplete: number; footprint_unverified: number; footprint_id_gaps: number | null; footprint_missing_buckets: number;
}
export interface SnapshotQuality {
  timeframes: TimeframeQuality[]; last_price_available: boolean; order_book_available: boolean; liquidations_available: boolean;
  feed_ok: boolean | null; snapshot_errors: string[]; notes: string[];
}
export interface AnalysisResult {
  analysis_run_id: string; snapshot_id: string; schema_version: "2"; decision_time: string; created_at: string;
  status: "COMPLETE" | "WAIT"; wait_reasons: string[]; data_quality: SnapshotQuality;
  trend: TrendReport | null; structure: StructureReport | null; orderflow: OrderflowReport | null; momentum: MomentumReport | null;
  bull: Thesis | null; bear: Thesis | null; debate: DebateSynthesis | null;
  trader: TraderProposal | null; withheld_trader_proposal_audit_only: TraderProposal | null;
  executions: AgentExecution[]; model_id: string | null; model_calls: number; total_input_tokens: number | null; total_output_tokens: number | null;
  total_latency_ms: number; limitations: string[]; disclaimer: string;
}
