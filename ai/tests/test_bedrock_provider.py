"""Bedrock provider tests. Everything is mocked: no AWS credentials needed, no network (conftest.py blocks sockets)."""
from __future__ import annotations

import logging
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

import boto3
import pytest
from botocore.exceptions import (ClientError, ConnectTimeoutError, EndpointConnectionError, NoCredentialsError, ProfileNotFound,
                                 ReadTimeoutError)
from fastapi.testclient import TestClient
from pydantic import ValidationError

from orderflow_ai import main as main_module
from orderflow_ai.config import Settings
from orderflow_ai.providers.base import Message
from orderflow_ai.providers.bedrock import BedrockProvider, parse_converse
from orderflow_ai.providers.exceptions import (AccessDeniedError, CredentialsUnavailableError, InvalidRequestError, InvalidResponseError,
                                               ModelNotFoundError, ProviderDisabledError, ProviderError, ProviderTimeoutError,
                                               ServiceUnavailableError, ThrottledError, UnexpectedProviderError)

AI_DIR = Path(__file__).resolve().parents[1]
SECRET = "SECRET-TOKEN-abc123 arn:aws:iam::123456789012:role/x"
USER = [Message(role="user", text="PROMPT-TEXT-xyz")]


# ---------- fakes ----------
class FakeCreds:
    def __init__(self, method: str = "sso") -> None:
        self.method = method


class FakeClient:
    def __init__(self, outcomes: list[Any]) -> None:
        self.outcomes, self.calls = list(outcomes), []

    def converse(self, **kw: Any) -> Any:
        self.calls.append(kw)
        o = self.outcomes.pop(0)
        if isinstance(o, Exception):
            raise o
        return o


class FakeSession:
    def __init__(self, client: FakeClient, creds: Any = "default") -> None:
        self._client, self.creds, self.client_args = client, FakeCreds() if creds == "default" else creds, []

    def get_credentials(self) -> Any:
        if isinstance(self.creds, Exception):
            raise self.creds
        return self.creds

    def client(self, *a: Any, **kw: Any) -> FakeClient:
        self.client_args.append((a, kw))
        return self._client


def ok(text: str = "hello", **extra: Any) -> dict[str, Any]:
    return {"output": {"message": {"role": "assistant", "content": [{"text": text}]}}, "stopReason": "end_turn",
            "usage": {"inputTokens": 11, "outputTokens": 7, "totalTokens": 18}, "ResponseMetadata": {"RequestId": "rid-1"}, **extra}


def aws_error(code: str) -> ClientError:
    return ClientError({"Error": {"Code": code, "Message": SECRET}, "ResponseMetadata": {"RequestId": "rid-err"}}, "Converse")


def make(outcomes: list[Any], creds: Any = "default", **kw: Any) -> tuple[BedrockProvider, FakeClient, FakeSession, list[float], list[tuple[str, str]]]:
    client, sleeps, factory_calls = FakeClient(outcomes), [], []
    session = FakeSession(client, creds)

    def factory(profile: str, region: str) -> FakeSession:
        factory_calls.append((profile, region))
        return session

    p = BedrockProvider(Settings(bedrock_enabled=True, **kw), session_factory=factory, sleep=sleeps.append)
    return p, client, session, sleeps, factory_calls


# ---------- configuration ----------
def test_defaults_are_exact_and_disabled(monkeypatch: pytest.MonkeyPatch) -> None:
    for k in [k for k in os.environ if k.startswith("AI_")]:
        monkeypatch.delenv(k)
    s = Settings()
    assert (s.bedrock_enabled, s.provider, s.aws_profile, s.aws_region, s.bedrock_model_id) == (
        False, "bedrock", "refocusai", "us-east-2", "us.anthropic.claude-sonnet-5-5")
    assert (s.bedrock_max_tokens, s.bedrock_timeout_seconds, s.bedrock_max_retries) == (1024, 30, 1)


def test_settings_come_from_ai_env_vars(monkeypatch: pytest.MonkeyPatch) -> None:
    for k, v in {"AI_BEDROCK_ENABLED": "true", "AI_BEDROCK_MAX_TOKENS": "2048", "AI_BEDROCK_TIMEOUT_SECONDS": "10", "AI_BEDROCK_MAX_RETRIES": "2"}.items():
        monkeypatch.setenv(k, v)
    s = Settings()
    assert (s.bedrock_enabled, s.bedrock_max_tokens, s.bedrock_timeout_seconds, s.bedrock_max_retries) == (True, 2048, 10, 2)


