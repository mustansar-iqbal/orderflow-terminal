"""Rarely-taken runtime branches: agent guards, stage failure isolation, evidence packets, collector/parser/client edge cases, API and provider guards.
Offline: fake terminal over httpx.MockTransport, scripted providers; conftest blocks sockets."""
from __future__ import annotations

import json
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

import orderflow_ai.analysis as analysis_module
import orderflow_ai.main as main_module
from orderflow_ai import evidence as evd
from orderflow_ai.agents import _pools, check_report, run_agent
from orderflow_ai.analysis_schemas import StructureReport, Thesis, TraderProposal
from orderflow_ai.config import Settings
from orderflow_ai.parsers import no_datum, parse_footprint
from orderflow_ai.providers.bedrock import BedrockProvider
from orderflow_ai.providers.exceptions import UnexpectedProviderError
from orderflow_ai.snapshot import MarketSnapshot
from orderflow_ai.terminal_client import TerminalClient
from tests.analysis_helpers import LONG, Scripted, all_klines, default_reply, run, snap_with
from tests.fake_terminal import NOW, Terminal, footprint, health, make_client
from tests.test_bedrock_provider import USER
from tests.test_collector import collect


def without_last_price(snap: MarketSnapshot) -> MarketSnapshot:
    return snap.model_copy(update={"context": snap.context.model_copy(update={"last_price": no_datum("last price unavailable")})})


# ---------- agents.py ----------
def test_non_json_lines_in_an_input_text_are_skipped_when_pooling_numbers() -> None:
    pools = _pools('prose with a brace { that is not json\n{"best_bid": 59999.5}')
    assert 59999.5 in pools["price"][""]


def test_thesis_must_come_from_the_matching_researcher_role() -> None:
    snap = snap_with()
    thesis = Thesis.model_validate({**default_reply("bull", evd.digest_packet(snap)), "side": "bear"})
    with pytest.raises(ValueError, match="thesis side does not match the agent role"):
        check_report("bull", thesis, snap)


def test_structure_levels_need_a_reference_price() -> None:
    snap = snap_with()
    report = StructureReport.model_validate({**default_reply("structure", evd.digest_packet(snap)), "invalidation_levels": [60000.0]})
    check_report("structure", report, snap)  # sane with a last price
    with pytest.raises(ValueError, match="no reference price to sanity-check structure levels"):
        check_report("structure", report, without_last_price(snap))


def test_trader_proposal_needs_a_reference_price() -> None:
    snap = snap_with()
    proposal = TraderProposal.model_validate({**default_reply("trader", evd.digest_packet(snap)), **LONG})
    with pytest.raises(ValueError, match="no reference price to sanity-check the proposal"):
        check_report("trader", proposal, without_last_price(snap))


def test_unexpected_exception_from_the_provider_factory_becomes_a_sanitised_failure() -> None:
    def factory() -> Any:
        raise RuntimeError("secret internal detail")

    result = run_agent(factory, "trend", snap_with(), "{}")
    assert result.report is None and result.execution.status == "failed" and result.execution.error_code == "UNEXPECTED"
    assert "secret" not in (result.execution.error_detail or "")


# ---------- analysis.py ----------
def test_a_job_that_raises_unexpectedly_is_marked_failed_and_never_yields_a_proposal(monkeypatch: pytest.MonkeyPatch) -> None:
    def exploding_agent(*_a: Any, **_k: Any) -> None:
        raise RuntimeError("worker crashed")

    monkeypatch.setattr(analysis_module, "run_agent", exploding_agent)
    res = run(snap_with(), Scripted())
    assert res.status == "WAIT" and res.trader is None
    assert {e.error_code for e in res.executions if e.status == "failed"} == {"UNEXPECTED"}


# ---------- evidence.py ----------
def test_historical_id_gaps_note_is_used_when_some_footprint_candles_are_still_verified() -> None:
    snap = snap_with()
    gapped = tuple(t.model_copy(update={"footprint": t.footprint.model_copy(update={"id_gaps": 2})}) for t in snap.timeframes)
    snap = snap.model_copy(update={"timeframes": gapped})
    quality = evd.snapshot_quality(snap)
    assert any(r.footprint_verified for r in quality.timeframes)
    assert any("2 historical aggTrade id gap(s)" in n for n in quality.notes)


