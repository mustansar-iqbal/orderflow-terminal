"""Provider-neutral request/response types and the one-method provider interface."""
from __future__ import annotations

from abc import ABC, abstractmethod
from typing import Literal

from pydantic import Field

from orderflow_ai.schemas import Strict


class Message(Strict):
    role: Literal["user", "assistant"]
    text: str = Field(min_length=1)


class Usage(Strict):
    """Token counts as reported by the provider. None = not reported (never 0)."""
    input_tokens: int | None = None
    output_tokens: int | None = None
    total_tokens: int | None = None


class LLMResponse(Strict):
    text: str
    stop_reason: str | None  # e.g. "end_turn", "max_tokens" (truncated: callers must not trust truncated JSON)
    usage: Usage
    model_id: str
    latency_ms: int
    request_id: str | None = None


class LLMProvider(ABC):
    @abstractmethod
    def generate(self, *, system: str, messages: list[Message], deadline: float | None = None) -> LLMResponse:
        """One bounded model call. Raises a ProviderError subclass on any failure; never returns fabricated text.
        `deadline` (absolute time.monotonic() value) bounds when an attempt may START; it cannot abort one already in flight."""
