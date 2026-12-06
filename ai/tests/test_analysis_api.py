"""Phase 3 tests: API surface, cost controls, concurrency, history, provider wiring and static safety. Offline; sockets blocked by conftest."""
from __future__ import annotations

import ast
import json
import time
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

import orderflow_ai.main as main_module
from orderflow_ai import evidence as evd
from orderflow_ai.analysis import run_analysis
from orderflow_ai.analysis_schemas import AnalysisResult
from orderflow_ai.config import Settings
from orderflow_ai.providers.bedrock import BedrockProvider
from orderflow_ai.snapshot import MarketSnapshot
from tests.analysis_helpers import Scripted, all_footprints, default_reply, run, snap_with
from tests.fake_terminal import NOW, Terminal, make_client
from tests.test_bedrock_provider import FakeClient, FakeSession, ok

PKG = Path(__file__).resolve().parents[1] / "orderflow_ai"
NEW_MODULES = ("agents.py", "analysis.py", "analysis_schemas.py", "evidence.py")


@pytest.fixture
def api(monkeypatch: pytest.MonkeyPatch):
    prov = Scripted()
    monkeypatch.setattr(main_module, "settings", Settings(terminal_cache_ttl_seconds=0, snapshot_min_interval_seconds=0, analysis_min_interval_seconds=0,
                                                          analysis_store_size=2, bedrock_enabled=True))
    monkeypatch.setattr(main_module, "_new_client", lambda: make_client(Terminal())[0])
    real_collect = main_module.collect_snapshot
    monkeypatch.setattr(main_module, "collect_snapshot", lambda c, s: real_collect(c, s, clock_ms=lambda: NOW))  # fake-terminal data is pinned to NOW
    monkeypatch.setattr(main_module, "_new_provider", lambda: prov)
    monkeypatch.setattr(main_module, "_last_collect_monotonic", 0.0)
    monkeypatch.setattr(main_module, "_last_analysis_monotonic", 0.0)
    main_module._snapshots.clear()
    main_module._analyses.clear()
    return TestClient(main_module.app), prov


# ---------- API ----------
def test_post_analysis_runs_one_snapshot_and_get_returns_the_same_result(api) -> None:
    client, prov = api
    r = client.post("/analysis")
    assert r.status_code == 201
    res = AnalysisResult.model_validate(r.json())
    assert res.status == "COMPLETE" and len(prov.calls) == 7 and len(main_module._snapshots) == 1
    assert res.snapshot_id in main_module._snapshots  # the stored snapshot is the one every agent read
    assert client.get(f"/analysis/{res.analysis_run_id}").json() == r.json()
    assert client.get("/analysis/nope").status_code == 404


def test_bedrock_disabled_returns_config_error_without_collecting_or_calling_a_model(monkeypatch: pytest.MonkeyPatch) -> None:
    def boom() -> None:
        raise AssertionError("must not be reached while Bedrock is disabled")

    monkeypatch.setattr(main_module, "settings", Settings())
    monkeypatch.setattr(main_module, "_new_provider", boom)
    monkeypatch.setattr(main_module, "_new_client", boom)
    r = TestClient(main_module.app).post("/analysis")
    assert r.status_code == 503 and "AI_BEDROCK_ENABLED" in r.json()["detail"] and "No model call" in r.json()["detail"]


def test_disabled_provider_makes_every_agent_fail_without_touching_aws() -> None:
    def no_session(*_a: Any) -> None:
        raise AssertionError("boto3 session must not be created")

    res = run_analysis(snap_with(), lambda: BedrockProvider(Settings(), session_factory=no_session), Settings())
    assert res.status == "WAIT" and res.trader is None and {e.error_code for e in res.executions if e.status == "failed"} == {"PROVIDER_DISABLED"}
    assert res.model_calls == 4  # only the first stage was attempted; nothing later runs


