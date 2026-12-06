"""Phase 3.14: guard / provider diagnostics and prompt-schema limit alignment. Offline only."""
from __future__ import annotations

import logging
from typing import Any

import pytest

from orderflow_ai.agents import MAX_EXCERPT_CHARS, MAX_LOGGED_EXCERPTS, GuardViolation, metric_claim_hits
from orderflow_ai.analysis_schemas import MomentumReport
from tests.analysis_helpers import Q, Scripted, ev, run, snap_with
from tests.test_analysis import failed

LOGGER = "orderflow_ai.agents"


def detail(res: Any, role: str) -> str:
    return next(e for e in res.executions if e.agent == role).error_detail or ""


def momentum(**kw: Any) -> MomentumReport:
    base: dict[str, Any] = dict(momentum="neutral", volatility_regime="normal", overextension="none", supporting_evidence=(), contradicting_evidence=(), data_quality=Q,
                                reasoning_summary="ok")
    return MomentumReport(**{**base, **kw})  # type: ignore[arg-type]


# ---------- F1: structured guard violations ----------
@pytest.mark.parametrize("role,patch,path", [
    ("momentum", {"reasoning_summary": "price above VWAP"}, "reasoning_summary"),                                                       # top level
    ("trend", {"supporting_evidence": [ev("candles:4h", "fine"), ev("candles:4h", "RSI is 71")]}, "supporting_evidence[1].claim"),      # list of nested objects
    ("orderflow", {"missing_data": ["no book", "ok", "bullish absorption confirmed"]}, "missing_data[2]"),                               # metadata list
    ("momentum", {"indicators_unavailable": ["RSI", "EMA20 is 59800"]}, "indicators_unavailable[1]"),                                    # metadata list
    ("momentum", {"data_quality": {"level": "poor", "issues": ["fine", "VWAP acts as support"]}}, "data_quality.issues[1]"),             # nested metadata
    ("bull", {"missing_or_unreliable_data": ["EMA20 rising"]}, "missing_or_unreliable_data[0]"),
    ("trader", {"missing_data_and_limitations": ["x", "50EMA is falling"]}, "missing_data_and_limitations[1]")])
def test_f1_metric_claim_violation_reports_rule_and_exact_field_path(role: str, patch: dict, path: str, caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.WARNING, logger=LOGGER):
        res = run(snap_with(), Scripted({role: patch}))
    assert failed(res, role) == "GUARD_VIOLATION"
    assert detail(res, role) == f"metric_claim: {path}"
    assert [r.getMessage() for r in caplog.records if "guard_violation" in r.getMessage()][0].startswith(f"guard_violation agent={role} rule=metric_claim field={path} excerpt=")


def test_f1_error_detail_and_api_result_never_contain_model_text(caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.WARNING, logger=LOGGER):
        res = run(snap_with(), Scripted({"momentum": {"reasoning_summary": "VWAP ZZZMARKER is rising"}}))
    assert "zzzmarker" not in res.model_dump_json().lower()  # not in executions[].error_detail, wait_reasons or anywhere else in the API payload
    assert "zzzmarker" in caplog.text.lower()                # ...but the bounded excerpt is in the service log


def test_f1_citation_guard_is_structured_and_keeps_the_cited_text_out_of_the_api(caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.WARNING, logger=LOGGER):
        res = run(snap_with(), Scripted({"trend": {"supporting_evidence": [ev("candles:4h", "ok"), ev("fp_verified:ZZZSRC", "ok")]}}))
    assert failed(res, "trend") == "GUARD_VIOLATION" and detail(res, "trend") == "source_not_permitted: supporting_evidence[1].source"
    assert "zzzsrc" not in res.model_dump_json().lower() and "zzzsrc" in caplog.text.lower()


def test_f1_excerpts_are_collapsed_truncated_and_limited_to_three(caplog: pytest.LogCaptureFixture) -> None:
    long_claim = "price   above\tVWAP " + "very " * 35 + "strongly"
    items = [ev("candles:4h", long_claim)] * 5
    with caplog.at_level(logging.WARNING, logger=LOGGER):
        res = run(snap_with(), Scripted({"trend": {"supporting_evidence": items}}))
    assert failed(res, "trend") == "GUARD_VIOLATION"
    lines = [r.getMessage() for r in caplog.records if r.getMessage().startswith("guard_violation")]
    assert len(lines) == MAX_LOGGED_EXCERPTS == 3
    for line in lines:
        excerpt = line.split("excerpt=", 1)[1]
        assert len(excerpt.strip("'\"")) <= MAX_EXCERPT_CHARS and "..." in excerpt and "\t" not in excerpt and "  " not in excerpt
    assert detail(res, "trend").count("supporting_evidence[") == 4  # the API detail stays bounded: rule + at most 4 field paths


