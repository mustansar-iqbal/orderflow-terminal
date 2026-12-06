"""Safety proof: this service cannot place real orders, hold exchange credentials, use a local LLM, or touch the live backend."""
from __future__ import annotations

import ast
import os
import re
from pathlib import Path

import pytest
from pydantic import ValidationError

from orderflow_ai.config import Settings

PKG = Path(__file__).resolve().parents[1] / "orderflow_ai"
SOURCES = {p: p.read_text() for p in sorted(PKG.rglob("*.py"))}

# Binance trading / account / user-data surface and credential handling. Public market-data GETs are the only Binance access ever allowed.
EXECUTION_MARKERS = [
    "/fapi/v1/order", "/fapi/v1/batchorders", "/fapi/v1/leverage", "/fapi/v1/margintype", "/fapi/v1/positionmargin",
    "/fapi/v2/account", "/fapi/v3/account", "/fapi/v2/positionrisk", "/fapi/v3/positionrisk", "/fapi/v1/listenkey",
    "x-mbx-apikey", "neworder", "newclientorderid", "binance_api", "binance_secret", "api_secret", "apisecret", "signature=",
]
FORBIDDEN_IMPORT_ROOTS = {
    "hmac", "binance", "ccxt",  # signing / exchange SDKs
    "ollama", "llama_cpp", "transformers", "torch", "openai", "anthropic",  # local or non-approved inference
    "app",  # the live backend's package: the AI service must never import it
}
# Phase 1: the AWS SDK is allowed in exactly one module (paths relative to the package). Everywhere else it is still forbidden.
AWS_SDK_ROOTS = {"boto3", "botocore"}
AWS_SDK_ALLOWED_MODULES = {"providers/bedrock.py"}
STATIC_AWS_KEY_MARKERS = ["aws_access_key_id", "aws_secret_access_key", "aws_session_token"]


def aws_sdk_violations(sources: dict[str, str]) -> dict[str, set[str]]:
    """sources: package-relative posix path -> source text. Returns modules importing boto3/botocore that are not explicitly approved."""
    return {rel: bad for rel, t in sources.items() if rel not in AWS_SDK_ALLOWED_MODULES and (bad := imported_roots(t) & AWS_SDK_ROOTS)}


def hits(text: str, markers: list[str]) -> list[str]:
    low = text.lower()
    return [m for m in markers if m in low]


def imported_roots(source: str) -> set[str]:
    roots: set[str] = set()
    for node in ast.walk(ast.parse(source)):
        if isinstance(node, ast.Import):
            roots |= {a.name.split(".")[0] for a in node.names}
        elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
            roots.add(node.module.split(".")[0])
    return roots


def test_scanner_is_not_vacuous() -> None:
    assert SOURCES, "no source files found: the scans below would pass trivially"
    assert hits("requests.post(BASE + '/fapi/v1/order', headers={'X-MBX-APIKEY': k})", EXECUTION_MARKERS)
    assert imported_roots("import hmac\nfrom app.core.hub import Hub") == {"hmac", "app"}


def test_no_order_endpoint_or_exchange_credential_in_source() -> None:
    found = {p.name: h for p, t in SOURCES.items() if (h := hits(t, EXECUTION_MARKERS))}
    assert not found, f"execution/credential markers found: {found}"


def test_no_forbidden_imports() -> None:
    found = {p.name: bad for p, t in SOURCES.items() if (bad := imported_roots(t) & FORBIDDEN_IMPORT_ROOTS)}
    assert not found, f"forbidden imports: {found}"


def test_aws_sdk_only_in_bedrock_provider_module() -> None:
    rel = {p.relative_to(PKG).as_posix(): t for p, t in SOURCES.items()}
    assert "botocore" in imported_roots(rel["providers/bedrock.py"])  # sanity: the approved module really is the one importing the SDK
    assert not aws_sdk_violations(rel), f"AWS SDK imported outside the approved module: {aws_sdk_violations(rel)}"


@pytest.mark.parametrize("rel", ["main.py", "config.py", "providers/base.py", "providers/exceptions.py", "providers/other.py"])
@pytest.mark.parametrize("src", ["import boto3", "from boto3 import Session", "import botocore.config", "from botocore.exceptions import ClientError",
                                 "def f():\n    import boto3\n    return boto3"])
def test_aws_sdk_import_in_unrelated_module_fails_the_scan(rel: str, src: str) -> None:
    assert aws_sdk_violations({rel: src}), "the scanner must reject boto3/botocore anywhere except providers/bedrock.py"
    assert not aws_sdk_violations({"providers/bedrock.py": src})  # ...and only there


def test_no_static_aws_keys_in_source() -> None:
    found = {p.name: h for p, t in SOURCES.items() if (h := hits(t, STATIC_AWS_KEY_MARKERS))}
    assert not found, f"static AWS credential parameters are not allowed: {found}"
    assert not [p.name for p, t in SOURCES.items() if re.search(r"\bAKIA[0-9A-Z]{16}\b", t)], "AWS access key id literal found"


def test_no_local_llm_references() -> None:
    found = {p.name: h for p, t in SOURCES.items() if (h := hits(t, ["ollama", "11434", "llama.cpp", "gguf"]))}
    assert not found, f"local-LLM references are not allowed: {found}"


def test_no_exchange_credentials_in_requirements() -> None:
    req = (PKG.parent / "requirements-ai.txt").read_text().lower()
    assert not re.search(r"^(python-binance|binance|ccxt|ollama|openai|anthropic)\b", req, re.M), "exchange SDKs and non-approved LLM clients are not allowed"
    assert re.search(r"^boto3==\d+\.\d+\.\d+\b", req, re.M), "boto3 must be pinned"


