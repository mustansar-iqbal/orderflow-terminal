"""Phase 3 tests: multi-agent analysis over ONE snapshot. Fully offline: scripted provider, fake terminal, sockets blocked by conftest."""
from __future__ import annotations

import json
from datetime import datetime

import httpx
import pytest
from pydantic import ValidationError

from orderflow_ai import evidence as evd
from orderflow_ai.analysis import ANALYSTS
from orderflow_ai.analysis_schemas import AnalysisResult
from orderflow_ai.schemas import INTERVAL_MS
from tests.analysis_helpers import LONG, Scripted, all_footprints, all_klines, ev, packet, run, skip_latest, snap_with
from tests.fake_terminal import NOW

ROLES = ["trend", "structure", "orderflow", "momentum", "bull", "bear", "trader"]


def failed(res: AnalysisResult, role: str) -> str | None:
    return next(e.error_code for e in res.executions if e.agent == role and e.status == "failed") if any(
        e.agent == role and e.status == "failed" for e in res.executions) else None


# ---------- 1-3: schema-valid roles, one snapshot, one decision time ----------
def test_all_seven_roles_produce_schema_valid_output_and_complete() -> None:
    snap, p = snap_with(), Scripted()
    res = run(snap, p)
    assert res.status == "COMPLETE" and res.trader is not None and res.trader.decision == "NO_TRADE"
    assert all(getattr(res, n) is not None for n in ("trend", "structure", "orderflow", "momentum", "bull", "bear", "debate", "trader"))
    assert sorted(p.roles()) == sorted(ROLES) and res.model_calls == 7 == len(res.executions)
    AnalysisResult.model_validate_json(res.model_dump_json())  # round-trips through the strict schema
    assert (res.total_input_tokens, res.total_output_tokens) == (700, 350) and res.model_id == "us.anthropic.claude-sonnet-5-5"


def test_every_agent_gets_the_same_snapshot_id_decision_time_and_version() -> None:
    snap, p = snap_with(), Scripted()
    res = run(snap, p)
    assert {e.snapshot_id for e in res.executions} == {snap.snapshot_id} and res.snapshot_id == snap.snapshot_id
    assert {e.decision_time for e in res.executions} == {snap.decision_time} and res.decision_time == snap.decision_time
    assert {e.schema_version for e in res.executions} == {"2"} == {res.schema_version}
    assert len(p.calls) == 7
    for _, _, user in p.calls:  # the packet each agent actually read
        pk = packet(user)
        assert (pk["snapshot_id"], pk["schema_version"], pk["decision_time"]) == (snap.snapshot_id, "2", snap.decision_time.strftime("%Y-%m-%dT%H:%M:%SZ"))


def test_agents_cannot_mutate_the_shared_snapshot() -> None:
    snap = snap_with()
    before = snap.model_dump_json()
    run(snap, Scripted())
    assert snap.model_dump_json() == before
    with pytest.raises(ValidationError):
        snap.snapshot_id = "other"  # type: ignore[misc]
    with pytest.raises((ValidationError, TypeError, AttributeError)):
        snap.timeframes[0].candles.candles[0].close = 1.0  # type: ignore[misc]


# ---------- 5: bull / bear independence ----------
def test_bull_and_bear_receive_identical_input_and_never_see_each_other() -> None:
    p = Scripted()
    run(snap_with(), p)
    bull, bear, trader = (next(c for c in p.calls if c[0] == r)[2] for r in ("bull", "bear", "trader"))
    assert bull == bear  # same snapshot digest and same analyst reports, byte for byte
    assert "BULLMARK" not in bear and "BEARMARK" not in bull and "BULL_THESIS" not in bull
    assert "BULLMARK" in trader and "BEARMARK" in trader and "DEBATE" in trader  # only the trader sees both
    assert p.roles().index("trader") == 6 and set(p.roles()[:4]) == set(ANALYSTS) and set(p.roles()[4:6]) == {"bull", "bear"}


def test_debate_synthesis_is_built_in_code_from_both_theses() -> None:
    res = run(snap_with(), Scripted({"bull": {"conviction": "high"}}))
    assert res.debate is not None and (res.debate.stronger_side, res.debate.bull_conviction, res.debate.bear_conviction) == ("bull", "high", "low")
    assert res.model_calls == 7  # no extra model call for the debate