def test_health_makes_no_provider_or_terminal_call(monkeypatch: pytest.MonkeyPatch) -> None:
    def boom() -> None:
        raise AssertionError("health must not build a provider or terminal client")

    monkeypatch.setattr(main_module, "_new_provider", boom)
    monkeypatch.setattr(main_module, "_new_client", boom)
    assert TestClient(main_module.app).get("/health").status_code == 200


def test_analysis_rate_limit_and_single_flight(api, monkeypatch: pytest.MonkeyPatch) -> None:
    client, _ = api
    monkeypatch.setattr(main_module, "settings", Settings(terminal_cache_ttl_seconds=0, snapshot_min_interval_seconds=0, analysis_min_interval_seconds=60, bedrock_enabled=True))
    assert client.post("/analysis").status_code == 201
    r = client.post("/analysis")
    assert r.status_code == 429 and "Retry-After" in r.headers
    monkeypatch.setattr(main_module, "_last_analysis_monotonic", 0.0)
    assert main_module._analysis_lock.acquire(blocking=False)
    try:
        assert client.post("/analysis").status_code == 409
    finally:
        main_module._analysis_lock.release()


def test_analysis_history_is_bounded(api) -> None:
    client, _ = api  # analysis_store_size=2
    ids = [client.post("/analysis").json()["analysis_run_id"] for _ in range(3)]
    assert list(main_module._analyses) == ids[1:]
    assert client.get(f"/analysis/{ids[0]}").status_code == 404 and client.get(f"/analysis/{ids[2]}").status_code == 200


def test_snapshot_endpoints_are_unchanged_by_analysis_work(api) -> None:
    client, prov = api
    r = client.post("/snapshots")
    assert r.status_code == 201 and r.json()["schema_version"] == "2" and prov.calls == []  # snapshot collection never calls a model
    assert client.get(f"/snapshots/{r.json()['snapshot_id']}").json() == r.json()


# ---------- cost controls / provider wiring ----------
def test_real_provider_path_uses_pinned_model_profile_region_and_token_cap() -> None:
    s = Settings(bedrock_enabled=True)
    clients: list[FakeClient] = []
    sessions: list[tuple[str, str]] = []

    class RoleClient(FakeClient):
        def converse(self, **kw: Any) -> Any:
            self.calls.append(kw)
            role = kw["system"][0]["text"].split("ROLE:")[1].split("\n")[0]
            return ok(json.dumps(default_reply(role, kw["messages"][0]["content"][0]["text"])))

    def session_factory(profile: str, region: str) -> FakeSession:
        sessions.append((profile, region))
        clients.append(RoleClient([]))
        return FakeSession(clients[-1])

    res = run_analysis(snap_with(), lambda: BedrockProvider(s, session_factory=session_factory), s)
    calls = [c for cl in clients for c in cl.calls]
    assert res.status == "COMPLETE" and len(calls) == 7 == res.model_calls
    assert {c["modelId"] for c in calls} == {"us.anthropic.claude-sonnet-5-5"} and set(sessions) == {("refocusai", "us-east-2")}
    assert {c["inferenceConfig"]["maxTokens"] for c in calls} == {s.bedrock_max_tokens} and s.bedrock_max_tokens <= 4096


def test_no_agent_level_retry_a_failure_costs_exactly_one_call() -> None:
    p = Scripted(fail=("trend",))
    res = run(snap_with(), p)
    assert p.roles().count("trend") == 1 and res.model_calls == 4  # trend failed once, other analysts ran, later stages never started


def test_agent_timeout_marks_the_agent_failed_and_does_not_wait_for_it() -> None:
    p = Scripted(delay={"trend": 1.5})
    t0 = time.monotonic()
    res = run(snap_with(), p, agent_timeout=0.3)
    assert time.monotonic() - t0 < 1.2
    assert res.status == "WAIT" and next(e for e in res.executions if e.agent == "trend").error_code == "TIMEOUT" and res.trend is None


