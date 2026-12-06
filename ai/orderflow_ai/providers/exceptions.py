"""Sanitised provider errors. Messages are fixed strings: raw SDK text, ARNs, tokens, request signing data and prompts never reach callers.
Diagnostics go to the internal log (class name, AWS error code, request id only)."""
from __future__ import annotations

from typing import Any


class ProviderError(Exception):
    code = "PROVIDER_ERROR"
    retryable = False
    message = "The model provider failed."

    def __init__(self) -> None:
        super().__init__(self.message)


class ProviderDisabledError(ProviderError):
    code, message = "PROVIDER_DISABLED", "Bedrock is disabled (AI_BEDROCK_ENABLED=false). No model call was made."


class CredentialsUnavailableError(ProviderError):
    code, message = "CREDENTIALS_UNAVAILABLE", "AWS credentials are unavailable or expired. Run an AWS SSO login for the configured profile."


class AccessDeniedError(ProviderError):
    code, message = "ACCESS_DENIED", "AWS denied access to the configured Bedrock model or inference profile."


class ModelNotFoundError(ProviderError):
    code, message = "MODEL_NOT_FOUND", "The configured Bedrock model or inference profile was not found in this account/region."


class InvalidRequestError(ProviderError):
    code, message = "INVALID_REQUEST", "Bedrock rejected the request as invalid."


class ThrottledError(ProviderError):
    code, retryable, message = "THROTTLED", True, "Bedrock is throttling requests."


class ProviderTimeoutError(ProviderError):
    code, retryable, message = "TIMEOUT", True, "The Bedrock request timed out."


class ServiceUnavailableError(ProviderError):
    code, retryable, message = "SERVICE_UNAVAILABLE", True, "Bedrock or the network is unavailable."


class InvalidResponseError(ProviderError):
    code, message = "INVALID_RESPONSE", "Bedrock returned a malformed, empty or incomplete response."

    def __init__(self, diagnostics: dict[str, Any] | None = None) -> None:
        super().__init__()
        # SAFE metadata only (reason code, stop reason, content-block TYPE names, token counts, request id). Never response content.
        self.diagnostics: dict[str, Any] = diagnostics or {}

    @property
    def summary(self) -> str:
        """Short non-content classification for logs and error_detail, e.g. 'no_text_block stop=max_tokens blocks=reasoningContent'."""
        d = self.diagnostics
        if not d:
            return ""
        return f"{d.get('reason')} stop={d.get('stop_reason')} blocks={','.join(d.get('block_types') or []) or None}"


class UnexpectedProviderError(ProviderError):
    code, message = "UNEXPECTED_PROVIDER_ERROR", "An unexpected provider error occurred."
