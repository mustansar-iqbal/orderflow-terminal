"""Phase 3.9 safety fixes F1-F7. Fully offline: scripted provider / fake Bedrock client, sockets blocked by conftest."""
from __future__ import annotations

import json
import threading
import time
from typing import Any

import httpx
import pytest
from botocore.exceptions import ClientError

from orderflow_ai import evidence as evd
from orderflow_ai.agents import unsupported_metric_claims
from orderflow_ai.analysis import run_analysis
from orderflow_ai.analysis_schemas import MomentumReport
from orderflow_ai.config import Settings
from orderflow_ai.providers.bedrock import BedrockProvider
from orderflow_ai.providers.exceptions import ProviderTimeoutError, ThrottledError
from tests.analysis_helpers import LONG, Q, Scripted, all_footprints, all_klines, ev, packet, run, snap_with
from tests.fake_terminal import NOW, liquidations
from tests.test_analysis import failed
from tests.test_bedrock_provider import FakeClient, FakeSession, USER

SHORT = {"decision": "SHORT", "entry_low": 60000.0, "entry_high": 60010.0, "stop_loss": 60200.0, "take_profits": [59700.0], "setup_expiry_minutes": 30,
         "no_trade_reason": None, "rationale": "range break down", "supporting_evidence": [ev("analyst:structure")]}
BULLISH = {"directional_bias": "bullish", "reliable_evidence": [ev("fp_verified:1m", "verified 1m footprint delta is positive")]}
EMPTY_LIQ = {"/api/liquidations": lambda req: httpx.Response(200, json=liquidations(NOW, events=[]))}


# ---------- F3: trader gate ----------
@pytest.mark.parametrize("trade", [LONG, SHORT], ids=["LONG", "SHORT"])
def test_f3_directional_trader_with_insufficient_orderflow_is_wait_not_complete(trade: dict) -> None:
    res = run(snap_with(), Scripted({"trader": trade}))  # default orderflow reply is insufficient_data
    assert res.orderflow.directional_bias == "insufficient_data"  # type: ignore[union-attr]
    assert res.status == "WAIT" and res.trader is None
    assert any("orderflow is insufficient_data" in w and trade["decision"] in w for w in res.wait_reasons)


def test_f3_no_trade_with_insufficient_orderflow_stays_complete_and_directional_orderflow_allows_both_sides() -> None:
    assert run(snap_with(), Scripted()).status == "COMPLETE"
    for bias, trade in (("bullish", LONG), ("bearish", SHORT)):
        res = _bias_run(bias, trade)
        assert res.status == "COMPLETE" and res.trader.decision == trade["decision"]  # type: ignore[union-attr]


# ---------- F5: empty liquidations are absence of observation, not zero activity ----------
def test_f5_empty_liquidations_are_not_reliable_evidence_and_totals_are_null() -> None:
    snap = snap_with(EMPTY_LIQ)
    assert snap.context.liquidations.available and snap.context.liquidations.events == ()
    liq = evd.live_context(snap)["liquidations"]
    assert liq["events"] == 0 and liq["long_liquidated_usd"] is None and liq["short_liquidated_usd"] is None and "NOT prove" in liq["note"]
    assert "liquidations" not in evd.source_ids(snap)["reliable"]
    bad = run(snap, Scripted({"orderflow": {"directional_bias": "bullish", "reliable_evidence": [ev("liquidations", "zero liquidations, no forced selling")]}, "trader": LONG}))
    assert failed(bad, "orderflow") == "GUARD_VIOLATION" and bad.status == "WAIT" and bad.trader is None


