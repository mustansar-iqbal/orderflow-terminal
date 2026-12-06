"""Phase 3.15 hardening: guard bypasses found by the independent review, conflict gate, structure level checks, log hygiene. Offline only."""
from __future__ import annotations

import logging
from typing import Any, get_args, get_origin

import pytest

from orderflow_ai.agents import (
    FIELDS,
    MODELS,
    metric_claim_hits,
    unsupported_number_hits,
)
from orderflow_ai.analysis_schemas import AgentName, AnalysisResult
from orderflow_ai.providers.exceptions import ProviderError
from tests.analysis_helpers import LONG, Scripted, run, snap_with
from tests.test_analysis import failed
from tests.test_diagnostics import momentum
from tests.test_safety_fixes import BULLISH, SHORT


def hits(text: str, field: str = "reasoning_summary") -> list:
    return metric_claim_hits(momentum(**{field: text}))


# ---------- A: metric terms and honest unavailable statements ----------
@pytest.mark.parametrize("text", ["POC at the 1h high", "price sits at VAH", "value area low was defended", "volume profile shows a shelf", "a huge iceberg bid below",
                                  "cumulative-delta divergence confirms", "CCI is overbought", "Williams %R is low", "parabolic SAR flipped", "Heikin-Ashi candles are green",
                                  "Fibonacci 61.8 retracement held", "pivot points act as resistance", "stacked imbalances at the low"])
def test_review_unlisted_indicator_terms_are_now_rejected(text: str) -> None:
    assert hits(text), text


@pytest.mark.parametrize("text", ["The snapshot has no absorption signal", "Indicators such as RSI and EMA were not computed", "There is no VWAP or moving average in the input",
                                  "RSI and ATR are unavailable", "absorption cannot be assessed from this data"])
def test_review_honest_unavailable_statements_are_accepted(text: str) -> None:
    assert hits(text) == [], text


@pytest.mark.parametrize("text", ["RSI 70", "RSI: 70", "VWAP 59800", "EMA(20) 59750", "ATR = 120"])
def test_review_metric_with_a_value_is_rejected_even_in_a_missing_data_field(text: str) -> None:
    assert hits(text, "reasoning_summary") and metric_claim_hits(momentum(indicators_unavailable=(text,))), text


def test_review_mixed_unavailable_phrase_plus_claim_is_still_rejected() -> None:
    assert hits("no EMA available but RSI is 70") and hits("VWAP unavailable, price above VWAP")


def test_review_bare_names_in_metadata_are_still_accepted() -> None:
    assert metric_claim_hits(momentum(indicators_unavailable=("RSI", "EMA/ADX/ATR", "absorption"))) == []


# ---------- A: fabricated quantities ----------
PACKET = '{"delta_buy_minus_sell":-12.345,"price":71234.5,"total":1500.2}'


@pytest.mark.parametrize("text,bad", [("verified delta is -12.3", False), ("delta -12.345 on the last candle", False), ("volume 1,500", False), ("volume 1.5k", False),
                                      ("delta is +900 BTC", True), ("buyers lifted 5,000 BTC", True), ("delta is positive", False), ("3 candles show higher delta", False),
                                      ("sold 8000 BTC", True), ("liquidated 25 BTC", True), ("the volume was 1500.2 at 71234.5", False), ("volume about 1600", True)])
def test_review_quantity_sentences_must_quote_numbers_from_the_input(text: str, bad: bool) -> None:
    assert bool(unsupported_number_hits(momentum(reasoning_summary=text), PACKET)) is bad, text


def test_review_fabricated_delta_fails_closed_end_to_end(caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.WARNING):
        res = run(snap_with(), Scripted({"orderflow": {**BULLISH, "reasoning_summary": "verified 1h delta is +900 BTC and buyers lifted 5,000 BTC"}, "trader": LONG}))
    assert failed(res, "orderflow") == "GUARD_VIOLATION" and res.status == "WAIT" and res.trader is None
    assert next(e for e in res.executions if e.agent == "orderflow").error_detail == "unsupported_number: reasoning_summary"
    assert "+900 btc" not in res.model_dump_json().lower()


def test_review_timestamps_and_small_counts_are_not_mistaken_for_quantities() -> None:
    assert unsupported_number_hits(momentum(reasoning_summary="3 closed candles; volume rose on the 2024-05-01T12:00:00Z bar"), "{}") == []