@pytest.mark.parametrize("field,value", [("execution_mode", "LIVE"), ("execution_mode", "paper"), ("symbol", "ETHUSDT")])
def test_settings_reject_live_mode_and_other_symbols(field: str, value: str) -> None:
    with pytest.raises(ValidationError):
        Settings(**{field: value})


def test_settings_reject_live_mode_from_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AI_EXECUTION_MODE", "LIVE")
    with pytest.raises(ValidationError):
        Settings()


def test_confirmed_aws_profile_is_permitted() -> None:
    assert Settings(aws_profile="refocusai").aws_profile == "refocusai"


@pytest.mark.parametrize("profile", ["default", "RefocusAI", " refocusai ", "refocusai2", "prod", ""])
def test_any_other_aws_profile_is_blocked(profile: str) -> None:
    with pytest.raises(ValidationError):
        Settings(aws_profile=profile)


def test_defaults_are_safe(monkeypatch: pytest.MonkeyPatch) -> None:
    for k in [k for k in os.environ if k.startswith("AI_")]:
        monkeypatch.delenv(k, raising=False)
    s = Settings()
    assert (s.execution_mode, s.symbol, s.port, s.bedrock_enabled) == ("PAPER", "BTCUSDT", 8100, False)


# ---------- Phase 2: the collector may only perform read-only GETs against the terminal backend ----------
REL_SOURCES = {p.relative_to(PKG).as_posix(): t for p, t in SOURCES.items()}
COLLECTOR_MODULES = {"collector.py", "parsers.py", "snapshot.py", "terminal_client.py"}
NON_GET_VERBS = {"post", "put", "delete", "patch", "request", "send", "stream"}
EXCHANGE_HOSTS = ["binance.com", "fapi.binance", "stream.binance", "binance.vision", "wss://", "ws://"]


def non_get_calls(sources: dict[str, str]) -> dict[str, set[str]]:
    """Any `<obj>.post/put/delete/patch/request/send/stream(...)` call. main.py is excluded: its `@app.post` route decorator is pinned by the route-surface test."""
    out: dict[str, set[str]] = {}
    for rel, t in sources.items():
        if rel == "main.py":
            continue
        bad = {n.func.attr for n in ast.walk(ast.parse(t)) if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr in NON_GET_VERBS}
        if bad:
            out[rel] = bad
    return out


def httpx_outside_client(sources: dict[str, str]) -> set[str]:
    return {rel for rel, t in sources.items() if rel != "terminal_client.py" and "httpx" in imported_roots(t)}


def provider_imports_in_collector(sources: dict[str, str]) -> set[str]:
    bad = set()
    for rel, t in sources.items():
        if rel in COLLECTOR_MODULES:
            for n in ast.walk(ast.parse(t)):
                if isinstance(n, ast.ImportFrom) and n.module and n.module.startswith("orderflow_ai.providers"):
                    bad.add(rel)
                if isinstance(n, ast.ImportFrom) and n.module == "orderflow_ai" and any(a.name == "providers" for a in n.names):
                    bad.add(rel)
                if isinstance(n, ast.Import) and any(a.name.startswith("orderflow_ai.providers") for a in n.names):
                    bad.add(rel)
    return bad


def test_phase2_modules_exist_and_are_scanned() -> None:
    assert COLLECTOR_MODULES <= set(REL_SOURCES)


def test_collector_has_no_non_get_http_calls() -> None:
    assert non_get_calls(REL_SOURCES) == {}


def test_only_the_terminal_client_uses_httpx() -> None:
    assert httpx_outside_client(REL_SOURCES) == set()


def test_collector_never_imports_an_llm_provider() -> None:
    assert provider_imports_in_collector(REL_SOURCES) == set()



def test_no_direct_exchange_or_websocket_access() -> None:
    """All market data goes through the terminal backend's HTTP API: no Binance host or websocket URL anywhere in the package."""
    assert {rel: hits(t, EXCHANGE_HOSTS) for rel, t in REL_SOURCES.items() if hits(t, EXCHANGE_HOSTS)} == {}


def test_collector_modules_do_not_import_the_terminal_backend() -> None:
    for rel in COLLECTOR_MODULES:
        assert not imported_roots(REL_SOURCES[rel]) & {"app", "backend"}, rel


@pytest.mark.parametrize("src,detector", [
    ("import httpx\nc = httpx.Client()\nc.post('/api/order')\n", lambda t: non_get_calls({"x.py": t})),
    ("import httpx\nhttpx.Client().request('DELETE', '/x')\n", lambda t: non_get_calls({"x.py": t})),
    ("import httpx\n", lambda t: httpx_outside_client({"collector.py": t})),
    ("from orderflow_ai.providers.bedrock import BedrockProvider\n", lambda t: provider_imports_in_collector({"collector.py": t})),
    ("from orderflow_ai import providers\n", lambda t: provider_imports_in_collector({"parsers.py": t})),
])
def test_phase2_detectors_are_not_vacuous(src: str, detector) -> None:
    assert detector(src)


def test_phase2_marker_scan_catches_exchange_hosts_and_orders() -> None:
    assert hits("url = 'https://fapi.binance.com/fapi/v1/time'", EXCHANGE_HOSTS) and hits("ws = 'wss://fstream'", EXCHANGE_HOSTS)
    assert hits("client.post('/fapi/v1/order')", EXECUTION_MARKERS)