def test_f1_log_contains_only_offending_text_not_other_fields_or_the_rest_of_the_report(caplog: pytest.LogCaptureFixture) -> None:
    patch = {"reasoning_summary": "price above VWAP", "supporting_evidence": [ev("candles:4h", "OTHERFIELDMARK clean claim")],
             "data_quality": {"level": "good", "issues": ["OTHERISSUEMARK"]}}
    with caplog.at_level(logging.WARNING, logger=LOGGER):
        run(snap_with(), Scripted({"momentum": patch}))
    assert "otherfieldmark" not in caplog.text.lower() and "otherissuemark" not in caplog.text.lower()
    assert "AI_" not in caplog.text and "snap_" not in caplog.text and "BTCUSDT" not in caplog.text


def test_f1_guard_violation_unit_bounds_and_is_a_value_error() -> None:
    rep = momentum(reasoning_summary="price above VWAP", indicators_unavailable=("EMA20 is 59800",))
    hits = metric_claim_hits(rep)
    assert [p for p, _ in hits] == ["indicators_unavailable[0]", "reasoning_summary"] or sorted(p for p, _ in hits) == ["indicators_unavailable[0]", "reasoning_summary"]
    e = GuardViolation("momentum", "metric_claim", [(f"f[{i}]", "x " * 300) for i in range(10)])
    assert isinstance(e, ValueError) and len(e.excerpts) == 3 and all(len(t) <= MAX_EXCERPT_CHARS for _, t in e.excerpts) and len(str(e)) <= 280


def test_f1_clean_report_has_no_hits_and_behaviour_is_unchanged() -> None:
    assert metric_claim_hits(momentum(reasoning_summary="higher highs on closed candles", indicators_unavailable=("RSI", "EMA"))) == []


# ---------- F2: Bedrock INVALID_RESPONSE diagnostics ----------
from orderflow_ai.agents import run_agent  # noqa: E402
from orderflow_ai.providers.base import LLMProvider  # noqa: E402
from orderflow_ai.providers.bedrock import parse_converse  # noqa: E402
from orderflow_ai.providers.exceptions import InvalidResponseError, ThrottledError  # noqa: E402
from tests.test_bedrock_provider import USER, aws_error, make, ok  # noqa: E402

META = {"stopReason": "max_tokens", "usage": {"inputTokens": 321, "outputTokens": 1024, "totalTokens": 1345}, "ResponseMetadata": {"RequestId": "rid-abc"}}
THOUGHT = "PRIVATE-REASONING-TEXT"


def rejected(resp: Any) -> InvalidResponseError:
    with pytest.raises(InvalidResponseError) as ei:
        parse_converse(resp, "m", 1)
    return ei.value


@pytest.mark.parametrize("resp,reason,types", [
    ({**META}, "no_content_path", []),
    ({**META, "output": None}, "no_content_path", []),
    ({**META, "output": {}}, "no_content_path", []),
    ({**META, "output": {"message": {}}}, "no_content_path", []),
    ({**META, "output": {"message": {"content": None}}}, "no_content_path", []),
    ({**META, "output": {"message": {"content": "text"}}}, "no_content_path", []),
    ({**META, "output": {"message": {"content": []}}}, "empty_content", []),
    ({**META, "output": {"message": {"content": [{"text": "  \n "}]}}}, "blank_text", ["text"]),
    ({**META, "output": {"message": {"content": [{"text": ""}, {"text": "\t"}]}}}, "blank_text", ["text", "text"]),
    ({**META, "output": {"message": {"content": [{"reasoningContent": {"reasoningText": {"text": THOUGHT}}}]}}}, "no_text_block", ["reasoningContent"]),
    ({**META, "output": {"message": {"content": [{"reasoningContent": {"reasoningText": {"text": THOUGHT}}}, {"toolUse": {"name": THOUGHT}}]}}}, "no_text_block", ["reasoningContent", "toolUse"]),
    ({**META, "output": {"message": {"content": [{"text": 5}, "str"]}}}, "no_text_block", ["text", "non_object"]),
])
def test_f2_parser_classifies_every_rejection_and_keeps_safe_metadata(resp: Any, reason: str, types: list[str]) -> None:
    d = rejected(resp).diagnostics
    assert d["reason"] == reason and d["block_types"] == types
    assert (d["stop_reason"], d["input_tokens"], d["output_tokens"], d["request_id"]) == ("max_tokens", 321, 1024, "rid-abc")  # captured before raising
    assert d["text_blank"] == (True if reason == "blank_text" else None)