# ---------- B: orderflow free text is not handed downstream ----------
def test_review_orderflow_reasoning_summary_never_reaches_later_agents() -> None:
    prov = Scripted({"orderflow": {"reasoning_summary": "OFSUMMARYMARK paraphrase"}})
    run(snap_with(), prov)
    later = [u for r, _, u in prov.calls if r in ("bull", "bear", "trader")]
    assert later and all("OFSUMMARYMARK" not in u and "ANALYST_REPORTS" in u for u in later)


def test_review_unverified_and_incomplete_fields_still_excluded_downstream() -> None:
    prov = Scripted()
    run(snap_with(), prov)
    shared = next(u for r, _, u in prov.calls if r == "bull")
    assert "unverified_evidence" not in shared and "incomplete_evidence" not in shared


# ---------- C: conflict gate (realistic contradictory combinations) ----------
BEARISH_TREND = {"direction": "bearish", "trend_strength": "strong", "timeframe_alignment": "aligned"}
BEARISH_STRUCT = {"structure_bias": "bearish", "market_condition": "trending"}
BEARISH_MOM = {"momentum": "bearish"}
BULL_TREND = {"direction": "bullish", "trend_strength": "strong", "timeframe_alignment": "aligned"}
BULL_STRUCT = {"structure_bias": "bullish", "market_condition": "trending"}
BULL_MOM = {"momentum": "bullish"}
OF_BULL = {**BULLISH}
OF_BEAR = {**BULLISH, "directional_bias": "bearish"}
HI, LO = {"conviction": "high"}, {"conviction": "low"}


def verdict(replies: dict[str, Any]) -> Any:
    return run(snap_with(), Scripted(replies))


@pytest.mark.parametrize("name,replies", [
    ("LONG vs bearish trend+structure", {"orderflow": OF_BULL, "trader": LONG, "trend": BEARISH_TREND, "structure": BEARISH_STRUCT, "bull": HI}),
    ("LONG vs bearish trend+momentum", {"orderflow": OF_BULL, "trader": LONG, "trend": BEARISH_TREND, "momentum": BEARISH_MOM, "bull": HI}),
    ("LONG vs all three bearish and bear high", {"orderflow": OF_BULL, "trader": LONG, "trend": BEARISH_TREND, "structure": BEARISH_STRUCT, "momentum": BEARISH_MOM, "bear": HI}),
    ("LONG, bear conviction above bull", {"orderflow": OF_BULL, "trader": LONG, "bull": LO, "bear": HI}),
    ("SHORT vs bullish trend+structure", {"orderflow": OF_BEAR, "trader": SHORT, "trend": BULL_TREND, "structure": BULL_STRUCT, "bear": HI}),
    ("SHORT vs bullish structure+momentum", {"orderflow": OF_BEAR, "trader": SHORT, "structure": BULL_STRUCT, "momentum": BULL_MOM, "bear": HI}),
    ("SHORT, bull conviction above bear", {"orderflow": OF_BEAR, "trader": SHORT, "bull": HI, "bear": LO}),
])
def test_review_contradicted_directional_proposals_are_wait_and_audit_only(name: str, replies: dict[str, Any]) -> None:
    res = verdict(replies)
    assert res.status == "WAIT" and res.trader is None, name
    assert res.withheld_trader_proposal_audit_only is not None and res.withheld_trader_proposal_audit_only.decision in ("LONG", "SHORT")
    ex = next(e for e in res.executions if e.agent == "trader")
    assert ex.status == "failed" and ex.error_code == "DIRECTIONAL_GATE"  # never reads as a successful decision
    assert res.model_dump(mode="json")["trader"] is None and any("forced to WAIT" in w for w in res.wait_reasons)


