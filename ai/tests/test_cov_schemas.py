"""Validator branches of the data models (snapshot, analysis schemas, review record, provider errors, config). Offline; no I/O."""
from __future__ import annotations

from datetime import timedelta
from typing import Any

import pytest
from pydantic import ValidationError

from orderflow_ai import evidence as evd
from orderflow_ai.analysis_schemas import AnalysisResult, TraderProposal, Zone
from orderflow_ai.config import Settings
from orderflow_ai.providers.exceptions import InvalidResponseError
from orderflow_ai.schemas import INTERVAL_MS, TimeframeAlignment, TimeframeView
from orderflow_ai.snapshot import (Candle, CandleSeries, Datum, FootprintSeries, LiquidationBlock, MarketSnapshot, OrderBook, TimeframeData,
                                   ms_to_utc)
from tests.analysis_helpers import LONG, Scripted, default_reply, run, snap_with
from tests.fake_terminal import NOW
from tests.test_collector import collect
from tests.test_schemas import DECISION_TS, record, view

T0 = ms_to_utc(NOW - NOW % 60_000 - 60_000)


def candle(offset_min: int = 0, **kw: Any) -> Candle:
    open_time = T0 + timedelta(minutes=offset_min)
    base: dict[str, Any] = dict(open_time=open_time, close_time=open_time + timedelta(minutes=1), open=10.0, high=12.0, low=9.0, close=11.0,
                                volume=1.0, taker_buy_base_volume=0.5)
    return Candle(**{**base, **kw})


# ---------- snapshot.py ----------
def test_available_datum_needs_a_value_and_no_reason() -> None:
    with pytest.raises(ValidationError, match="available item needs a value"):
        Datum(value=None, available=True)
    with pytest.raises(ValidationError, match="available item needs a value"):
        Datum(value=1.0, available=True, reason="should not be here")


def test_unavailable_datum_needs_a_reason_and_no_value() -> None:
    with pytest.raises(ValidationError, match="unavailable item must have no value"):
        Datum(value=1.0, available=False, reason="gone")
    with pytest.raises(ValidationError, match="unavailable item must have no value"):
        Datum(value=None, available=False)
    with pytest.raises(ValidationError, match="unavailable item must have no value"):
        OrderBook(available=False)


def test_candle_with_inconsistent_ohlc_is_rejected() -> None:
    with pytest.raises(ValidationError, match="inconsistent OHLC"):
        candle(high=10.5)  # high below the close


def test_unavailable_candle_series_cannot_carry_candles_or_omit_the_reason() -> None:
    with pytest.raises(ValidationError, match="unavailable candle series"):
        CandleSeries(timeframe="1m", available=False, requested=1, reason="down", candles=(candle(),))
    with pytest.raises(ValidationError, match="unavailable candle series"):
        CandleSeries(timeframe="1m", available=False, requested=1)


def test_candles_must_ascend_strictly_and_match_the_timeframe_length() -> None:
    with pytest.raises(ValidationError, match="strictly ascending"):
        CandleSeries(timeframe="1m", available=True, requested=2, candles=(candle(1), candle(0)))
    with pytest.raises(ValidationError, match="strictly ascending"):
        CandleSeries(timeframe="1m", available=True, requested=2, candles=(candle(0), candle(0)))
    with pytest.raises(ValidationError, match="does not match timeframe"):
        CandleSeries(timeframe="5m", available=True, requested=1, candles=(candle(0),))


def test_unavailable_footprint_needs_a_reason_and_no_candles() -> None:
    with pytest.raises(ValidationError, match="unavailable footprint"):
        FootprintSeries(timeframe="1m", available=False)


def test_unavailable_liquidations_need_a_reason() -> None:
    with pytest.raises(ValidationError, match="unavailable liquidations"):
        LiquidationBlock(available=False, lookback_minutes=60)


def _snapshot_dict(**over: Any) -> dict[str, Any]:
    return {**collect().model_dump(), **over}


def test_snapshot_requires_ordered_collection_times() -> None:
    snap = collect()
    with pytest.raises(ValidationError, match="decision_time <= collection_started"):
        MarketSnapshot.model_validate(_snapshot_dict(collection_started=snap.decision_time - timedelta(seconds=1)))
    with pytest.raises(ValidationError, match="decision_time <= collection_started"):
        MarketSnapshot.model_validate(_snapshot_dict(collection_completed=snap.collection_started - timedelta(seconds=1)))


def test_snapshot_rejects_a_duplicated_timeframe() -> None:
    snap = collect()
    with pytest.raises(ValidationError, match="duplicate timeframe"):
        MarketSnapshot.model_validate(_snapshot_dict(timeframes=(snap.timeframes[0], snap.timeframes[0])))


