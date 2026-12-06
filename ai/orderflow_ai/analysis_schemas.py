"""Phase 3 contracts: analyst reports, research theses, trader proposal, run result. Frozen, unknown fields rejected.

Everything here is an OPINION about one snapshot, never an approval: there is deliberately no field for position size, leverage, account risk,
order type or probability of success, and `extra="forbid"` means a model response carrying one is rejected, not ignored.
"""
from __future__ import annotations

from typing import Annotated, Literal, get_args

from pydantic import Field, StringConstraints, model_validator

from orderflow_ai.schemas import PosNum, Strict, Timeframe
from orderflow_ai.snapshot import UTC

Text = Annotated[str, StringConstraints(min_length=1, max_length=400)]
Claim = Annotated[str, StringConstraints(min_length=1, max_length=240)]
Summary = Annotated[str, StringConstraints(min_length=1, max_length=600)]
AgentName = Literal["trend", "structure", "orderflow", "momentum", "bull", "bear", "trader"]
Bias = Literal["bullish", "bearish", "neutral"]
DISCLAIMER = "Analyst and trader outputs are opinions about one snapshot, not trade approvals. No sizing, risk check or order exists in this phase."


class Evidence(Strict):
    claim: Claim
    source: Annotated[str, StringConstraints(min_length=1, max_length=40)]  # id from the packet's `source_ids`; checked against the snapshot in code


class Quality(Strict):
    level: Literal["good", "degraded", "poor"]
    issues: tuple[Text, ...] = Field(default=(), max_length=5)


# ---------- A: higher-timeframe trend ----------
class TrendReport(Strict):
    direction: Bias
    trend_strength: Literal["weak", "moderate", "strong", "unknown"]
    timeframe_alignment: Literal["aligned", "mixed", "conflicting", "unknown"]
    supporting_evidence: tuple[Evidence, ...] = Field(max_length=5)
    contradicting_evidence: tuple[Evidence, ...] = Field(max_length=5)
    data_quality: Quality
    reasoning_summary: Summary


# ---------- B: market structure ----------
class StructureEvent(Strict):
    kind: Literal["BOS", "CHOCH"]
    direction: Literal["bullish", "bearish"]
    timeframe: Timeframe
    level: PosNum
    candle_open_time: UTC  # the CONFIRMED candle that broke the level; checked against the snapshot (no future / forming candle)


class Zone(Strict):
    kind: Literal["support", "resistance"]
    timeframe: Timeframe
    low: PosNum
    high: PosNum

    @model_validator(mode="after")
    def _ordered(self) -> Zone:
        if self.low > self.high:
            raise ValueError("zone low must not exceed high")
        return self


class StructureReport(Strict):
    structure_bias: Literal["bullish", "bearish", "neutral", "insufficient_data"]
    market_condition: Literal["trending", "ranging", "unclear"]
    events: tuple[StructureEvent, ...] = Field(default=(), max_length=4)
    zones: tuple[Zone, ...] = Field(default=(), max_length=6)
    invalidation_levels: tuple[PosNum, ...] = Field(default=(), max_length=3)
    supporting_evidence: tuple[Evidence, ...] = Field(max_length=5)
    contradicting_evidence: tuple[Evidence, ...] = Field(max_length=5)
    data_quality: Quality
    reasoning_summary: Summary


# ---------- C: orderflow ----------
class OrderflowReport(Strict):
    directional_bias: Literal["bullish", "bearish", "neutral", "insufficient_data"]
    reliable_evidence: tuple[Evidence, ...] = Field(max_length=5)  # may cite verified footprint, live book, funding, liquidations, prices only
    incomplete_evidence: tuple[Evidence, ...] = Field(default=(), max_length=4)  # coverage == incomplete: labelled, never confirmed volume
    unverified_evidence: tuple[Evidence, ...] = Field(default=(), max_length=4)  # coverage == unverified: never supports a direction
    missing_data: tuple[Text, ...] = Field(max_length=8)
    data_quality: Quality
    reasoning_summary: Summary


# ---------- D: momentum / volatility ----------
class MomentumReport(Strict):
    momentum: Literal["bullish", "bearish", "neutral", "insufficient_data"]
    volatility_regime: Literal["low", "normal", "high", "unknown"]
    overextension: Literal["none", "stretched_up", "stretched_down", "unknown"]
    indicators_unavailable: tuple[Text, ...] = Field(default=(), max_length=6)  # e.g. RSI, EMA, ADX, ATR: the snapshot carries none
    supporting_evidence: tuple[Evidence, ...] = Field(max_length=5)
    contradicting_evidence: tuple[Evidence, ...] = Field(max_length=5)
    data_quality: Quality
    reasoning_summary: Summary


# ---------- E / F: independent researchers ----------
class Thesis(Strict):
    side: Literal["bull", "bear"]
    thesis: Summary
    conviction: Literal["low", "moderate", "high"]  # ordinal opinion, NOT a probability
    evidence: tuple[Evidence, ...] = Field(max_length=5)
    required_conditions: tuple[Text, ...] = Field(max_length=4)  # what must hold for a LONG (bull) / SHORT (bear) setup
    invalidation_conditions: tuple[Text, ...] = Field(min_length=1, max_length=4)
    opposing_evidence_challenged: tuple[Text, ...] = Field(max_length=4)
    missing_or_unreliable_data: tuple[Text, ...] = Field(min_length=1, max_length=6)
    data_quality: Quality


class DebateSynthesis(Strict):
    """Built in code from the two theses (no extra model call, no recursion)."""
    bull_conviction: Literal["low", "moderate", "high"]
    bear_conviction: Literal["low", "moderate", "high"]
    stronger_side: Literal["bull", "bear", "balanced"]
    disagreements: tuple[Text, ...]
    shared_limitations: tuple[Text, ...]