@pytest.mark.parametrize("name,replies", [
    ("LONG, one bearish voter only", {"orderflow": OF_BULL, "trader": LONG, "trend": BEARISH_TREND, "bull": HI}),
    ("LONG, supporting analysts", {"orderflow": OF_BULL, "trader": LONG, "trend": BULL_TREND, "structure": BULL_STRUCT, "bull": HI, "bear": LO}),
    ("LONG, equal conviction", {"orderflow": OF_BULL, "trader": LONG}),
    ("SHORT, one bullish voter only", {"orderflow": OF_BEAR, "trader": SHORT, "momentum": BULL_MOM, "bear": HI}),
    ("SHORT, supporting analysts", {"orderflow": OF_BEAR, "trader": SHORT, "trend": BEARISH_TREND, "structure": BEARISH_STRUCT, "bear": HI, "bull": LO}),
])
def test_review_consistent_or_mildly_mixed_proposals_stay_actionable(name: str, replies: dict[str, Any]) -> None:
    res = verdict(replies if "bull" in replies or "bear" in replies else {**replies, "bear": {"conviction": "moderate"}, "bull": {"conviction": "moderate"}})
    assert res.status == "COMPLETE" and res.trader is not None and res.withheld_trader_proposal_audit_only is None, name


@pytest.mark.parametrize("replies", [{"trend": BEARISH_TREND, "structure": BEARISH_STRUCT, "bull": HI}, {"orderflow": OF_BULL, "trend": BULL_TREND, "bear": HI}])
def test_review_no_trade_is_never_blocked_by_the_conflict_gate(replies: dict[str, Any]) -> None:
    res = verdict(replies)
    assert res.status == "COMPLETE" and res.trader is not None and res.trader.decision == "NO_TRADE"


def test_review_orderflow_gate_still_applies_first() -> None:
    res = verdict({"trader": LONG})  # default orderflow is insufficient_data
    assert res.status == "WAIT" and any("orderflow is insufficient_data" in w for w in res.wait_reasons)


# ---------- C: structure levels ----------
def _event(snap: Any, **kw: Any) -> dict[str, Any]:
    c = next(t for t in snap.timeframes if t.timeframe == "5m").candles.candles[-1]
    return {"kind": "BOS", "direction": "bullish", "timeframe": "5m", "level": (c.low + c.high) / 2, "candle_open_time": c.open_time.strftime("%Y-%m-%dT%H:%M:%SZ"), **kw}


def test_review_structure_event_inside_its_candle_range_is_accepted() -> None:
    snap = snap_with()
    assert failed(run(snap, Scripted({"structure": {"events": [_event(snap)]}})), "structure") is None


@pytest.mark.parametrize("patch", [{"level": 99999.0}, {"level": 1.0}, {"timeframe": "4h"}, {"timeframe": "1h"}])
def test_review_structure_event_with_fabricated_level_or_unshown_timeframe_is_rejected(patch: dict[str, Any]) -> None:
    snap = snap_with()
    res = run(snap, Scripted({"structure": {"events": [_event(snap, **patch)]}}))
    assert failed(res, "structure") in ("GUARD_VIOLATION", "INVALID_OUTPUT") and res.status == "WAIT"


@pytest.mark.parametrize("zone", [{"kind": "support", "timeframe": "5m", "low": 10.0, "high": 20.0}, {"kind": "resistance", "timeframe": "1h", "low": 60000.0, "high": 60010.0}])
def test_review_structure_zone_far_from_price_or_unshown_timeframe_is_rejected(zone: dict[str, Any]) -> None:
    res = run(snap_with(), Scripted({"structure": {"zones": [zone]}}))
    assert failed(res, "structure") == "GUARD_VIOLATION"


def test_review_structure_invalidation_level_far_from_price_is_rejected() -> None:
    assert failed(run(snap_with(), Scripted({"structure": {"invalidation_levels": [5.0]}})), "structure") == "GUARD_VIOLATION"


# ---------- C: result consistency ----------
def test_review_complete_result_needs_one_ok_record_per_role() -> None:
    res = verdict({})
    assert res.status == "COMPLETE" and sorted(e.agent for e in res.executions) == sorted(get_args(AgentName))
    d = res.model_dump(mode="json")
    for broken in ({**d, "executions": []}, {**d, "executions": d["executions"][:-1]}, {**d, "executions": [*d["executions"][:-1], d["executions"][0]]}):
        with pytest.raises(ValueError):
            AnalysisResult.model_validate(broken)