def test_preflight_waits_when_a_timeframe_has_too_few_closed_candles() -> None:
    reasons = evd.preflight(snap_with({"/api/klines": all_klines(n=5)}))
    assert any(f"only {n} closed candles" in r for r in reasons for n in range(1, evd.MIN_CANDLES))


def test_live_context_reports_unavailable_liquidations_with_the_reason() -> None:
    snap = snap_with({"/api/liquidations": httpx.Response(404)})
    assert not snap.context.liquidations.available
    assert "unavailable" in evd.live_context(snap)["liquidations"]


def test_analyst_packet_can_carry_the_forming_candle_as_price_context_only() -> None:
    packet = json.loads(evd.analyst_packet(snap_with(), {"1h": 3}, forming=True))
    assert "forming_candle_price_context_only" in packet and "forming_candle_price_context_only" not in json.loads(evd.analyst_packet(snap_with(), {"1h": 3}))


# ---------- collector.py ----------
@pytest.mark.parametrize("payload", [[], {"feed_ok": "yes", "active_symbols": []}, {"feed_ok": True}, {"feed_ok": True, "active_symbols": "BTCUSDT"}])
def test_malformed_health_payload_marks_only_the_feed_unavailable(payload: Any) -> None:
    term = Terminal()
    term.overrides["/api/health"] = httpx.Response(200, json=payload)
    snap = collect(term)
    assert not snap.context.feed.available and any(e.startswith("health:") and "expected {feed_ok" in e for e in snap.errors)
    assert snap.context.last_price.available  # other sources are unaffected


def test_well_formed_health_payload_reports_the_feed() -> None:
    term = Terminal()
    term.overrides["/api/health"] = httpx.Response(200, json=health())
    assert collect(term).context.feed.feed_ok is True


# ---------- parsers.py ----------
def test_footprint_candles_with_missing_keys_or_wrong_types_are_excluded() -> None:
    p = footprint("1m", NOW)
    baseline = len(parse_footprint(p, "1m", NOW, 60).candles)
    p["footprint"][1] = {"t": p["footprint"][1]["t"]}  # KeyError: no trades / ohlc / levels
    p["footprint"][2] = "not-an-object"  # TypeError
    assert len(parse_footprint(p, "1m", NOW, 60).candles) == baseline - 2


# ---------- terminal_client.py ----------
def test_unparsable_retry_after_falls_back_to_one_second() -> None:
    term, n = Terminal(), {"n": 0}

    def limited(req: httpx.Request) -> httpx.Response:
        n["n"] += 1
        return httpx.Response(429, headers={"Retry-After": "Wed, 21 Oct 2026 07:28:00 GMT"}) if n["n"] == 1 else httpx.Response(200, json=health())
    term.overrides["/api/health"] = limited
    client, sleeps = make_client(term)
    assert client.get("/api/health").attempts == 2 and sleeps == [1.0]


def test_client_refuses_to_loop_forever_when_no_attempt_is_allowed() -> None:
    s = Settings().model_copy(update={"terminal_max_retries": -1})  # bypasses validation (ge=0) to reach the defensive end of the retry loop
    client = TerminalClient(s, transport=httpx.MockTransport(Terminal()))
    with pytest.raises(AssertionError, match="unreachable"):
        client.get("/api/health")
    client.close()


# ---------- providers/bedrock.py ----------
def test_provider_raises_a_sanitised_error_when_no_attempt_is_allowed() -> None:
    s = Settings(bedrock_enabled=True).model_copy(update={"bedrock_max_retries": -1})  # bypasses validation (ge=0) to reach the defensive end of the loop
    with pytest.raises(UnexpectedProviderError):
        BedrockProvider(s).generate(system="s", messages=USER)


# ---------- main.py ----------
def test_enabled_bedrock_with_incomplete_settings_is_not_configured() -> None:
    s = Settings(bedrock_enabled=True).model_copy(update={"aws_profile": ""})
    status = main_module.provider_status(s)
    assert status.state == "not_configured" and "incomplete" in status.detail


def test_default_client_and_provider_factories_build_lazily_without_any_network_or_aws_call() -> None:
    client = main_module._new_client()
    client.close()
    assert isinstance(client, TerminalClient)
    assert isinstance(main_module._new_provider(), BedrockProvider)


def test_second_snapshot_request_while_one_is_running_is_rejected_with_409() -> None:
    assert main_module._collect_lock.acquire(blocking=False)
    try:
        r = TestClient(main_module.app).post("/snapshots")
    finally:
        main_module._collect_lock.release()
    assert r.status_code == 409
