"""AWS Bedrock Runtime (Converse API) provider.

Safety properties (each is covered by tests):
* nothing happens at import or construction: the boto3 session and client are created on the first `generate()` call;
* an explicit profile + region are always passed to the session; the credential method must be SSO, so env keys, static keys
  or another profile can never be used silently;
* the model ID comes from validated settings only; there is no fallback model or provider;
* bounded retries (retryable errors only), explicit timeouts, capped output tokens; no loops, no polling;
* an optional absolute `deadline`: no attempt (first or retry) STARTS after it, so a caller that has already given up cannot trigger further billable calls.
  LIMITATION: a `converse()` call already in flight cannot be cancelled (boto3 offers no cancellation; a Python thread cannot be killed). It runs until the
  SDK's own connect/read timeouts and may still be billed after the caller has reported a timeout. The deadline only prevents NEW attempts.
* every failure becomes a sanitised ProviderError; raw SDK errors, prompts and market data are never logged or returned.
"""
from __future__ import annotations

import logging
import re
import time
from collections.abc import Callable
from typing import Any

from botocore.config import Config
from botocore.exceptions import (ClientError, ConnectTimeoutError, CredentialRetrievalError, HTTPClientError,
                                 InvalidConfigError, NoCredentialsError, PartialCredentialsError, ProfileNotFound, ReadTimeoutError,
                                 SSOError, TokenRetrievalError)
from botocore.exceptions import ConnectionError as BotoConnectionError

from orderflow_ai.config import Settings
from orderflow_ai.providers.base import LLMProvider, LLMResponse, Message, Usage
from orderflow_ai.providers.exceptions import (AccessDeniedError, CredentialsUnavailableError, InvalidRequestError, InvalidResponseError,
                                               ModelNotFoundError, ProviderDisabledError, ProviderError, ProviderTimeoutError,
                                               ServiceUnavailableError, ThrottledError, UnexpectedProviderError)

log = logging.getLogger("orderflow_ai.bedrock")
SessionFactory = Callable[[str, str], Any]

_CODE_TO_ERROR: dict[str, type[ProviderError]] = {
    **dict.fromkeys(("ExpiredTokenException", "ExpiredToken", "UnrecognizedClientException", "InvalidSignatureException", "InvalidClientTokenId",
                     "RequestExpired", "SignatureDoesNotMatch"), CredentialsUnavailableError),
    **dict.fromkeys(("AccessDeniedException", "AccessDenied"), AccessDeniedError),
    "ResourceNotFoundException": ModelNotFoundError,
    "ValidationException": InvalidRequestError,
    **dict.fromkeys(("ThrottlingException", "TooManyRequestsException", "ServiceQuotaExceededException"), ThrottledError),
    "ModelTimeoutException": ProviderTimeoutError,
    **dict.fromkeys(("ServiceUnavailableException", "InternalServerException", "ModelNotReadyException"), ServiceUnavailableError),
}
_CREDENTIAL_EXCEPTIONS = (NoCredentialsError, PartialCredentialsError, CredentialRetrievalError, TokenRetrievalError, SSOError, ProfileNotFound, InvalidConfigError)


def _aws_code_and_request_id(exc: Exception) -> tuple[str | None, str | None]:
    resp = getattr(exc, "response", None)
    if not isinstance(resp, dict):
        return None, None
    code = resp.get("Error", {}).get("Code") if isinstance(resp.get("Error"), dict) else None
    rid = resp.get("ResponseMetadata", {}).get("RequestId") if isinstance(resp.get("ResponseMetadata"), dict) else None
    return (code if isinstance(code, str) else None), (rid if isinstance(rid, str) else None)


def map_error(exc: Exception) -> ProviderError:
    """SDK/network exception -> sanitised ProviderError (fixed message, no SDK text)."""
    if isinstance(exc, ProviderError):
        return exc
    if isinstance(exc, ClientError):
        return _CODE_TO_ERROR.get(_aws_code_and_request_id(exc)[0] or "", UnexpectedProviderError)()
    if isinstance(exc, (ConnectTimeoutError, ReadTimeoutError, TimeoutError)):
        return ProviderTimeoutError()
    if isinstance(exc, (BotoConnectionError, HTTPClientError, OSError)):
        return ServiceUnavailableError()
    if isinstance(exc, _CREDENTIAL_EXCEPTIONS):
        return CredentialsUnavailableError()
    return UnexpectedProviderError()


def _count(v: Any) -> int | None:
    return v if isinstance(v, int) and not isinstance(v, bool) and v >= 0 else None


def _safe_token(v: Any, limit: int = 32) -> str | None:
    """A provider-supplied label (stop reason, block type, request id) reduced to a bounded, log-safe charset."""
    return re.sub(r"[^A-Za-z0-9_.:-]", "", v)[:limit] or None if isinstance(v, str) else None


def _response_meta(resp: Any) -> dict[str, Any]:
    """Non-content metadata only: stop reason, token counts, request id. Safe on any malformed shape."""
    if not isinstance(resp, dict):
        resp = {}
    usage = resp.get("usage") if isinstance(resp.get("usage"), dict) else {}
    meta = resp.get("ResponseMetadata")
    return {"stop_reason": _safe_token(resp.get("stopReason")), "input_tokens": _count(usage.get("inputTokens")), "output_tokens": _count(usage.get("outputTokens")),
            "request_id": _safe_token(meta.get("RequestId") if isinstance(meta, dict) else None, 64)}