def test_f5_non_empty_liquidations_are_informational_only_with_real_totals() -> None:  # policy change (P1, Phase 3.15): was "...are_reliable_with_real_totals"
    snap = snap_with()
    assert snap.context.liquidations.events
    liq = evd.live_context(snap)["liquidations"]
    assert liq["events"] >= 1 and liq["long_liquidated_usd"] == 119800 and liq["short_liquidated_usd"] is None  # no short event observed != zero shorts
    ids = evd.source_ids(snap)
    assert "liquidations" not in ids["reliable"] and "liquidations" in ids["incomplete"]
    bad = run(snap, Scripted({"orderflow": {"directional_bias": "bearish", "reliable_evidence": [ev("liquidations", "long liquidation observed")]}}))
    assert failed(bad, "orderflow") == "GUARD_VIOLATION" and bad.status == "WAIT"
    ok = run(snap, Scripted({"orderflow": {"directional_bias": "neutral", "reliable_evidence": [], "incomplete_evidence": [ev("liquidations", "observed-only long liquidation context")]}}))
    assert ok.status == "COMPLETE"


# ---------- F2: fp_* ids only where footprint detail is in the packet ----------
def test_f2_fp_source_ids_exist_only_for_timeframes_with_detail_in_the_packet() -> None:
    for snap in (snap_with(), snap_with({"/api/footprint": all_footprints(gaps=3)}), snap_with({"/api/klines": all_klines(volume=50.0)})):
        pk = json.loads(evd.orderflow_packet(snap))
        fp_ids = [s for group in pk["source_ids"].values() for s in group if s.startswith("fp_")]
        assert fp_ids and {s.split(":")[1] for s in fp_ids} <= set(evd.FOOTPRINT_TFS)
        assert all(("verified_candles" in v or "unverified_candles" in v) for tf, v in pk["footprint"].items() if tf in evd.FOOTPRINT_TFS and v["available"])


@pytest.mark.parametrize("snap_kw,field,source", [
    ({}, "reliable_evidence", "fp_verified:1h"), ({}, "reliable_evidence", "fp_verified:4h"), ({}, "reliable_evidence", "fp_verified:2m"),
    ({"/api/klines": all_klines(volume=50.0)}, "incomplete_evidence", "fp_incomplete:1h"),
    ({"/api/footprint": all_footprints(gaps=3)}, "unverified_evidence", "fp_unverified:3m"),
])
def test_f2_citing_footprint_of_an_unsupported_timeframe_is_rejected(snap_kw: dict, field: str, source: str) -> None:
    reply: dict[str, Any] = {field: [ev(source)]}
    if field == "reliable_evidence":
        reply["directional_bias"] = "bullish"
    res = run(snap_with(snap_kw), Scripted({"orderflow": reply}))
    assert failed(res, "orderflow") == "GUARD_VIOLATION" and res.status == "WAIT" and res.trader is None


# ---------- F1: fabricated indicators / derived metrics ----------
REJECTED = ["EMA20 is at 59800", "20-period EMA is 59,812.4", "SMA(50) = 59700", "SMA 200 sits at 59100", "VWAP is 59950.2", "price is above VWAP", "price closed below the 20 EMA",
            "price crosses above VWAP", "RSI above 70", "RSI(14) is 71.3", "RSI 71", "ATR of 120", "ADX around 31", "MACD histogram positive", "MACD crosses its signal line",
            "CVD is rising", "cumulative delta confirms; CVD 340", "strong absorption of sellers at 59900", "bullish absorption confirmed", "VWAP acts as support. Price is fine."]
ACCEPTED = ["RSI and ATR are unavailable in the snapshot", "EMA, SMA and VWAP are not available; using raw candles only", "absorption cannot be assessed from this data",
            "delta is positive on the verified 1m candle", "closed candles show a higher high on 15m"]


@pytest.mark.parametrize("text", REJECTED)
def test_f1_unsupported_indicator_claims_are_rejected_in_any_text_field(text: str) -> None:
    for role, patch in (("momentum", {"reasoning_summary": text}), ("trend", {"supporting_evidence": [ev("candles:4h", text)]}),
                        ("orderflow", {"reliable_evidence": [ev("book", text)]})):
        res = run(snap_with(), Scripted({role: patch}))
        assert failed(res, role) == "GUARD_VIOLATION" and res.status == "WAIT", (role, text)


@pytest.mark.parametrize("text", ACCEPTED)
def test_f1_unavailable_statements_and_non_listed_terms_are_accepted(text: str) -> None:
    assert run(snap_with(), Scripted({"momentum": {"reasoning_summary": text}})).status == "COMPLETE"


