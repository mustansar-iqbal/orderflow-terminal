from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from orderflow_ai.config import Settings
from orderflow_ai.main import app, provider_status

client = TestClient(app)


def test_health_reports_paper_only_and_provider_disabled() -> None:
    r = client.get("/health")
    assert r.status_code == 200
    b = r.json()
    assert (b["status"], b["execution_mode"], b["symbol"]) == ("ok", "PAPER", "BTCUSDT")
    assert (b["provider"]["provider"], b["provider"]["state"]) == ("bedrock", "disabled")


def test_enabled_bedrock_reports_configured_without_contacting_aws_or_revealing_config() -> None:
    p = provider_status(Settings(bedrock_enabled=True))
    assert p.state == "configured" and p.provider == "bedrock"
    blob = p.model_dump_json().lower()
    assert not any(x in blob for x in ("refocusai", "us-east-2", "anthropic", "claude", "token", "secret"))


def test_health_has_no_terminal_url_or_secrets(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AI_TERMINAL_URL", "http://user:pw@localhost:8000/?token=abc")
    body = client.get("/health").text.lower()
    assert "terminal_url" not in body and "pw@" not in body and "token=abc" not in body
    assert set(client.get("/health").json()) == {"status", "service", "execution_mode", "symbol", "provider", "server_ms"}


def test_only_expected_routes_exist() -> None:
    """Phase 3 surface: /health, the manual snapshot endpoints and the manual analysis endpoints. Nothing else; the only write methods are POST /snapshots and POST /analysis."""
    routes = {(m, r.path) for r in app.routes for m in getattr(r, "methods", set()) if r.path not in ("/docs", "/docs/oauth2-redirect", "/openapi.json", "/redoc")}
    assert routes == {("GET", "/health"), ("POST", "/snapshots"), ("GET", "/snapshots/{snapshot_id}"),
                      ("POST", "/analysis"), ("GET", "/analysis/{analysis_run_id}")}


@pytest.mark.parametrize("method", ["post", "put", "delete", "patch"])
def test_write_methods_are_rejected(method: str) -> None:
    assert getattr(client, method)("/health").status_code == 405