def _reject(reason: str, meta: dict[str, Any], blocks: Any = None, text_blank: bool | None = None) -> InvalidResponseError:
    """reason: no_content_path | empty_content | no_text_block | blank_text. block_types are the KEY NAMES of content blocks (text, reasoningContent...), never values."""
    types = [(_safe_token(",".join(sorted(map(str, b)))) or "?") if isinstance(b, dict) else "non_object" for b in blocks[:8]] if isinstance(blocks, list) else []
    return InvalidResponseError({**meta, "reason": reason, "block_types": types, "text_blank": text_blank})


def parse_converse(resp: Any, model_id: str, latency_ms: int) -> LLMResponse:
    """Converse response -> LLMResponse. Anything missing or malformed raises InvalidResponseError (carrying safe, non-content diagnostics);
    usage fields stay None when unreported."""
    meta = _response_meta(resp)  # captured BEFORE any rejection so the error keeps stop reason / usage / request id
    try:
        blocks = resp["output"]["message"]["content"]
    except (KeyError, TypeError):
        raise _reject("no_content_path", meta) from None
    if not isinstance(blocks, list):
        raise _reject("no_content_path", meta)
    texts = [b["text"] for b in blocks if isinstance(b, dict) and isinstance(b.get("text"), str)]  # non-text blocks (e.g. reasoning) are skipped
    if not blocks:
        raise _reject("empty_content", meta, blocks)
    if not texts:
        raise _reject("no_text_block", meta, blocks)
    text = "".join(texts)
    if not text.strip():
        raise _reject("blank_text", meta, blocks, True)
    usage = resp.get("usage") if isinstance(resp.get("usage"), dict) else {}
    stop = resp.get("stopReason")
    meta = resp.get("ResponseMetadata")
    rid = meta.get("RequestId") if isinstance(meta, dict) else None
    return LLMResponse(text=text, stop_reason=stop if isinstance(stop, str) else None, model_id=model_id, latency_ms=latency_ms,
                       usage=Usage(input_tokens=_count(usage.get("inputTokens")), output_tokens=_count(usage.get("outputTokens")),
                                   total_tokens=_count(usage.get("totalTokens"))),
                       request_id=rid if isinstance(rid, str) else None)


def _default_session(profile: str, region: str) -> Any:
    import boto3  # lazy: loaded only when a model call is actually made
    return boto3.Session(profile_name=profile, region_name=region)


class BedrockProvider(LLMProvider):
    def __init__(self, settings: Settings, *, session_factory: SessionFactory = _default_session, sleep: Callable[[float], None] = time.sleep,
                 clock: Callable[[], float] = time.monotonic):
        self._s, self._session_factory, self._sleep, self._clock = settings, session_factory, sleep, clock
        self._client: Any = None  # created lazily; constructing this object never touches AWS

    def _get_client(self) -> Any:
        if self._client is None:
            s = self._s
            session = self._session_factory(s.aws_profile, s.aws_region)
            creds = session.get_credentials()  # SSO providers defer the token exchange: no network here
            method = getattr(creds, "method", None)
            if creds is None or method != "sso":  # SECURITY: only the SSO profile is acceptable; no env/static-key fallback
                log.error("bedrock_credentials_rejected method=%s", method)
                raise CredentialsUnavailableError()
            # our own bounded retry loop is the only retry: the SDK is limited to a single attempt
            cfg = Config(connect_timeout=s.bedrock_timeout_seconds, read_timeout=s.bedrock_timeout_seconds,
                         retries={"total_max_attempts": 1, "mode": "standard"})
            self._client = session.client("bedrock-runtime", region_name=s.aws_region, config=cfg)
        return self._client

    def generate(self, *, system: str, messages: list[Message], deadline: float | None = None) -> LLMResponse:
        s = self._s
        if not s.bedrock_enabled:
            raise ProviderDisabledError()
        if not messages or messages[0].role != "user":
            raise InvalidRequestError()
        request: dict[str, Any] = {
            "modelId": s.bedrock_model_id,
            "messages": [{"role": m.role, "content": [{"text": m.text}]} for m in messages],
            "inferenceConfig": {"maxTokens": s.bedrock_max_tokens},
        }
        if system.strip():
            request["system"] = [{"text": system}]
        attempts = 1 + s.bedrock_max_retries
        for attempt in range(attempts):
            if deadline is not None and self._clock() >= deadline:  # also covers a job that only got a worker after the caller gave up
                raise ProviderTimeoutError()
            t0 = time.monotonic()
            try:
                resp = self._get_client().converse(**request)
                return parse_converse(resp, s.bedrock_model_id, int((time.monotonic() - t0) * 1000))
            except Exception as e:  # noqa: BLE001 - every failure is mapped to a sanitised ProviderError below
                err = map_error(e)
                code, rid = (_safe_token(v, 64) for v in _aws_code_and_request_id(e))  # SDK-supplied strings: strip newlines / control chars before logging
                d = err.diagnostics if isinstance(err, InvalidResponseError) else {}
                log.warning("bedrock_call_failed attempt=%d/%d error=%s sdk_exception=%s aws_code=%s request_id=%s%s",
                            attempt + 1, attempts, err.code, type(e).__name__, code, rid or d.get("request_id"),
                            f" reason={d.get('reason')} stop_reason={d.get('stop_reason')} block_types={d.get('block_types')} text_blank={d.get('text_blank')} "
                            f"input_tokens={d.get('input_tokens')} output_tokens={d.get('output_tokens')}" if d else "")  # no message text, prompt or market data
                backoff = min(4.0, 0.5 * 2 ** attempt)
                if not err.retryable or attempt == attempts - 1 or (deadline is not None and self._clock() + backoff >= deadline):
                    raise err from None  # no retry may start once the deadline would pass during the backoff
                self._sleep(backoff)
        raise UnexpectedProviderError()  # unreachable: the loop always returns or raises