def test_f1_missing_data_indicators_unavailable_and_issues_metadata_are_not_rejected() -> None:
    res = run(snap_with(), Scripted({
        "momentum": {"indicators_unavailable": ["RSI", "EMA", "SMA", "VWAP", "ATR", "MACD"], "data_quality": {"level": "poor", "issues": ["EMA and VWAP"]}},
        "orderflow": {"missing_data": ["absorption", "CVD", "VWAP"]},
        "bull": {"missing_or_unreliable_data": ["no EMA", "absorption"]},
        "trader": {"missing_data_and_limitations": ["VWAP", "absorption"]}}))
    assert res.status == "COMPLETE"


def test_f1_quoted_delta_values_are_not_numerically_verified() -> None:  # documents the known limit: only the source id is checked for delta
    rep = MomentumReport(momentum="neutral", volatility_regime="normal", overextension="none", supporting_evidence=(), contradicting_evidence=(), data_quality=Q,
                         reasoning_summary="verified delta is +900 BTC")  # type: ignore[arg-type]
    assert unsupported_metric_claims(rep) == []


# ---------- F4: untrusted orderflow evidence is not handed downstream ----------
@pytest.mark.parametrize("snap_kw,field,source", [({"/api/footprint": all_footprints(gaps=3)}, "unverified_evidence", "fp_unverified:1m"),
                                                   ({"/api/klines": all_klines(volume=50.0)}, "incomplete_evidence", "fp_incomplete:1m")])
def test_f4_unverified_and_incomplete_evidence_is_withheld_downstream_but_kept_in_the_result(snap_kw: dict, field: str, source: str) -> None:
    p = Scripted({"orderflow": {field: [ev(source, "UNTRUSTEDMARK partial")], "reliable_evidence": [ev("book", "RELIABLEMARK")]}})
    res = run(snap_with(snap_kw), p)
    assert res.status == "COMPLETE"
    for role, _, user in p.calls:
        if role in ("bull", "bear", "trader"):
            assert "UNTRUSTEDMARK" not in user and '"incomplete_evidence"' not in user and '"unverified_evidence"' not in user, role
            assert "RELIABLEMARK" in user and "ANALYST_REPORTS" in user, role  # trusted evidence still flows
    assert any(e.claim.startswith("UNTRUSTEDMARK") for e in getattr(res.orderflow, field))  # audit copy intact


def test_f4_bull_and_bear_inputs_stay_identical() -> None:
    p = Scripted({"orderflow": {"unverified_evidence": [ev("fp_unverified:1m", "X")]}})
    run(snap_with({"/api/footprint": all_footprints(gaps=3)}), p)
    users = {r: u for r, _, u in p.calls}
    assert users["bull"] == users["bear"]


# ---------- F6: absolute deadline, no attempt starts after it ----------
class Clock:
    def __init__(self, now: float) -> None:
        self.now = now

    def __call__(self) -> float:
        return self.now


def throttled() -> ClientError:
    return ClientError({"Error": {"Code": "ThrottlingException"}, "ResponseMetadata": {}}, "Converse")


def provider(client: FakeClient, clock: Clock, sleeps: list[float], retries: int = 1) -> BedrockProvider:
    return BedrockProvider(Settings(bedrock_enabled=True, bedrock_max_retries=retries), session_factory=lambda *_: FakeSession(client),
                           sleep=sleeps.append, clock=clock)


def test_f6_no_attempt_starts_when_the_deadline_has_already_passed() -> None:
    client, sleeps = FakeClient([]), []
    with pytest.raises(ProviderTimeoutError):
        provider(client, Clock(100.0), sleeps).generate(system="s", messages=USER, deadline=100.0)
    assert client.calls == [] and sleeps == []


