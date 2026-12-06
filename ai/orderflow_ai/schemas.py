"""Structured contracts for every AI analysis. Models are frozen and reject unknown fields.

Rules enforced here (not left to prompts):
* missing / stale data is explicit (`None` + reason, `stale=True`); nothing defaults to 0;
* a decision can only use candles that were CLOSED at `decision_ts_ms` (no look-ahead);
* APPROVE needs a valid proposal, a fully-passing independent review, fresh data and no rejection reasons;
* REJECT / NO TRADE must say why.
"""
from __future__ import annotations

from enum import Enum
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

Num = Annotated[float, Field(allow_inf_nan=False)]
PosNum = Annotated[float, Field(gt=0, allow_inf_nan=False)]
Timeframe = Literal["1m", "2m", "3m", "5m", "15m", "1h", "4h"]
INTERVAL_MS: dict[str, int] = {"1m": 60_000, "2m": 120_000, "3m": 180_000, "5m": 300_000, "15m": 900_000, "1h": 3_600_000, "4h": 14_400_000}


class Strict(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")


class Decision(str, Enum):
    APPROVE = "APPROVE"
    REJECT = "REJECT"
    NO_TRADE = "NO TRADE"


class Direction(str, Enum):
    LONG = "LONG"
    SHORT = "SHORT"


# ---------- data points & freshness ----------
class Metric(Strict):
    """One market-data value. `value=None` means UNAVAILABLE (never 0) and requires a reason."""
    value: Num | None
    source: str
    as_of_ms: int | None = None
    age_ms: int | None = Field(default=None, ge=0)
    reason_missing: str | None = None

    @model_validator(mode="after")
    def _missing_is_explicit(self) -> Metric:
        if self.value is None and not self.reason_missing:
            raise ValueError("unavailable metric needs reason_missing (missing data is never treated as zero)")
        if self.value is not None and self.as_of_ms is None:
            raise ValueError("a metric with a value needs as_of_ms (point-in-time provenance)")
        return self


class FreshnessEntry(Strict):
    as_of_ms: int | None
    age_ms: int | None = Field(ge=0)
    max_age_ms: int = Field(gt=0)
    stale: bool

    @model_validator(mode="after")
    def _unknown_age_is_stale(self) -> FreshnessEntry:
        must_be_stale = self.age_ms is None or self.age_ms > self.max_age_ms
        if must_be_stale and not self.stale:
            raise ValueError("unknown or over-limit age must be flagged stale")
        return self


# ---------- multi-timeframe alignment ----------
class TimeframeView(Strict):
    timeframe: Timeframe
    status: Literal["ok", "partial", "unavailable"]
    bias: Literal["bullish", "bearish", "neutral"] | None = None
    last_closed_open_ms: int | None = None  # open time of the newest CLOSED candle used
    reason: str | None = None

    @model_validator(mode="after")
    def _unavailable_is_explicit(self) -> TimeframeView:
        if self.status == "unavailable":
            if self.bias is not None or self.last_closed_open_ms is not None or not self.reason:
                raise ValueError("unavailable timeframe: no bias, no candle, and a reason is required")
        elif self.bias is None or self.last_closed_open_ms is None:
            raise ValueError("ok/partial timeframe needs bias and last_closed_open_ms")
        if self.status == "partial" and not self.reason:
            raise ValueError("partial timeframe needs a reason")
        return self


class TimeframeAlignment(Strict):
    views: list[TimeframeView]
    aligned: bool | None  # None = fewer than two usable timeframes, alignment cannot be judged
    summary: str

    @model_validator(mode="after")
    def _consistent(self) -> TimeframeAlignment:
        tfs = [v.timeframe for v in self.views]
        if len(tfs) != len(set(tfs)):
            raise ValueError("duplicate timeframe")
        usable = [v for v in self.views if v.status != "unavailable"]
        if len(usable) < 2:
            if self.aligned is not None:
                raise ValueError("alignment needs at least two usable timeframes")
        elif self.aligned != (len({v.bias for v in usable}) == 1):
            raise ValueError("`aligned` contradicts the timeframe biases")
        return self


# ---------- proposal, review, reasons ----------
class TradeProposal(Strict):
    direction: Direction
    entry: PosNum
    stop_loss: PosNum
    take_profit: PosNum
    invalidation: str = Field(min_length=5)

    @model_validator(mode="after")
    def _geometry(self) -> TradeProposal:
        ok = (self.stop_loss < self.entry < self.take_profit) if self.direction is Direction.LONG else (self.take_profit < self.entry < self.stop_loss)
        if not ok:
            raise ValueError("stop/entry/target geometry is invalid for the direction")
        return self

    @property
    def risk_reward(self) -> float:
        return abs(self.take_profit - self.entry) / abs(self.entry - self.stop_loss)


class ReviewChecks(Strict):
    """Independent re-verification by the Reviewer. None = could not be verified (counts as a failure for APPROVE)."""
    direction: bool | None
    entry: bool | None
    stop_loss: bool | None
    take_profit: bool | None
    risk_reward: bool | None
    invalidation: bool | None
    evidence: bool | None

    def all_pass(self) -> bool:
        return all(v is True for v in self.model_dump().values())


class ReviewVerdict(Strict):
    decision: Decision
    checks: ReviewChecks
    reviewer_model: str | None = None  # filled when providers exist; must differ from the analyst model when possible
    notes: str = ""


class RejectionReason(Strict):
    code: str = Field(pattern=r"^[A-Z][A-Z0-9_]*$")
    detail: str = Field(min_length=3)


class Confidence(Strict):
    value: float = Field(ge=0, le=1, allow_inf_nan=False)
    explanation: str = Field(min_length=10)


# ---------- the stored record ----------
class AnalysisRecord(Strict):
    id: str
    symbol: Literal["BTCUSDT"] = "BTCUSDT"
    execution_mode: Literal["PAPER"] = "PAPER"
    decision_ts_ms: int  # information cut-off: nothing after this instant may be used
    created_at_ms: int
    decision: Decision
    proposal: TradeProposal | None = None
    review: ReviewVerdict | None = None
    data_freshness: dict[str, FreshnessEntry]
    alignment: TimeframeAlignment
    confidence: Confidence
    rejection_reasons: list[RejectionReason] = Field(default_factory=list)
    evidence: list[str] = Field(default_factory=list)  # ids of raw-data items the decision rests on

    @model_validator(mode="after")
    def _invariants(self) -> AnalysisRecord:
        for v in self.alignment.views:  # no look-ahead: the candle must have CLOSED at or before the decision instant
            if v.last_closed_open_ms is not None and v.last_closed_open_ms + INTERVAL_MS[v.timeframe] > self.decision_ts_ms:
                raise ValueError(f"{v.timeframe} candle {v.last_closed_open_ms} was still forming at decision time")
        if self.decision is Decision.APPROVE:
            problems = []
            if self.proposal is None:
                problems.append("proposal")
            if self.review is None or self.review.decision is not Decision.APPROVE or not self.review.checks.all_pass():
                problems.append("fully passing independent review")
            if self.rejection_reasons:
                problems.append("no rejection reasons")
            if not self.data_freshness or any(f.stale for f in self.data_freshness.values()):
                problems.append("fresh data")
            if not any(v.status == "ok" for v in self.alignment.views):
                problems.append("one fully available timeframe")
            if not self.evidence:
                problems.append("evidence ids")
            if problems:
                raise ValueError("APPROVE requires: " + ", ".join(problems))
        elif not self.rejection_reasons:
            raise ValueError(f"{self.decision.value} requires at least one rejection reason")
        return self


# ---------- service status ----------
class ProviderStatus(Strict):
    provider: Literal["bedrock"]
    state: Literal["disabled", "configured", "not_configured"]  # "configured" = settings present; AWS access is NOT verified
    detail: str


class Health(Strict):
    status: Literal["ok"]
    service: str
    execution_mode: Literal["PAPER"]
    symbol: Literal["BTCUSDT"]
    provider: ProviderStatus
    server_ms: int
