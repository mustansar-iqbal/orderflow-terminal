from __future__ import annotations

from typing import Any

import pytest
from pydantic import ValidationError

from orderflow_ai.schemas import (INTERVAL_MS, AnalysisRecord, Confidence, Decision, Direction, FreshnessEntry, Metric, RejectionReason,
                                  ReviewChecks, ReviewVerdict, TimeframeAlignment, TimeframeView, TradeProposal)

T0 = 1_800_000_000_000 - 1_800_000_000_000 % INTERVAL_MS["4h"]  # 4h-aligned instant
DECISION_TS = T0 + INTERVAL_MS["4h"]  # every candle opened at/before T0 + 4h - interval is closed by now


def view(tf: str = "1h", bias: str = "bullish", **kw: Any) -> TimeframeView:
    return TimeframeView(timeframe=tf, status="ok", bias=bias, last_closed_open_ms=DECISION_TS - INTERVAL_MS[tf], **kw)


def proposal(**kw: Any) -> TradeProposal:
    return TradeProposal(**{"direction": Direction.LONG, "entry": 100.0, "stop_loss": 98.0, "take_profit": 105.0, "invalidation": "close below 98", **kw})


def record(**kw: Any) -> AnalysisRecord:
    base: dict[str, Any] = dict(
        id="a1", decision_ts_ms=DECISION_TS, created_at_ms=DECISION_TS + 5, decision=Decision.APPROVE, proposal=proposal(),
        review=ReviewVerdict(decision=Decision.APPROVE, checks=ReviewChecks(**dict.fromkeys(ReviewChecks.model_fields, True))),
        data_freshness={"price": FreshnessEntry(as_of_ms=DECISION_TS - 500, age_ms=500, max_age_ms=5000, stale=False)},
        alignment=TimeframeAlignment(views=[view("1h"), view("4h")], aligned=True, summary="1h and 4h bullish"),
        confidence=Confidence(value=0.6, explanation="two timeframes agree, order flow supportive"), evidence=["kline:1h:123"])
    return AnalysisRecord(**{**base, **kw})


def test_valid_approve_record_and_risk_reward() -> None:
    assert record().proposal is not None and record().proposal.risk_reward == pytest.approx(2.5)


def test_missing_metric_needs_reason_and_is_never_zero() -> None:
    with pytest.raises(ValidationError):
        Metric(value=None, source="terminal")
    m = Metric(value=None, source="terminal", reason_missing="OI endpoint not available")
    assert m.value is None  # not 0
    with pytest.raises(ValidationError):
        Metric(value=1.0, source="terminal")  # value without point-in-time stamp
    with pytest.raises(ValidationError):
        Metric(value=float("nan"), source="x", as_of_ms=1)


def test_unknown_or_old_age_must_be_stale() -> None:
    with pytest.raises(ValidationError):
        FreshnessEntry(as_of_ms=None, age_ms=None, max_age_ms=5000, stale=False)
    with pytest.raises(ValidationError):
        FreshnessEntry(as_of_ms=1, age_ms=9000, max_age_ms=5000, stale=False)
    assert FreshnessEntry(as_of_ms=None, age_ms=None, max_age_ms=5000, stale=True).stale


@pytest.mark.parametrize("kw", [{"stop_loss": 101.0}, {"take_profit": 99.0}, {"entry": 0.0}, {"direction": Direction.SHORT}])
def test_bad_proposal_geometry_rejected(kw: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        proposal(**kw)


def test_short_geometry() -> None:
    p = proposal(direction=Direction.SHORT, entry=100.0, stop_loss=102.0, take_profit=96.0)
    assert p.risk_reward == pytest.approx(2.0)


def test_unavailable_timeframe_cannot_carry_a_bias() -> None:
    with pytest.raises(ValidationError):
        TimeframeView(timeframe="1m", status="unavailable", bias="bullish", reason="no data")
    with pytest.raises(ValidationError):
        TimeframeView(timeframe="1m", status="unavailable")  # reason missing
    assert TimeframeView(timeframe="1m", status="unavailable", reason="footprint coverage none").bias is None


def test_alignment_must_match_biases() -> None:
    with pytest.raises(ValidationError):
        TimeframeAlignment(views=[view("1h"), view("4h", "bearish")], aligned=True, summary="x")
    with pytest.raises(ValidationError):
        TimeframeAlignment(views=[view("1h")], aligned=True, summary="x")  # one timeframe cannot be "aligned"
    assert TimeframeAlignment(views=[view("1h")], aligned=None, summary="x").aligned is None


def test_no_lookahead_forming_candle_rejected() -> None:
    forming = TimeframeView(timeframe="1h", status="ok", bias="bullish", last_closed_open_ms=DECISION_TS - INTERVAL_MS["1h"] + 1)
    with pytest.raises(ValidationError, match="still forming"):
        record(alignment=TimeframeAlignment(views=[forming], aligned=None, summary="x"))


@pytest.mark.parametrize("kw", [
    {"proposal": None},
    {"review": None},
    {"review": ReviewVerdict(decision=Decision.APPROVE, checks=ReviewChecks(**{**dict.fromkeys(ReviewChecks.model_fields, True), "stop_loss": None}))},
    {"review": ReviewVerdict(decision=Decision.REJECT, checks=ReviewChecks(**dict.fromkeys(ReviewChecks.model_fields, True)))},
    {"rejection_reasons": [RejectionReason(code="LOW_RR", detail="risk reward too low")]},
    {"data_freshness": {"price": FreshnessEntry(as_of_ms=None, age_ms=None, max_age_ms=5000, stale=True)}},
    {"data_freshness": {}},
    {"evidence": []},
])
def test_approve_requires_everything(kw: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        record(**kw)


def test_reject_and_no_trade_need_reasons() -> None:
    for d in (Decision.REJECT, Decision.NO_TRADE):
        with pytest.raises(ValidationError):
            record(decision=d, proposal=None, review=None)
        r = record(decision=d, proposal=None, review=None, rejection_reasons=[RejectionReason(code="STALE_DATA", detail="price feed older than 5s")])
        assert r.decision is d
    assert Decision.NO_TRADE.value == "NO TRADE"


def test_extra_fields_and_mutation_rejected() -> None:
    with pytest.raises(ValidationError):
        proposal(leverage=10)
    with pytest.raises(ValidationError):
        record().decision = Decision.REJECT  # type: ignore[misc]