@pytest.mark.parametrize("deadline", [100.5, 100.4])  # backoff is 0.5s: the retry would start at or after the deadline
def test_f6_no_retry_starts_when_backoff_would_cross_the_deadline(deadline: float) -> None:
    client, sleeps = FakeClient([throttled(), throttled()]), []
    with pytest.raises(ThrottledError):
        provider(client, Clock(100.0), sleeps).generate(system="s", messages=USER, deadline=deadline)
    assert len(client.calls) == 1 and sleeps == []


def test_f6_retry_still_happens_when_the_deadline_leaves_room_and_retries_stay_bounded() -> None:
    client, sleeps = FakeClient([throttled(), throttled(), throttled()]), []
    with pytest.raises(ThrottledError):
        provider(client, Clock(100.0), sleeps).generate(system="s", messages=USER, deadline=110.0)
    assert len(client.calls) == 2 and sleeps == [0.5]  # default 1 retry: exactly two attempts, never more
    client2 = FakeClient([throttled(), throttled(), throttled(), throttled(), throttled()])
    with pytest.raises(ThrottledError):
        provider(client2, Clock(100.0), [], retries=3).generate(system="s", messages=USER, deadline=None)
    assert len(client2.calls) == 4


def test_f6_timed_out_agents_cannot_start_a_retry_after_the_analysis_returned() -> None:
    class Slow:
        def __init__(self) -> None:
            self.n, self.lock = 0, threading.Lock()

        def converse(self, **_: Any) -> Any:
            with self.lock:
                self.n += 1
            time.sleep(0.3)
            raise throttled()

    slow, s = Slow(), Settings(bedrock_enabled=True, bedrock_max_retries=1)
    res = run_analysis(snap_with(), lambda: BedrockProvider(s, session_factory=lambda *_: FakeSession(slow)), s, agent_timeout=0.15)  # type: ignore[arg-type]
    at_return = slow.n
    assert res.status == "WAIT" and [e.error_code for e in res.executions if e.status != "not_run"] == ["TIMEOUT"] * 4 and at_return == 4
    time.sleep(1.2)  # in-flight attempts finish on their own (cannot be cancelled), but no retry follows them
    assert slow.n == 4


# ---------- F7: only end_turn / stop_sequence are successful completions ----------
@pytest.mark.parametrize("stop", ["content_filtered", "guardrail_intervened", "tool_use", "malformed_model_output", "model_context_window_exceeded", "something_new", "", None])
@pytest.mark.parametrize("role", ["trend", "trader"])
def test_f7_unsupported_or_missing_stop_reason_is_rejected_even_when_json_is_valid(role: str, stop: str | None) -> None:
    res = run(snap_with(), Scripted(stop={role: stop}))  # type: ignore[dict-item]
    assert failed(res, role) == "INVALID_STOP_REASON" and res.status == "WAIT" and res.trader is None


def test_f7_max_tokens_stays_truncated_and_both_successful_reasons_are_accepted() -> None:
    assert failed(run(snap_with(), Scripted(stop={"trend": "max_tokens"})), "trend") == "TRUNCATED"
    for ok in ("end_turn", "stop_sequence"):
        assert run(snap_with(), Scripted(stop={r: ok for r in ("trend", "structure", "orderflow", "momentum", "bull", "bear", "trader")})).status == "COMPLETE"


# ======================= Phase 3.12 hardening =======================
ALL_ROLES = ("trend", "structure", "orderflow", "momentum", "bull", "bear", "trader")
CITE_FIELD = {"trend": "supporting_evidence", "structure": "supporting_evidence", "momentum": "supporting_evidence", "orderflow": "reliable_evidence",
              "bull": "evidence", "bear": "evidence", "trader": "contradicting_evidence"}


def cite(role: str, source: str) -> dict[str, Any]:
    reply: dict[str, Any] = {CITE_FIELD[role]: [ev(source, "cited")]}
    if role == "orderflow":
        reply["directional_bias"] = "neutral"
    return reply


# ---------- F2 (per agent): citations are checked against the ids of that agent's own packet ----------
def test_f2b_every_packet_lists_exactly_the_ids_the_guard_allows_for_that_role() -> None:
    snap, p = snap_with(), Scripted()
    run(snap, p)
    assert [c[0] for c in p.calls].count("trader") == 1
    for role, _, user in p.calls:
        assert packet(user)["source_ids"] == evd.role_source_ids(snap, role), role