# ---------- G: trader ----------
class TraderProposal(Strict):
    decision: Literal["LONG", "SHORT", "NO_TRADE"]
    entry_low: PosNum | None = None
    entry_high: PosNum | None = None
    stop_loss: PosNum | None = None
    take_profits: tuple[PosNum, ...] = Field(default=(), max_length=3)
    setup_expiry_minutes: int | None = Field(default=None, ge=1, le=1440)
    rationale: Summary
    supporting_evidence: tuple[Evidence, ...] = Field(max_length=6)
    contradicting_evidence: tuple[Evidence, ...] = Field(max_length=6)
    bull_bear_disagreement: Summary
    missing_data_and_limitations: tuple[Text, ...] = Field(min_length=1, max_length=8)
    no_trade_reason: Text | None = None

    @model_validator(mode="after")
    def _shape(self) -> TraderProposal:
        levels = (self.entry_low, self.entry_high, self.stop_loss, *self.take_profits)
        if self.decision == "NO_TRADE":
            if any(v is not None for v in levels) or self.setup_expiry_minutes is not None or not self.no_trade_reason:
                raise ValueError("NO_TRADE: no price levels or expiry, and an explicit no_trade_reason")
            return self
        if self.no_trade_reason or self.entry_low is None or self.entry_high is None or self.stop_loss is None or not self.take_profits \
                or self.setup_expiry_minutes is None or not self.supporting_evidence:
            raise ValueError("LONG/SHORT needs entry zone, stop, >=1 target, expiry and supporting evidence, and no no_trade_reason")
        if self.entry_low > self.entry_high:
            raise ValueError("entry_low must not exceed entry_high")
        long = self.decision == "LONG"
        ok = (self.stop_loss < self.entry_low and all(t > self.entry_high for t in self.take_profits)) if long else \
             (self.stop_loss > self.entry_high and all(t < self.entry_low for t in self.take_profits))
        if not ok:
            raise ValueError("stop/entry/target geometry is invalid for the direction")
        return self


# ---------- run bookkeeping ----------
class AgentExecution(Strict):
    agent: AgentName
    status: Literal["ok", "failed", "skipped", "not_run"]
    snapshot_id: str
    schema_version: Literal["2"]
    decision_time: UTC
    model_id: str | None = None
    input_tokens: int | None = None
    output_tokens: int | None = None
    latency_ms: int | None = None
    error_code: str | None = None
    error_detail: Annotated[str, StringConstraints(max_length=300)] | None = None  # sanitised; never a prompt, credential or raw SDK text


class TimeframeQuality(Strict):
    timeframe: Timeframe
    candles_available: bool
    candle_count: int
    candles_complete: bool
    candles_stale: bool
    footprint_verified: int
    footprint_incomplete: int
    footprint_unverified: int
    footprint_id_gaps: int | None
    footprint_missing_buckets: int


class SnapshotQuality(Strict):
    timeframes: tuple[TimeframeQuality, ...]
    last_price_available: bool
    order_book_available: bool
    liquidations_available: bool
    feed_ok: bool | None
    snapshot_errors: tuple[str, ...]
    notes: tuple[str, ...]


class AnalysisResult(Strict):
    analysis_run_id: str
    snapshot_id: str
    schema_version: Literal["2"]
    decision_time: UTC
    created_at: UTC
    status: Literal["COMPLETE", "WAIT"]  # WAIT: nothing actionable; see wait_reasons
    wait_reasons: tuple[str, ...] = ()
    data_quality: SnapshotQuality
    trend: TrendReport | None = None
    structure: StructureReport | None = None
    orderflow: OrderflowReport | None = None
    momentum: MomentumReport | None = None
    bull: Thesis | None = None
    bear: Thesis | None = None
    debate: DebateSynthesis | None = None
    trader: TraderProposal | None = None  # the ONLY actionable opinion; None whenever status is WAIT
    withheld_trader_proposal_audit_only: TraderProposal | None = None  # AUDIT ONLY: a proposal blocked by the directional gate. Never a decision.
    executions: tuple[AgentExecution, ...]
    model_id: str | None = None
    model_calls: int = Field(ge=0, le=7)
    total_input_tokens: int | None = None
    total_output_tokens: int | None = None
    total_latency_ms: int = Field(ge=0)
    limitations: tuple[str, ...]
    disclaimer: str = DISCLAIMER

    @model_validator(mode="after")
    def _consistent(self) -> AnalysisResult:
        if any(e.snapshot_id != self.snapshot_id or e.decision_time != self.decision_time for e in self.executions):
            raise ValueError("every agent must reference the run's snapshot_id and decision_time")
        if self.disclaimer != DISCLAIMER:
            raise ValueError("disclaimer is fixed")
        if self.status == "WAIT" and (self.trader is not None or not self.wait_reasons):
            raise ValueError("WAIT: no trader proposal and at least one reason")
        if self.status == "COMPLETE" and (self.trader is None or self.wait_reasons or any(e.status in ("failed", "not_run") for e in self.executions)):
            raise ValueError("COMPLETE needs a trader proposal and no failed or unrun agent")
        if self.status == "COMPLETE" and (sorted(e.agent for e in self.executions) != sorted(get_args(AgentName)) or any(e.status != "ok" for e in self.executions)):
            raise ValueError("COMPLETE needs exactly one 'ok' execution record per agent role")
        if self.status == "COMPLETE" and self.withheld_trader_proposal_audit_only is not None:
            raise ValueError("COMPLETE cannot carry a withheld proposal")
        return self