# ---------- E: provider log hygiene ----------
def test_review_aws_error_code_and_request_id_cannot_forge_log_lines(caplog: pytest.LogCaptureFixture) -> None:
    from botocore.exceptions import ClientError

    from tests.test_bedrock_provider import USER, make
    err = ClientError({"Error": {"Code": "Throttling\nFAKE level=INFO forged", "Message": "x"}, "ResponseMetadata": {"RequestId": "rid\r\nforged"}}, "Converse")
    p, *_ = make([err], bedrock_max_retries=0)
    with caplog.at_level(logging.WARNING), pytest.raises(ProviderError):
        p.generate(system="s", messages=USER)
    line = next(r.getMessage() for r in caplog.records if "bedrock_call_failed" in r.getMessage())
    assert "\n" not in line and "\r" not in line and " " not in line.split("aws_code=", 1)[1].split(" request_id=")[0]


# ---------- accounting ----------
def test_review_aggregate_tokens_equal_the_sum_of_agent_records_with_failures() -> None:
    for replies, stop in (({"orderflow": {"reasoning_summary": "RSI is 70"}}, {}), ({}, {"trend": "max_tokens"}), ({"momentum": "not json"}, {})):
        res = run(snap_with(), Scripted(replies, stop=stop))
        ins = [e.input_tokens for e in res.executions if e.input_tokens is not None]
        outs = [e.output_tokens for e in res.executions if e.output_tokens is not None]
        assert res.total_input_tokens == sum(ins) and res.total_output_tokens == sum(outs)
        assert res.model_calls == len([e for e in res.executions if e.status != "not_run"])
        assert all(e.input_tokens == 100 for e in res.executions if e.status in ("ok", "failed") and e.input_tokens is not None)  # one call = counted once


# ---------- F: systematic prompt / schema consistency ----------
def _literal_values(annotation: Any) -> list[str]:
    return [v for v in get_args(annotation) if isinstance(v, str)] if str(get_origin(annotation)) == "typing.Literal" else []


@pytest.mark.parametrize("role", list(MODELS))
def test_review_every_schema_field_and_enum_value_is_named_in_the_prompt(role: str) -> None:
    prompt = FIELDS[role]
    for name, info in MODELS[role].model_fields.items():
        assert f"{name}" in prompt, f"{role}: field {name} missing from prompt"
        for v in _literal_values(info.annotation) if name != "side" else [role]:  # a researcher is only ever told its own side
            assert f'"{v}"' in prompt, f"{role}.{name}: enum value {v!r} missing from prompt"


@pytest.mark.parametrize("role", list(MODELS))
def test_review_prompt_never_allows_more_items_than_the_schema(role: str) -> None:
    import re as _re
    for name, info in MODELS[role].model_fields.items():
        limit = next((m.max_length for m in info.metadata if getattr(m, "max_length", None) is not None), None)
        m = _re.search(rf"(?<![A-Za-z_]){name}: \[[^\]]*?(?:<=|max |-)(\d+)", FIELDS[role])
        if limit is not None and m and get_origin(info.annotation) is tuple:
            assert int(m.group(1)) == limit, f"{role}.{name}: prompt {m.group(1)} != schema {limit}"


# ---------- D: provider / first-run configuration ----------
FIRST_RUN_ENV = {"AI_BEDROCK_ENABLED": "true", "AI_BEDROCK_MAX_RETRIES": "0", "AI_EXECUTION_MODE": "PAPER", "AI_TERMINAL_URL": "http://127.0.0.1:8010"}


def test_review_first_run_env_is_accepted_without_touching_persistent_config(monkeypatch: pytest.MonkeyPatch) -> None:
    from orderflow_ai.config import Settings
    for k, v in FIRST_RUN_ENV.items():
        monkeypatch.setenv(k, v)
    s = Settings()
    assert (s.bedrock_enabled, s.bedrock_max_retries, s.execution_mode, s.terminal_url) == (True, 0, "PAPER", "http://127.0.0.1:8010")
    assert (s.bedrock_max_tokens, s.bedrock_timeout_seconds, s.analysis_max_concurrency) == (1024, 30.0, 4)  # untouched defaults: no token / timeout increase
    monkeypatch.setenv("AI_EXECUTION_MODE", "LIVE")
    with pytest.raises(ValueError):
        Settings()