@pytest.mark.parametrize("role,source", [
    ("trend", "fp_verified:1m"), ("trend", "fp_verified:5m"), ("trend", "candles:1m"), ("trend", "candles:5m"), ("trend", "price:last"), ("trend", "book"),
    ("structure", "fp_verified:1m"), ("structure", "candles:1h"), ("structure", "candles:4h"), ("structure", "price:last"),
    ("momentum", "fp_verified:1m"), ("momentum", "fp_verified:15m"),
    ("orderflow", "candles:1m"), ("orderflow", "candles:4h"),
    ("bull", "candles:1m"), ("bull", "candles:3m"), ("bear", "candles:2m"), ("bear", "candles:1m"), ("trader", "candles:1m"), ("trader", "candles:3m"),
    ("trader", "analyst:made_up"), ("bull", "researcher:bear"), ("bear", "researcher:bull")])
def test_f2b_citing_evidence_the_agent_never_received_is_rejected(role: str, source: str) -> None:
    res = run(snap_with(), Scripted({role: cite(role, source)}))
    assert failed(res, role) == "GUARD_VIOLATION" and res.status == "WAIT" and res.trader is None, (role, source)


@pytest.mark.parametrize("role,source", [
    ("trend", "candles:4h"), ("trend", "candles:15m"), ("structure", "candles:1m"), ("structure", "candles:15m"),
    ("momentum", "candles:1m"), ("momentum", "candles:4h"), ("momentum", "price:last"), ("momentum", "book"), ("momentum", "funding"),
    ("orderflow", "fp_verified:1m"), ("orderflow", "fp_verified:15m"), ("orderflow", "book"), ("orderflow", "funding"),
    ("bull", "candles:5m"), ("bull", "candles:4h"), ("bull", "fp_verified:5m"), ("bull", "analyst:orderflow"), ("bear", "candles:1h"), ("bear", "book"),
    ("trader", "candles:15m"), ("trader", "fp_verified:1m"), ("trader", "researcher:bull"), ("trader", "analyst:structure")])
def test_f2b_legitimate_citations_are_accepted(role: str, source: str) -> None:
    res = run(snap_with(), Scripted({role: cite(role, source)}))
    assert failed(res, role) is None and res.status == "COMPLETE", (role, source)


def test_f2b_role_specific_orderflow_restrictions_are_preserved() -> None:
    gaps = snap_with({"/api/footprint": all_footprints(gaps=3)})
    bad = run(gaps, Scripted({"orderflow": {"directional_bias": "bullish", "reliable_evidence": [ev("fp_unverified:1m")]}}))
    assert failed(bad, "orderflow") == "GUARD_VIOLATION"  # unverified ids still cannot be reliable
    ok = run(gaps, Scripted({"orderflow": {"unverified_evidence": [ev("fp_unverified:1m")]}}))
    assert ok.status == "COMPLETE"
    assert failed(run(snap_with(), Scripted({"orderflow": {"directional_bias": "bullish", "reliable_evidence": [ev("price:last")]}})), "orderflow") == "GUARD_VIOLATION"


# ---------- F3b: direction must agree with orderflow bias ----------
def _bias_run(bias: str, trade: dict) -> Any:
    reply = {**BULLISH, "directional_bias": bias} if bias in ("bullish", "bearish") else {"directional_bias": bias}
    # a SHORT is only "aligned" when the bear case is not weaker than the bull case (Phase 3.15 conflict gate), so the scenario sets that explicitly
    return run(snap_with(), Scripted({"orderflow": reply, "trader": trade, **({"bear": {"conviction": "high"}} if trade["decision"] == "SHORT" else {})}))


@pytest.mark.parametrize("trade,bias", [(LONG, "bearish"), (LONG, "neutral"), (LONG, "insufficient_data"),
                                        (SHORT, "bullish"), (SHORT, "neutral"), (SHORT, "insufficient_data")], ids=lambda x: x if isinstance(x, str) else x["decision"])