@pytest.mark.parametrize("resp", [{}, None, "text", [], 5])
def test_f2_non_dict_responses_are_classified_without_metadata(resp: Any) -> None:
    e = rejected(resp)
    assert e.diagnostics["reason"] == "no_content_path" and e.diagnostics["stop_reason"] is None and e.diagnostics["input_tokens"] is None


def test_f2_metadata_is_absent_not_invented_when_unreported() -> None:
    d = rejected({"output": {"message": {"content": []}}}).diagnostics
    assert (d["stop_reason"], d["input_tokens"], d["output_tokens"], d["request_id"]) == (None, None, None, None)


def test_f2_diagnostics_never_contain_response_content_and_labels_are_sanitised() -> None:
    resp = {"output": {"message": {"content": [{"reasoningContent": {"reasoningText": {"text": THOUGHT}}}]}}, "stopReason": "weird stop\n<b>x</b>",
            "ResponseMetadata": {"RequestId": "r" * 200}}
    e = rejected(resp)
    blob = repr(e.diagnostics) + e.summary + str(e)
    assert THOUGHT not in blob and "\n" not in blob and "<" not in blob and len(e.diagnostics["request_id"]) <= 64
    assert str(e) == InvalidResponseError.message  # the fixed message is unchanged


def test_f2_text_plus_reasoning_still_parses_and_good_replies_are_unaffected() -> None:
    r = parse_converse({**ok("hi"), "output": {"message": {"content": [{"reasoningContent": {}}, {"text": "hi"}]}}}, "m", 5)
    assert r.text == "hi" and r.stop_reason == "end_turn" and r.usage.output_tokens == 7 and r.request_id == "rid-1"


def test_f2_provider_logs_classification_once_never_retries_and_never_logs_content(caplog: pytest.LogCaptureFixture) -> None:
    resp = {**META, "output": {"message": {"content": [{"reasoningContent": {"reasoningText": {"text": THOUGHT}}}]}}}
    p, client, *_ = make([resp, resp], bedrock_max_retries=1)
    with caplog.at_level(logging.WARNING), pytest.raises(InvalidResponseError):
        p.generate(system="SYSTEM-PROMPT-TEXT", messages=USER)
    assert len(client.calls) == 1
    line = next(r.getMessage() for r in caplog.records if "bedrock_call_failed" in r.getMessage())
    assert "error=INVALID_RESPONSE" in line and "reason=no_text_block" in line and "stop_reason=max_tokens" in line and "block_types=['reasoningContent']" in line
    assert "request_id=rid-abc" in line and "input_tokens=321" in line and "output_tokens=1024" in line
    assert THOUGHT not in caplog.text and "SYSTEM-PROMPT-TEXT" not in caplog.text and "PROMPT-TEXT-xyz" not in caplog.text


def test_f2_real_provider_errors_are_not_misclassified_as_invalid_response(caplog: pytest.LogCaptureFixture) -> None:
    p, client, *_ = make([aws_error("ThrottlingException")], bedrock_max_retries=0)
    with caplog.at_level(logging.WARNING), pytest.raises(ThrottledError):
        p.generate(system="s", messages=USER)
    assert "reason=" not in caplog.text and "error=THROTTLED" in caplog.text.replace("error=THROTTLING", "error=THROTTLED")


class _RejectingProvider(LLMProvider):
    def generate(self, *, system: str, messages: Any, deadline: float | None = None) -> Any:
        raise rejected({**META, "output": {"message": {"content": [{"reasoningContent": {"reasoningText": {"text": THOUGHT}}}]}}})


def test_f2_agent_execution_keeps_classification_and_usage_without_content() -> None:
    res = run_agent(lambda: _RejectingProvider(), "structure", snap_with(), "USER-INPUT")
    ex = res.execution
    assert (ex.status, ex.error_code, ex.input_tokens, ex.output_tokens) == ("failed", "INVALID_RESPONSE", 321, 1024)
    assert ex.error_detail == f"{InvalidResponseError.message} [no_text_block stop=max_tokens blocks=reasoningContent]"
    assert THOUGHT not in (ex.error_detail or "") and res.report is None