# ---------- 6-8: footprint coverage handling ----------
def test_unverified_footprint_is_withheld_and_cannot_support_a_direction() -> None:
    snap = snap_with({"/api/footprint": all_footprints(gaps=3)})
    cov = {c.coverage for t in snap.timeframes for c in t.footprint.candles}
    assert "unverified" in cov and "verified" not in cov  # the oldest candle per timeframe is `incomplete` (pre-coverage); the rest cannot be verified
    pk = json.loads(evd.orderflow_packet(snap))
    assert all("verified_candles" not in v or v["verified_candles"] == [] for v in pk["footprint"].values())
    assert pk["footprint"]["1m"]["unverified_candles"] and "levels" not in json.dumps(pk["footprint"]["1m"]).replace("top_levels", "")
    assert not any(s.startswith("fp_verified") for s in pk["source_ids"]["reliable"]) and pk["source_ids"]["unverified"]
    # a model that claims a direction from unverified footprint is rejected, wherever it files the evidence
    for reply in ({"directional_bias": "bullish", "reliable_evidence": [ev("fp_unverified:1m")]},
                  {"directional_bias": "bullish", "reliable_evidence": [ev("candles:1m")]},  # candle volume is not orderflow
                  {"directional_bias": "bearish", "reliable_evidence": []}):
        res = run(snap, Scripted({"orderflow": reply}))
        assert res.status == "WAIT" and failed(res, "orderflow") == "GUARD_VIOLATION" and res.trader is None
    ok = run(snap, Scripted({"orderflow": {"unverified_evidence": [ev("fp_unverified:1m")]}}))
    assert ok.status == "COMPLETE" and ok.orderflow.directional_bias == "insufficient_data"  # type: ignore[union-attr]


def test_incomplete_footprint_is_labelled_incomplete_and_never_confirmed() -> None:
    snap = snap_with({"/api/klines": all_klines(volume=50.0)})
    assert {c.coverage for t in snap.timeframes for c in t.footprint.candles} == {"incomplete"}
    text = evd.orderflow_packet(snap)
    assert "INCOMPLETE" in text and "delta_buy_minus_sell" not in text
    assert "fp_incomplete:1m" in json.loads(text)["source_ids"]["incomplete"]
    bad = run(snap, Scripted({"orderflow": {"directional_bias": "bullish", "reliable_evidence": [ev("fp_incomplete:1m")]}}))
    assert failed(bad, "orderflow") == "GUARD_VIOLATION"
    good = run(snap, Scripted({"orderflow": {"incomplete_evidence": [ev("fp_incomplete:1m", "partial trades only")]}}))
    assert good.status == "COMPLETE" and good.orderflow.incomplete_evidence  # type: ignore[union-attr]


def test_verified_footprint_may_be_cited_as_reliable() -> None:
    snap = snap_with()
    assert any(c.coverage == "verified" for c in snap.timeframes[0].footprint.candles)
    assert "delta_buy_minus_sell" in evd.orderflow_packet(snap)
    res = run(snap, Scripted({"orderflow": {"directional_bias": "bullish", "reliable_evidence": [ev("fp_verified:1m")]}}))
    assert res.status == "COMPLETE" and res.orderflow.directional_bias == "bullish"  # type: ignore[union-attr]


def test_footprint_source_down_loses_live_prices_and_stops_before_any_model_call() -> None:
    """The terminal serves last/mark price and the book through /api/footprint: without it there is no live price, so the run must WAIT."""
    p = Scripted()
    res = run(snap_with({"/api/footprint": httpx.Response(404)}), p)
    assert res.status == "WAIT" and p.calls == [] and any("last price" in w for w in res.wait_reasons)


# ---------- 8-9: essential data / staleness stop the run before any model call ----------
@pytest.mark.parametrize("override,reason", [
    ({("/api/klines", "4h"): httpx.Response(404)}, "4h candles unavailable"),
    ({("/api/klines", "1h"): skip_latest("1h")}, "1h candles stale"),
    ({"/api/health": httpx.Response(200, json={"status": "ok", "feed_ok": False, "active_symbols": ["BTCUSDT"], "last_event_age_s": 1})}, "feed is unhealthy"),
])
def test_missing_or_stale_essential_data_returns_wait_without_any_model_call(override: dict, reason: str) -> None:
    p = Scripted()
    res = run(snap_with(override), p)
    assert res.status == "WAIT" and res.trader is None and p.calls == [] and res.model_calls == 0
    assert any(reason in w for w in res.wait_reasons) and all(e.status == "not_run" for e in res.executions)


# ---------- 10-11: no look-ahead, no invented indicators ----------
def test_packets_contain_only_closed_candles_and_future_candle_claims_are_rejected() -> None:
    snap = snap_with({"/api/klines": all_klines(future=3)})
    pk = json.loads(evd.analyst_packet(snap, evd.MOMENTUM_TFS))
    for tf, rows in pk["closed_candles"].items():
        last_open = max(r[0] for r in rows)
        assert last_open < snap.decision_time.strftime("%Y-%m-%dT%H:%M:%SZ"), tf
        assert all(datetime.fromisoformat(r[0].replace("Z", "+00:00")).timestamp() * 1000 + INTERVAL_MS[tf] <= NOW for r in rows)
    future = snap.decision_time.strftime("%Y-%m-%dT%H:%M:%SZ")  # open of the still-forming-or-later candle
    ev_bad = {"kind": "BOS", "direction": "bullish", "timeframe": "5m", "level": 60000.0, "candle_open_time": future}
    res = run(snap, Scripted({"structure": {"events": [ev_bad]}}))
    assert failed(res, "structure") == "GUARD_VIOLATION" and res.status == "WAIT"
    ok_time = packet(evd.analyst_packet(snap, evd.STRUCTURE_TFS))["closed_candles"]["5m"][-1][0]
    ok = {**ev_bad, "candle_open_time": ok_time}
    assert run(snap, Scripted({"structure": {"events": [ok]}})).status == "COMPLETE"