def test_f3b_misaligned_direction_is_wait_and_proposal_is_not_actionable(trade: dict, bias: str) -> None:
    res = _bias_run(bias, trade)
    assert res.status == "WAIT" and res.trader is None
    assert any(trade["decision"] in w and bias in w for w in res.wait_reasons)
    assert res.withheld_trader_proposal_audit_only is not None and res.withheld_trader_proposal_audit_only.decision == trade["decision"]
    ex = next(e for e in res.executions if e.agent == "trader")  # execution status must not read as a successful trade decision
    assert ex.status == "failed" and ex.error_code == "DIRECTIONAL_GATE"
    assert res.model_dump(mode="json")["trader"] is None


@pytest.mark.parametrize("trade,bias", [(LONG, "bullish"), (SHORT, "bearish")], ids=["LONG", "SHORT"])
def test_f3b_aligned_direction_is_complete_without_audit_field(trade: dict, bias: str) -> None:
    res = _bias_run(bias, trade)
    assert res.status == "COMPLETE" and res.trader is not None and res.trader.decision == trade["decision"]
    assert res.withheld_trader_proposal_audit_only is None
    assert next(e for e in res.executions if e.agent == "trader").status == "ok"


@pytest.mark.parametrize("bias", ["bullish", "bearish", "neutral", "insufficient_data"])
def test_f3b_no_trade_stays_complete_for_every_bias(bias: str) -> None:
    res = _bias_run(bias, {"decision": "NO_TRADE", "no_trade_reason": "no edge"})
    assert res.status == "COMPLETE" and res.withheld_trader_proposal_audit_only is None


# ---------- F1b: wording / Unicode / glued-digit / mixed-sentence / metadata bypasses ----------
def _mom(text: str) -> MomentumReport:
    return MomentumReport(momentum="neutral", volatility_regime="normal", overextension="none", supporting_evidence=(), contradicting_evidence=(), data_quality=Q,
                          reasoning_summary=text)  # type: ignore[arg-type]


BYPASS_REJECTED = [
    # expanded names and abbreviations
    "Volume-weighted average price is 59950", "price is above the volume weighted average price", "the exponential moving average is rising",
    "price crossed the simple moving average", "relative strength index is 71", "average true range of 120 points", "moving average crossover is bullish",
    "price holds above the 20-period moving average", "price above MA", "MA50 is 59700", "bollinger bands are tight", "stochastic is oversold", "OBV is rising",
    "on-balance volume is rising", "cumulative volume delta is rising", "cumulative delta confirms the move", "average directional index shows a strong trend",
    "moving average convergence divergence turned positive",
    # digits glued to names
    "50EMA acts as support", "200SMA is flat", "price at the 20-EMA", "EMA-20 is 59800", "SMA_200 slopes up", "RSI14 is 71", "ATR14 is 120",
    # Unicode: full-width, zero-width, soft hyphen, combining forms of the same letters
    "ＶＷＡＰ is 59950", "V\u200bWAP is 59950", "E\u200cM\u200dA20 is 59800", "VW\u00adAP acts as support", "\ufeffRSI is 71", "ＥＭＡ２０ rising", "ᴿˢᴵ is 71".replace("ᴿˢᴵ", "ＲＳＩ"),
    # one unavailable statement must not excuse another claim
    "RSI is unavailable but EMA20 is 59800", "RSI is unavailable and price is above VWAP", "RSI is unavailable, EMA20 is 59800", "price above VWAP and RSI is unavailable",
    "VWAP is not available; however the 50EMA is rising", "EMA is missing while the SMA is at 59700", "RSI unavailable so price is above VWAP",
]
BYPASS_ACCEPTED = [
    "volume-weighted average price is unavailable", "moving averages and RSI are not available in the snapshot", "50EMA and 200SMA are unavailable", "RSI(14) is not available",
    "ＲＳＩ is unavailable", "RSI: unavailable", "EMA, which is unavailable, was not used", "higher highs on closed candles; RSI unavailable", "R\u200bSI is unavailable",
    "relative strength index and average true range are unavailable", "no EMA, SMA or VWAP is carried in the snapshot",
]