def test_concurrency_is_bounded_by_the_setting() -> None:
    p = Scripted(delay={r: 0.05 for r in ("trend", "structure", "orderflow", "momentum", "bull", "bear", "trader")})
    res = run_analysis(snap_with(), lambda: p, Settings(analysis_max_concurrency=2))
    assert res.status == "COMPLETE" and p.max_active == 2 and len(p.calls) == 7
    p4 = Scripted(delay={r: 0.05 for r in ("trend", "structure", "orderflow", "momentum", "bull", "bear", "trader")})
    run(snap_with(), p4)
    assert 2 <= p4.max_active <= 4
    with pytest.raises(ValidationError):
        Settings(analysis_max_concurrency=5)


def test_exactly_seven_calls_no_loops_even_when_theses_disagree() -> None:
    p = Scripted({"bull": {"conviction": "high"}, "bear": {"conviction": "high"}})
    run(snap_with(), p)
    assert len(p.calls) == 7  # no debate rounds, no retries


# ---------- data-quality honesty ----------
def test_missing_orderbook_is_reported_and_orderflow_may_be_insufficient() -> None:
    snap = snap_with({"/api/footprint": all_footprints(book=None)})
    q = evd.snapshot_quality(snap)
    assert not q.order_book_available and any("order book" in n for n in q.notes)
    pk = json.loads(evd.orderflow_packet(snap))
    assert "unavailable" in pk["live_context"]["order_book"] and "book" not in pk["source_ids"]["reliable"]
    res = run(snap, Scripted())
    assert res.status == "COMPLETE" and res.orderflow.directional_bias == "insufficient_data"  # type: ignore[union-attr]
    assert "NOT prove" in json.dumps(pk["live_context"]["liquidations"]) and pk["live_context"]["funding"]["latest_only"] is True


def test_data_quality_summary_counts_coverage_per_timeframe() -> None:
    q = run(snap_with(), Scripted()).data_quality
    assert {t.timeframe for t in q.timeframes} == {"1m", "2m", "3m", "5m", "15m", "1h", "4h"} and q.last_price_available


# ---------- schema v2 ----------
def test_schema_version_2_is_required() -> None:
    snap = snap_with()
    bad = json.loads(snap.model_dump_json()) | {"schema_version": "1"}
    with pytest.raises(ValidationError):
        MarketSnapshot.model_validate(bad)
    p = Scripted()
    with pytest.raises(ValueError, match="schema_version 2"):
        run_analysis(snap.model_copy(update={"schema_version": "1"}), lambda: p, Settings())  # bypassed validation is still refused
    assert p.calls == []


# ---------- static safety of the new modules ----------
def _roots(path: Path) -> set[str]:
    out: set[str] = set()
    for n in ast.walk(ast.parse(path.read_text())):
        if isinstance(n, ast.Import):
            out |= {a.name.split(".")[0] for a in n.names}
        elif isinstance(n, ast.ImportFrom) and n.level == 0 and n.module:
            out.add(n.module.split(".")[0])
    return out


@pytest.mark.parametrize("module", NEW_MODULES)
def test_new_modules_import_no_network_exchange_backend_or_local_inference(module: str) -> None:
    allowed = {"__future__", "json", "logging", "math", "re", "time", "uuid", "typing", "unicodedata", "bisect", "collections", "concurrent", "dataclasses", "datetime", "pydantic", "orderflow_ai"}
    assert _roots(PKG / module) <= allowed, _roots(PKG / module) - allowed


def test_new_modules_only_use_the_provider_interface_never_a_concrete_provider() -> None:
    for m in NEW_MODULES:
        text = (PKG / m).read_text()
        assert "providers.bedrock" not in text and "boto3" not in text, m
    main_text = (PKG / "main.py").read_text()
    assert main_text.count("providers.bedrock") == 1  # one lazily-imported provider, no second provider, no fallback
    assert not any(w in main_text.lower() for w in ("ollama", "fallback_provider", "openai"))