# ---------- F3: prompt / schema limit alignment ----------
import re  # noqa: E402
from typing import get_origin  # noqa: E402

from orderflow_ai.agents import FIELDS, MODELS, system_prompt  # noqa: E402
from orderflow_ai.analysis_schemas import Quality  # noqa: E402


def max_len(info: Any) -> int | None:
    return next((m.max_length for m in info.metadata if getattr(m, "max_length", None) is not None), None)


LIMITED = [(role, name, max_len(info)) for role, model in MODELS.items() for name, info in model.model_fields.items()
           if get_origin(info.annotation) is tuple and max_len(info) is not None]  # list fields; str limits are checked via the shared sentence below
SUMMARY_FIELDS = {(role, name) for role, model in MODELS.items() for name, info in model.model_fields.items() if get_origin(info.annotation) is not tuple and max_len(info) == 600}


def test_f3_every_role_has_limited_lists_to_check() -> None:
    assert {r for r, _, _ in LIMITED} == set(MODELS)  # all seven roles
    assert ("momentum", "indicators_unavailable", 6) in LIMITED and ("orderflow", "missing_data", 8) in LIMITED


@pytest.mark.parametrize("role,field,limit", LIMITED)
def test_f3_prompt_states_the_schema_maximum_of_every_limited_field(role: str, field: str, limit: int) -> None:
    m = re.search(rf"(?<![A-Za-z_]){field}: ([^;]*)", FIELDS[role])
    assert m, f"{role} prompt does not describe {field}"
    assert re.search(rf"(?:<=|max |-){limit}\b", m.group(1)), f"{role}.{field}: prompt says {m.group(1)!r}, schema max is {limit}"


@pytest.mark.parametrize("role", list(MODELS))
def test_f3_prompt_states_shared_text_and_quality_limits(role: str) -> None:
    p = system_prompt(role)
    assert f"issues\": [str, max {max_len(Quality.model_fields['issues'])}]" in p
    assert "<=400 chars" in p and "<=600 chars" in p and "<=240 chars" in p and "<=40 chars" in p and "invalidates the WHOLE reply" in p
    sentence = p.split("every str inside a list", 1)[1].split("a list longer", 1)[0]
    assert all(f in sentence for r, f in SUMMARY_FIELDS if r == role)  # every 600-char text field of this role is named


def test_f3_momentum_prompt_groups_indicators_and_the_example_passes_the_metric_guard() -> None:
    assert "GROUPED into at most 6 short items" in FIELDS["momentum"] and "RSI/EMA/ADX/ATR" in FIELDS["momentum"]
    assert metric_claim_hits(momentum(indicators_unavailable=("RSI/EMA/ADX/ATR", "MACD/CVD", "VWAP"))) == []  # guard behaviour is unchanged


@pytest.mark.parametrize("role,patch", [
    ("momentum", {"indicators_unavailable": ["RSI", "EMA", "ADX", "ATR", "MACD", "CVD", "VWAP"]}),                 # 7 > 6 (live failure was 9)
    ("momentum", {"indicators_unavailable": [f"ind{i}" for i in range(9)]}),
    ("orderflow", {"missing_data": [f"gap {i}" for i in range(9)]}),                                              # 9 > 8
    ("trend", {"data_quality": {"level": "poor", "issues": [f"i{i}" for i in range(6)]}}),                         # 6 > 5
    ("structure", {"supporting_evidence": [ev("candles:4h", "ok")] * 6}),                                         # 6 > 5
    ("momentum", {"reasoning_summary": "x" * 601}),                                                               # text limit
])
def test_f3_exceeding_a_schema_limit_still_fails_closed_without_repair(role: str, patch: dict) -> None:
    res = run(snap_with(), Scripted({role: patch}))
    assert failed(res, role) == "INVALID_OUTPUT"  # not trimmed, not repaired, not guard-failed


def test_f3_exactly_at_the_limit_is_accepted() -> None:
    res = run(snap_with(), Scripted({"momentum": {"indicators_unavailable": ["RSI/EMA", "ADX/ATR", "MACD", "CVD", "VWAP", "absorption"]}}))
    assert failed(res, "momentum") is None