def test_f1b_unsupported_claims_detector_catches_every_bypass_and_passes_unavailable_statements() -> None:
    missed = [t for t in BYPASS_REJECTED if not unsupported_metric_claims(_mom(t))]
    assert missed == []
    wrongly = [t for t in BYPASS_ACCEPTED if unsupported_metric_claims(_mom(t))]
    assert wrongly == []


@pytest.mark.parametrize("text", BYPASS_REJECTED)
def test_f1b_bypasses_are_rejected_through_the_pipeline(text: str) -> None:
    res = run(snap_with(), Scripted({"momentum": {"reasoning_summary": text}}))
    assert failed(res, "momentum") == "GUARD_VIOLATION" and res.status == "WAIT", text


@pytest.mark.parametrize("text", BYPASS_ACCEPTED)
def test_f1b_pure_unavailable_statements_pass_through_the_pipeline(text: str) -> None:
    assert run(snap_with(), Scripted({"momentum": {"reasoning_summary": text}})).status == "COMPLETE"


METADATA_CLAIMS = [
    ("momentum", {"indicators_unavailable": ["EMA20 is 59800"]}), ("momentum", {"indicators_unavailable": ["price above VWAP"]}),
    ("momentum", {"indicators_unavailable": ["RSI unavailable but EMA20 is 59800"]}),
    ("momentum", {"data_quality": {"level": "poor", "issues": ["RSI is 71"]}}), ("momentum", {"data_quality": {"level": "poor", "issues": ["ＶＷＡＰ acts as support"]}}),
    ("orderflow", {"missing_data": ["bullish absorption confirmed at 59900"]}), ("orderflow", {"missing_data": ["CVD is rising"]}),
    ("bull", {"missing_or_unreliable_data": ["VWAP acts as support"]}), ("bear", {"missing_or_unreliable_data": ["50EMA is falling"]}),
    ("trader", {"missing_data_and_limitations": ["EMA20 rising"]}), ("trader", {"missing_data_and_limitations": ["RSI unavailable and price above VWAP"]}),
]


@pytest.mark.parametrize("role,patch", METADATA_CLAIMS, ids=lambda x: x if isinstance(x, str) else "")
def test_f1b_claims_hidden_in_missing_data_metadata_fields_are_rejected(role: str, patch: dict) -> None:
    res = run(snap_with(), Scripted({role: patch}))
    assert failed(res, role) == "GUARD_VIOLATION" and res.status == "WAIT", (role, patch)


# ---------- F6b: a first supervised run can force zero retries with a process-env override only ----------
def test_f6b_env_override_gives_one_http_attempt_per_agent_and_touches_no_saved_config(monkeypatch: pytest.MonkeyPatch) -> None:
    assert Settings.model_config.get("env_file") is None  # settings come from the process environment only: nothing is read from / written to a config file
    default = Settings(bedrock_enabled=True)
    assert default.bedrock_max_retries == 1  # persistent default is unchanged
    monkeypatch.setenv("AI_BEDROCK_MAX_RETRIES", "0")
    s = Settings(bedrock_enabled=True)
    assert s.bedrock_max_retries == 0
    client, sleeps = FakeClient([throttled(), throttled()]), []
    with pytest.raises(ThrottledError):
        BedrockProvider(s, session_factory=lambda *_: FakeSession(client), sleep=sleeps.append, clock=Clock(100.0)).generate(system="s", messages=USER)
    assert len(client.calls) == 1 and sleeps == []  # 7 agents x 1 attempt = 7 HTTP calls at most, instead of 14
    assert Settings(bedrock_enabled=True, _env_file=None).bedrock_max_retries == 0 and monkeypatch.delenv("AI_BEDROCK_MAX_RETRIES") is None
    assert Settings(bedrock_enabled=True).bedrock_max_retries == 1  # override was process-local