@pytest.mark.parametrize("kw", [
    {"bedrock_model_id": "anthropic.claude-sonnet-5-5"},  # base model ID, not the approved inference profile
    {"bedrock_model_id": "global.anthropic.claude-sonnet-5-5"},  # global profile is not approved
    {"bedrock_model_id": "us.anthropic.claude-3-haiku"}, {"bedrock_model_id": ""},
    {"aws_region": "us-east-1"}, {"aws_region": "eu-west-1"},
    {"provider": "openai"}, {"provider": "ollama"},
    {"bedrock_max_tokens": 0}, {"bedrock_max_tokens": 4097}, {"bedrock_timeout_seconds": 0}, {"bedrock_timeout_seconds": 121},
    {"bedrock_max_retries": -1}, {"bedrock_max_retries": 4},
])
def test_invalid_configuration_is_rejected(kw: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        Settings(**kw)


def test_invalid_model_id_from_env_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AI_BEDROCK_MODEL_ID", "some.other-model")
    with pytest.raises(ValidationError):
        Settings()


# ---------- request construction ----------
def test_success_builds_converse_request_and_normalises_response() -> None:
    p, client, session, _, factory_calls = make([ok("answer")])
    r = p.generate(system="SYS", messages=[Message(role="user", text="hi"), Message(role="assistant", text="yo"), Message(role="user", text="again")])
    assert (r.text, r.stop_reason, r.model_id, r.request_id) == ("answer", "end_turn", "us.anthropic.claude-sonnet-5-5", "rid-1")
    assert (r.usage.input_tokens, r.usage.output_tokens, r.usage.total_tokens) == (11, 7, 18)
    assert r.latency_ms >= 0
    (call,) = client.calls
    assert call == {"modelId": "us.anthropic.claude-sonnet-5-5", "system": [{"text": "SYS"}], "inferenceConfig": {"maxTokens": 1024},
                    "messages": [{"role": "user", "content": [{"text": "hi"}]}, {"role": "assistant", "content": [{"text": "yo"}]},
                                 {"role": "user", "content": [{"text": "again"}]}]}
    assert factory_calls == [("refocusai", "us-east-2")]
    (args, kw), = session.client_args
    assert args == ("bedrock-runtime",) and kw["region_name"] == "us-east-2"
    cfg = kw["config"]
    assert (cfg.connect_timeout, cfg.read_timeout, cfg.retries["total_max_attempts"]) == (30, 30, 1)  # SDK-level retry disabled


def test_blank_system_prompt_is_omitted_and_max_tokens_and_timeout_are_configurable() -> None:
    p, client, session, *_ = make([ok()], bedrock_max_tokens=256, bedrock_timeout_seconds=5)
    p.generate(system="  ", messages=USER)
    assert "system" not in client.calls[0] and client.calls[0]["inferenceConfig"] == {"maxTokens": 256}
    assert session.client_args[0][1]["config"].read_timeout == 5


@pytest.mark.parametrize("msgs", [[], [Message(role="assistant", text="x")]])
def test_invalid_message_list_is_rejected_without_calling_aws(msgs: list[Message]) -> None:
    p, client, _, _, factory_calls = make([])
    with pytest.raises(InvalidRequestError):
        p.generate(system="s", messages=msgs)
    assert not client.calls and not factory_calls


# ---------- response parsing ----------
def test_non_text_blocks_skipped_and_text_blocks_joined() -> None:
    resp = ok(); resp["output"]["message"]["content"] = [{"reasoningContent": {"x": 1}}, {"text": "a"}, {"text": "b"}]
    assert parse_converse(resp, "m", 1).text == "ab"


def test_missing_usage_is_none_not_zero() -> None:
    resp = ok(); del resp["usage"], resp["stopReason"], resp["ResponseMetadata"]
    r = parse_converse(resp, "m", 1)
    assert (r.usage.input_tokens, r.usage.output_tokens, r.usage.total_tokens, r.stop_reason, r.request_id) == (None,) * 5


def test_garbage_usage_values_become_none() -> None:
    r = parse_converse(ok(usage={"inputTokens": "5", "outputTokens": -1, "totalTokens": True}), "m", 1)
    assert (r.usage.input_tokens, r.usage.output_tokens, r.usage.total_tokens) == (None, None, None)


@pytest.mark.parametrize("resp", [
    {}, None, "text", [], {"output": None}, {"output": {}}, {"output": {"message": None}}, {"output": {"message": {}}},
    {"output": {"message": {"content": None}}}, {"output": {"message": {"content": []}}},  # empty
    {"output": {"message": {"content": [{"text": "   "}]}}}, {"output": {"message": {"content": [{"toolUse": {}}]}}},
    {"output": {"message": {"content": [{"text": 5}]}}},
])
def test_malformed_empty_or_incomplete_response_raises_invalid_response(resp: Any) -> None:
    p, client, *_ = make([resp, resp, resp])
    with pytest.raises(InvalidResponseError):
        p.generate(system="s", messages=USER)
    assert len(client.calls) == 1  # never retried, never fabricated


# ---------- error mapping and retries ----------
@pytest.mark.parametrize("exc,expected,retryable", [
    (aws_error("ExpiredTokenException"), CredentialsUnavailableError, False),
    (aws_error("UnrecognizedClientException"), CredentialsUnavailableError, False),
    (aws_error("AccessDeniedException"), AccessDeniedError, False),
    (aws_error("ResourceNotFoundException"), ModelNotFoundError, False),
    (aws_error("ValidationException"), InvalidRequestError, False),
    (aws_error("ThrottlingException"), ThrottledError, True),
    (aws_error("ServiceQuotaExceededException"), ThrottledError, True),
    (aws_error("ModelTimeoutException"), ProviderTimeoutError, True),
    (aws_error("ServiceUnavailableException"), ServiceUnavailableError, True),
    (aws_error("InternalServerException"), ServiceUnavailableError, True),
    (aws_error("SomethingNew"), UnexpectedProviderError, False),
    (ReadTimeoutError(endpoint_url="https://x"), ProviderTimeoutError, True),
    (ConnectTimeoutError(endpoint_url="https://x"), ProviderTimeoutError, True),
    (EndpointConnectionError(endpoint_url="https://x"), ServiceUnavailableError, True),
    (NoCredentialsError(), CredentialsUnavailableError, False),
    (RuntimeError(SECRET), UnexpectedProviderError, False),
])
def test_error_mapping_sanitisation_and_retry_policy(exc: Exception, expected: type[ProviderError], retryable: bool,
                                                     caplog: pytest.LogCaptureFixture) -> None:
    p, client, _, sleeps, _ = make([exc] * 5, bedrock_max_retries=2)
    with caplog.at_level(logging.DEBUG), pytest.raises(expected) as ei:
        p.generate(system="s", messages=USER)
    e = ei.value
    assert type(e) is expected and e.retryable is retryable
    assert len(client.calls) == (3 if retryable else 1)  # 1 + max_retries, or exactly one for non-retryable
    assert len(sleeps) == (2 if retryable else 0)
    assert "SECRET" not in str(e) and "arn:" not in str(e) and e.__cause__ is None and e.__suppress_context__
    assert "SECRET" not in caplog.text and "PROMPT-TEXT" not in caplog.text  # diagnostics logged, but no raw SDK text or prompt


def test_error_log_keeps_useful_diagnostics(caplog: pytest.LogCaptureFixture) -> None:
    p, *_ = make([aws_error("AccessDeniedException")])
    with caplog.at_level(logging.WARNING), pytest.raises(AccessDeniedError):
        p.generate(system="s", messages=USER)
    assert "ACCESS_DENIED" in caplog.text and "AccessDeniedException" in caplog.text and "rid-err" in caplog.text


def test_retry_is_bounded_and_recovers() -> None:
    p, client, _, sleeps, _ = make([aws_error("ThrottlingException"), ok("second try")])
    assert p.generate(system="s", messages=USER).text == "second try"
    assert len(client.calls) == 2 and len(sleeps) == 1


def test_default_one_retry_then_gives_up() -> None:
    p, client, _, sleeps, _ = make([aws_error("ThrottlingException")] * 10)
    with pytest.raises(ThrottledError):
        p.generate(system="s", messages=USER)
    assert len(client.calls) == 2 and len(sleeps) == 1


def test_zero_retries_means_single_attempt() -> None:
    p, client, *_ = make([ReadTimeoutError(endpoint_url="x")] * 3, bedrock_max_retries=0)
    with pytest.raises(ProviderTimeoutError):
        p.generate(system="s", messages=USER)
    assert len(client.calls) == 1


def test_no_model_fallback_on_failure() -> None:
    p, client, _, _, _ = make([aws_error("ResourceNotFoundException")] + [aws_error("ThrottlingException")] * 3, bedrock_max_retries=2)
    with pytest.raises(ModelNotFoundError):
        p.generate(system="s", messages=USER)
    with pytest.raises(ThrottledError):
        p.generate(system="s", messages=USER)
    assert len(client.calls) == 4 and {c["modelId"] for c in client.calls} == {"us.anthropic.claude-sonnet-5-5"}


# ---------- credentials ----------
@pytest.mark.parametrize("creds", [None, FakeCreds("env"), FakeCreds("shared-credentials-file"), FakeCreds("iam-role"), NoCredentialsError()])
def test_missing_or_non_sso_credentials_are_rejected_and_client_never_built(creds: Any) -> None:
    p, client, session, sleeps, _ = make([ok()], creds=creds)
    with pytest.raises(CredentialsUnavailableError):
        p.generate(system="s", messages=USER)
    assert not session.client_args and not client.calls and not sleeps


def test_missing_profile_is_a_sanitised_credentials_error() -> None:
    def factory(profile: str, region: str) -> Any:
        raise ProfileNotFound(profile=profile)

    with pytest.raises(CredentialsUnavailableError):
        BedrockProvider(Settings(bedrock_enabled=True), session_factory=factory).generate(system="s", messages=USER)


# ---------- lazy / disabled / isolation ----------
def test_disabled_provider_refuses_without_touching_aws() -> None:
    calls: list[Any] = []
    p = BedrockProvider(Settings(), session_factory=lambda *a: calls.append(a))
    with pytest.raises(ProviderDisabledError):
        p.generate(system="s", messages=USER)
    assert not calls


def test_construction_is_lazy_and_client_is_reused() -> None:
    p, client, session, _, factory_calls = make([ok(), ok()])
    assert not factory_calls  # constructing the provider made no AWS/session call
    p.generate(system="s", messages=USER); p.generate(system="s", messages=USER)
    assert len(factory_calls) == 1 and len(session.client_args) == 1 and len(client.calls) == 2


def test_default_factory_uses_explicit_profile_and_region(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[dict[str, Any]] = []
    fake = FakeSession(FakeClient([ok()]))
    monkeypatch.setattr(boto3, "Session", lambda **kw: (seen.append(kw), fake)[1])
    BedrockProvider(Settings(bedrock_enabled=True)).generate(system="s", messages=USER)
    assert seen == [{"profile_name": "refocusai", "region_name": "us-east-2"}]


def _forbid_aws(monkeypatch: pytest.MonkeyPatch) -> None:
    def boom(*_a: Any, **_k: Any) -> None:
        raise AssertionError("AWS session/client created")

    monkeypatch.setattr(boto3, "Session", boom)
    monkeypatch.setattr(boto3, "client", boom)


def test_no_aws_calls_on_startup_or_health_even_when_bedrock_enabled(monkeypatch: pytest.MonkeyPatch) -> None:
    _forbid_aws(monkeypatch)
    monkeypatch.setattr(main_module, "settings", Settings(bedrock_enabled=True))
    with TestClient(main_module.app) as c:  # runs startup
        r = c.get("/health")
    assert r.status_code == 200 and r.json()["provider"]["state"] == "configured"
    BedrockProvider(Settings(bedrock_enabled=True))  # construction alone is also AWS-free


@pytest.mark.parametrize("module", ["orderflow_ai.main", "orderflow_ai.providers", "orderflow_ai.config", "orderflow_ai.providers.exceptions"])
def test_importing_app_does_not_load_the_aws_sdk(module: str) -> None:
    code = f"import sys, {module}; sys.exit(1 if {{'boto3', 'botocore'}} & set(sys.modules) else 0)"
    assert subprocess.run([sys.executable, "-c", code], cwd=AI_DIR).returncode == 0


def test_only_health_and_snapshot_routes_exist() -> None:
    paths = {r.path for r in main_module.app.routes if r.path not in ("/docs", "/docs/oauth2-redirect", "/openapi.json", "/redoc")}
    assert paths == {"/health", "/snapshots", "/snapshots/{snapshot_id}", "/analysis", "/analysis/{analysis_run_id}"}