def test_snapshot_has_no_indicators_and_fabricated_values_are_rejected() -> None:
    snap = snap_with()
    assert evd.INDICATORS_ABSENT in evd.analyst_packet(snap, evd.MOMENTUM_TFS)
    for text in ("RSI is 71 so momentum is stretched", "ATR: 120.5 shows expansion", "ADX around 31"):
        res = run(snap, Scripted({"momentum": {"reasoning_summary": text}}))
        assert failed(res, "momentum") == "GUARD_VIOLATION" and res.trader is None
    assert run(snap, Scripted({"momentum": {"reasoning_summary": "RSI and ATR are unavailable in the snapshot"}})).status == "COMPLETE"


# ---------- 12-13: failures block the trader ----------
@pytest.mark.parametrize("role", ["trend", "structure", "orderflow", "momentum", "bull", "bear"])
def test_a_failed_agent_prevents_any_trader_proposal(role: str) -> None:
    p = Scripted({"trader": LONG}, fail=(role,))
    res = run(snap_with(), p)
    assert res.status == "WAIT" and res.trader is None and "trader" not in p.roles()
    assert failed(res, role) == "THROTTLED" and next(e for e in res.executions if e.agent == "trader").status == "not_run"
    assert any(f"{role} agent failed" in w for w in res.wait_reasons)
    if role in ANALYSTS:  # researchers are not even invoked without complete analyst input
        assert not {"bull", "bear"} & set(p.roles())


def test_a_failed_trader_yields_wait() -> None:
    res = run(snap_with(), Scripted(fail=("trader",)))
    assert res.status == "WAIT" and res.trader is None and res.bull is not None and failed(res, "trader") == "THROTTLED"


@pytest.mark.parametrize("reply,code", [
    ("not json at all", "INVALID_OUTPUT"),
    ('{"direction": "bullish"}', "INVALID_OUTPUT"),
    ("```json\n" + json.dumps({"direction": "sideways"}) + "\n```", "INVALID_OUTPUT"),
    ({"position_size": 1.5}, "INVALID_OUTPUT"),  # extra fields (sizing) are rejected, not ignored
    ({"supporting_evidence": [{"claim": "x", "source": "made_up_source"}]}, "GUARD_VIOLATION"),
])
def test_invalid_or_untraceable_output_is_rejected(reply: object, code: str) -> None:
    res = run(snap_with(), Scripted({"trend": reply}))
    assert res.status == "WAIT" and res.trend is None and failed(res, "trend") == code
    assert next(e for e in res.executions if e.agent == "trend").error_detail  # sanitised reason is recorded


def test_truncated_reply_is_rejected_even_if_it_parses() -> None:
    res = run(snap_with(), Scripted(stop={"trend": "max_tokens"}))
    assert failed(res, "trend") == "TRUNCATED" and res.status == "WAIT"


# ---------- trader rules ----------
def test_valid_long_proposal_is_returned_as_an_opinion_without_sizing() -> None:
    directional = {"directional_bias": "bullish", "reliable_evidence": [ev("fp_verified:1m", "verified 1m footprint delta is positive")]}  # F3: LONG needs directional orderflow
    res = run(snap_with(), Scripted({"trader": LONG, "orderflow": directional}))
    assert res.status == "COMPLETE" and res.trader.decision == "LONG" and res.trader.stop_loss == 59800.0  # type: ignore[union-attr]
    assert "not trade approvals" in res.disclaimer
    fields = set(res.trader.model_dump()) | set(AnalysisResult.model_fields)  # type: ignore[union-attr]
    assert not {"position_size", "quantity", "leverage", "probability", "win_probability", "approved"} & fields


@pytest.mark.parametrize("patch", [
    {"stop_loss": 60100.0},  # stop above a LONG entry
    {"take_profits": [59900.0]},  # target below entry
    {"entry_low": 70000.0, "entry_high": 70010.0, "stop_loss": 69900.0, "take_profits": [70500.0]},  # >10% away from last price
    {"setup_expiry_minutes": None},
    {"supporting_evidence": []},
    {"supporting_evidence": [ev("fp_unverified:1m")]},  # unverified footprint cannot support a trade
    {"win_probability": 0.8},
])
def test_unsound_trader_proposals_are_rejected(patch: dict) -> None:
    res = run(snap_with(), Scripted({"trader": {**LONG, **patch}}))
    assert res.status == "WAIT" and res.trader is None and failed(res, "trader") in ("INVALID_OUTPUT", "GUARD_VIOLATION")


def test_no_trade_with_levels_is_rejected() -> None:
    res = run(snap_with(), Scripted({"trader": {"stop_loss": 59000.0}}))
    assert res.status == "WAIT" and failed(res, "trader") == "INVALID_OUTPUT"