def test_review_bedrock_is_disabled_by_default_and_health_never_calls_the_model(monkeypatch: pytest.MonkeyPatch) -> None:
    from fastapi.testclient import TestClient

    from orderflow_ai import main
    from orderflow_ai.config import Settings
    for k in FIRST_RUN_ENV:
        monkeypatch.delenv(k, raising=False)
    assert Settings().bedrock_enabled is False
    monkeypatch.setattr(main, "_new_provider", lambda: pytest.fail("health / disabled analysis must not construct a provider"))
    monkeypatch.setattr(main, "_new_client", lambda: pytest.fail("disabled analysis must not collect a snapshot"))
    monkeypatch.setattr(main, "settings", Settings())
    c = TestClient(main.app)
    assert c.get("/health").json()["provider"]["state"] == "disabled"
    assert c.post("/analysis").status_code == 503


def test_review_retries_zero_means_one_sdk_attempt_and_one_http_attempt_per_agent() -> None:
    from tests.test_bedrock_provider import USER, aws_error, make
    p, client, session, sleeps, _ = make([aws_error("ThrottlingException"), aws_error("ThrottlingException")], bedrock_max_retries=0)
    with pytest.raises(ProviderError):
        p.generate(system="s", messages=USER)
    cfg = session.client_args[0][1]["config"]
    assert len(client.calls) == 1 and sleeps == []
    assert (cfg.retries["total_max_attempts"], cfg.connect_timeout, cfg.read_timeout) == (1, 30.0, 30.0)  # botocore never retries behind our back


def test_review_a_whole_run_makes_at_most_seven_calls_and_a_failed_analyst_is_never_retried() -> None:
    full = Scripted()
    run(snap_with(), full)
    assert sorted(full.roles()) == sorted(["trend", "structure", "orderflow", "momentum", "bull", "bear", "trader"])
    failing = Scripted(fail=("trend",))
    res = run(snap_with(), failing)
    assert sorted(failing.roles()) == sorted(["trend", "structure", "orderflow", "momentum"]) and res.status == "WAIT" and res.model_calls == 7 - 3 + 0


def test_review_timed_out_agent_tokens_are_not_recorded_known_limitation() -> None:
    """Documented boundary: a call still in flight when the stage deadline passes is reported TIMEOUT; its eventual (billed) tokens are not recorded."""
    res = run(snap_with(), Scripted(delay={"trend": 0.4}), agent_timeout=0.05)
    ex = next(e for e in res.executions if e.agent == "trend")
    assert ex.error_code == "TIMEOUT" and ex.input_tokens is None and res.status == "WAIT"


def test_review_wait_result_cannot_carry_an_actionable_trader_and_complete_needs_all_ok() -> None:
    d = verdict({}).model_dump(mode="json")
    skipped = [{**e, "status": "skipped"} if e["agent"] == "bear" else e for e in d["executions"]]
    for broken in ({**d, "status": "WAIT", "wait_reasons": ["x"]}, {**d, "executions": skipped}):  # WAIT + trader present / COMPLETE + a skipped agent
        with pytest.raises(ValueError):
            AnalysisResult.model_validate(broken)


# ---------- review cycle 2: number-guard bypasses, false positives, marker regressions ----------
P2 = '{"close":60013.0,"volume":1500.2,"delta":-12.345,"k":2500.0}'


@pytest.mark.parametrize("text", ["delta is +900btc", "delta +900BTC", "volume 1.5M BTC", "volume 900M", "volume 9e2 BTC", "volume 1_500_000", "volume 25x ok 900",
                                  "delta is nine hundred BTC", "buyers lifted two thousand", "volume " + "9" * 400 + " BTC", "size of 5000", "notional 900000", "traded 5000",
                                  "turnover 9000", "amount 9000", "net buy 900", "aggressive buying of 900", "delta flipped but the net of 900 was large", "imbalance 5000",
                                  "volume rose; 900 more"[:11] + " 900 more", "ETH volume 4,321"])
def test_review2_glued_units_suffixes_number_words_and_more_quantity_words_fail_closed(text: str) -> None:
    assert unsupported_number_hits(momentum(reasoning_summary=text), P2), text


@pytest.mark.parametrize("text", ["last 50 candles show rising volume", "volume over the last 24 hours", "delta in 2 of the last 25 candles", "volume 25 percent above average",
                                  "volume peaked on 2027-01-15", "volume rose at 2027-01-15 10:38:12.500Z", "volume on 5m and 15m and 1h is higher", "volume 3.2 sigma",
                                  "volume 2.5k vs 1,500.2 on the 1h candle", "delta -12.3 on the 15m candle", "volume fell 20%", "the 3rd candle had more volume"])