def test_snapshot_rejects_timeframe_data_filed_under_another_timeframe() -> None:
    snap = collect()
    first, second = snap.timeframes[0], snap.timeframes[1]
    swapped = TimeframeData.model_construct(timeframe=first.timeframe, candles=second.candles, footprint=first.footprint)
    with pytest.raises(ValidationError, match="timeframe mismatch"):
        MarketSnapshot.model_validate(_snapshot_dict(timeframes=(swapped, *snap.timeframes[1:])))
    swapped = TimeframeData.model_construct(timeframe=first.timeframe, candles=first.candles, footprint=second.footprint)
    with pytest.raises(ValidationError, match="timeframe mismatch"):
        MarketSnapshot.model_validate(_snapshot_dict(timeframes=(swapped, *snap.timeframes[1:])))


# ---------- schemas.py (review record) ----------
def test_ok_or_partial_timeframe_needs_bias_and_candle_and_partial_needs_a_reason() -> None:
    with pytest.raises(ValidationError, match="needs bias and last_closed_open_ms"):
        TimeframeView(timeframe="1h", status="ok", last_closed_open_ms=1)
    with pytest.raises(ValidationError, match="needs bias and last_closed_open_ms"):
        TimeframeView(timeframe="1h", status="partial", bias="bullish", reason="short history")
    with pytest.raises(ValidationError, match="partial timeframe needs a reason"):
        TimeframeView(timeframe="1h", status="partial", bias="bullish", last_closed_open_ms=1)


def test_alignment_rejects_duplicate_timeframes() -> None:
    with pytest.raises(ValidationError, match="duplicate timeframe"):
        TimeframeAlignment(views=[view("1h"), view("1h")], aligned=True, summary="x")


def test_approve_needs_at_least_one_fully_available_timeframe() -> None:
    partial = [TimeframeView(timeframe=tf, status="partial", bias="bullish", last_closed_open_ms=DECISION_TS - INTERVAL_MS[tf], reason="short history")
               for tf in ("1h", "4h")]
    with pytest.raises(ValidationError, match="one fully available timeframe"):
        record(alignment=TimeframeAlignment(views=partial, aligned=True, summary="both partial"))


# ---------- analysis_schemas.py ----------
def test_zone_low_must_not_exceed_high() -> None:
    assert Zone(kind="support", timeframe="1h", low=1.0, high=1.0).low == 1.0
    with pytest.raises(ValidationError, match="zone low must not exceed high"):
        Zone(kind="support", timeframe="1h", low=2.0, high=1.0)


def test_trade_entry_zone_must_be_ordered() -> None:
    digest = evd.digest_packet(snap_with())
    base = {**default_reply("trader", digest), **LONG}
    assert TraderProposal.model_validate(base).decision == "LONG"
    with pytest.raises(ValidationError, match="entry_low must not exceed entry_high"):
        TraderProposal.model_validate({**base, "entry_low": 60010.0, "entry_high": 60000.0})


@pytest.fixture(scope="module")
def complete_result() -> dict[str, Any]:
    res = run(snap_with(), Scripted())
    assert res.status == "COMPLETE"
    return res.model_dump()


def test_result_executions_must_share_the_run_snapshot_id(complete_result: dict[str, Any]) -> None:
    executions = [{**e, "snapshot_id": "another-snapshot"} for e in complete_result["executions"]]
    with pytest.raises(ValidationError, match="snapshot_id and decision_time"):
        AnalysisResult.model_validate({**complete_result, "executions": executions})


def test_result_disclaimer_is_fixed(complete_result: dict[str, Any]) -> None:
    with pytest.raises(ValidationError, match="disclaimer is fixed"):
        AnalysisResult.model_validate({**complete_result, "disclaimer": "this is financial advice"})


def test_complete_result_needs_a_trader_proposal_and_no_failed_agent(complete_result: dict[str, Any]) -> None:
    with pytest.raises(ValidationError, match="COMPLETE needs a trader proposal"):
        AnalysisResult.model_validate({**complete_result, "trader": None})
    failed = [{**e, "status": "failed"} if i == 0 else e for i, e in enumerate(complete_result["executions"])]
    with pytest.raises(ValidationError, match="COMPLETE needs a trader proposal"):
        AnalysisResult.model_validate({**complete_result, "executions": failed})


def test_complete_result_cannot_carry_a_withheld_proposal(complete_result: dict[str, Any]) -> None:
    with pytest.raises(ValidationError, match="COMPLETE cannot carry a withheld proposal"):
        AnalysisResult.model_validate({**complete_result, "withheld_trader_proposal_audit_only": complete_result["trader"]})


# ---------- providers/exceptions.py ----------
def test_invalid_response_summary_is_empty_without_diagnostics() -> None:
    assert InvalidResponseError().summary == ""
    assert InvalidResponseError({"reason": "no_text_block", "stop_reason": "max_tokens", "block_types": ["reasoningContent"]}).summary == \
        "no_text_block stop=max_tokens blocks=reasoningContent"


# ---------- config.py ----------
@pytest.mark.parametrize("url", ["ftp://terminal", "localhost:8000", ""])
def test_terminal_url_must_be_http_or_https(url: str) -> None:
    with pytest.raises(ValidationError, match="http"):
        Settings(terminal_url=url)
    assert Settings(terminal_url="https://terminal.example/").terminal_url == "https://terminal.example"