def test_review2_honest_non_quantities_are_not_rejected(text: str) -> None:
    assert unsupported_number_hits(momentum(reasoning_summary=text), P2) == [], text


@pytest.mark.parametrize("text", ["RSI 14 is unavailable", "SMA 200 unavailable", "ATR 14 and RSI 14 cannot be computed", "ADX 14 missing"])
def test_review2_conventional_period_with_an_unavailable_statement_is_accepted(text: str) -> None:
    assert hits(text) == [], text


@pytest.mark.parametrize("text", ["RSI 14 is 71", "RSI 70 is unavailable", "RSI 14.5 is unavailable", "RSI 14 above 70", "RSI signal exists, no doubt", "divergence signal exists, no doubt",
                                  "there is divergence, no doubt", "RSI is not unavailable", "RSI is not missing", "RSI is not computed but is overbought", "the market is oversold",
                                  "RSI cannot be computed, however overbought"])
def test_review2_existence_and_oscillator_claims_are_rejected(text: str) -> None:
    assert hits(text), text


def test_review2_metadata_periods_without_unavailable_marker_in_non_metadata_text_are_rejected() -> None:
    assert hits("EMA 20 sits below price") and not hits("EMA 20 is not available")
    assert metric_claim_hits(momentum(indicators_unavailable=("RSI 14", "SMA 200"))) == []  # periods in a 'what is missing' list
    assert metric_claim_hits(momentum(indicators_unavailable=("RSI 70",)))  # a value is not a period


# Documented limitation (not a defect fixed here): the only code-side directional requirement beyond orderflow is the conflict gate, so an orderflow-backed
# LONG with every other analyst neutral and a stronger bull case stays actionable. The trader prompt asks for NO_TRADE in that case; code does not force it.
def test_review2_documented_boundary_orderflow_only_long_with_neutral_analysts_is_actionable() -> None:
    res = verdict({"orderflow": OF_BULL, "trader": LONG})
    assert res.status == "COMPLETE" and res.trend.direction == "neutral" and res.structure.structure_bias == "neutral"  # type: ignore[union-attr]


# ---------- review cycle 3 corrections ----------
P3 = '{"delta":-12.345,"volume":1234567.0,"bid":71234.5,"funding":0.0001,"imb":0.62,"spread":0.1,"liq":1200000.0,"c":60013.0}'


@pytest.mark.parametrize("text", ["liquidated 5m USD", "liquidated $30m", "volume approx. 900", "bid 900", "ask 900", "longs liquidated 900", "depth 900", "delta +12.3",
                                  "delta 12.3 positive and 900 more", "volume 800-900", "volume 2 million more than 900 thousand"])
def test_review3_remaining_bypasses_fail_closed(text: str) -> None:
    assert unsupported_number_hits(momentum(reasoning_summary=text), P3), text


@pytest.mark.parametrize("text", ["verified 1m footprint delta is -12.3 with total 1.23m", "volume 1.23m on the 15m candle", "volume $1.2M", "volume 1.2 million", "the last 100 closed candles had rising volume",
                                  "60 1m candles show volume expanding", "top level 71234.5 bid 12.4"[:21], "funding is 0.0001", "imbalance 0.62", "spread 0.1", "liquidated 1,200,000 USD long",
                                  "volume expanded on the 15m candle opened 2027-01-15T10:15:00Z"])
def test_review3_honest_rounded_or_scaled_quotes_are_accepted(text: str) -> None:
    assert unsupported_number_hits(momentum(reasoning_summary=text), P3) == [], text


@pytest.mark.parametrize("text", ["RSI unavailable and overbought", "RSI unavailable and divergence", "ATR missing and the market is oversold"])
def test_review3_oscillator_state_next_to_an_unavailable_metric_is_rejected(text: str) -> None:
    assert hits(text), text


def test_review3_stale_order_book_is_not_reliable_evidence() -> None:
    from orderflow_ai import evidence as evd
    from tests.analysis_helpers import snap_with
    snap = snap_with()
    assert "book" in evd.source_ids(snap)["reliable"]
    stale = snap.model_copy(update={"context": snap.context.model_copy(update={"order_book": snap.context.order_book.model_copy(update={"stale": True})})})
    assert "book" not in evd.source_ids(stale)["reliable"] and "unavailable" in evd.live_context(stale)["order_book"]
