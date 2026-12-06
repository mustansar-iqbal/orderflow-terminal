"""Shared offline helpers for the Phase 3 tests: a scripted provider (no AWS, no sockets) and snapshot builders over the fake terminal."""
from __future__ import annotations

import json
import re
import threading
import time
from typing import Any

import httpx

from orderflow_ai.analysis import run_analysis
from orderflow_ai.config import Settings
from orderflow_ai.providers.base import LLMProvider, LLMResponse, Message, Usage
from orderflow_ai.providers.exceptions import ThrottledError
from orderflow_ai.schemas import INTERVAL_MS
from orderflow_ai.snapshot import MarketSnapshot
from tests.fake_terminal import NOW, Terminal, footprint, klines
from tests.test_collector import collect

Q = {"level": "good", "issues": []}


def ev(source: str, claim: str = "observed in snapshot") -> dict[str, str]:
    return {"claim": claim, "source": source}


def packet(user: str) -> dict[str, Any]:
    """The JSON packet an agent received (first line after the optional SNAPSHOT_DIGEST header)."""
    return json.loads(user.split("SNAPSHOT_DIGEST:\n", 1)[-1].split("\n", 1)[0])


def default_reply(role: str, user: str) -> dict[str, Any]:
    p = packet(user)
    src = p["source_ids"]["reliable"]
    c4h = "candles:4h"
    base = {
        "trend": {"direction": "neutral", "trend_strength": "weak", "timeframe_alignment": "mixed", "supporting_evidence": [ev(c4h)],
                  "contradicting_evidence": [ev("candles:1h")], "data_quality": Q, "reasoning_summary": "mixed higher timeframes"},
        "structure": {"structure_bias": "neutral", "market_condition": "ranging", "events": [], "zones": [], "invalidation_levels": [],
                      "supporting_evidence": [ev("candles:5m")], "contradicting_evidence": [], "data_quality": Q, "reasoning_summary": "range"},
        "orderflow": {"directional_bias": "insufficient_data", "reliable_evidence": [ev("book")] if "book" in src else [], "incomplete_evidence": [],
                      "unverified_evidence": [], "missing_data": ["historical L2 does not exist", "footprint not verified"], "data_quality": Q,
                      "reasoning_summary": "orderflow cannot support a direction"},
        "momentum": {"momentum": "neutral", "volatility_regime": "normal", "overextension": "none", "indicators_unavailable": ["RSI", "EMA", "ADX", "ATR"],
                     "supporting_evidence": [ev("candles:15m")], "contradicting_evidence": [], "data_quality": Q, "reasoning_summary": "flat momentum"},
        "bull": {"side": "bull", "thesis": "bull thesis BULLMARK", "conviction": "moderate", "evidence": [ev("candles:1h")], "required_conditions": ["close above range"],
                 "invalidation_conditions": ["close below range low"], "opposing_evidence_challenged": ["bear case weak"], "missing_or_unreliable_data": ["no verified footprint"], "data_quality": Q},
        "bear": {"side": "bear", "thesis": "bear thesis BEARMARK", "conviction": "low", "evidence": [ev("candles:1h")], "required_conditions": ["close below range"],
                 "invalidation_conditions": ["close above range high"], "opposing_evidence_challenged": ["bull case weak"], "missing_or_unreliable_data": ["no verified footprint"], "data_quality": Q},
        "trader": {"decision": "NO_TRADE", "take_profits": [], "rationale": "conflicting evidence", "supporting_evidence": [], "contradicting_evidence": [ev("analyst:trend")],
                   "bull_bear_disagreement": "bull moderate vs bear low", "missing_data_and_limitations": ["orderflow unverified"], "no_trade_reason": "insufficient evidence"},
    }
    return base[role]


LONG = {"decision": "LONG", "entry_low": 59990.0, "entry_high": 60000.0, "stop_loss": 59800.0, "take_profits": [60300.0], "setup_expiry_minutes": 30, "no_trade_reason": None,
        "rationale": "range break", "supporting_evidence": [ev("analyst:structure")]}


class Scripted(LLMProvider):
    """replies: role -> dict (merged over the default reply) or str (verbatim). fail: roles that raise. delay: role -> seconds. stop: role -> stop_reason."""

    def __init__(self, replies: dict[str, Any] | None = None, fail: tuple[str, ...] = (), delay: dict[str, float] | None = None, stop: dict[str, str] | None = None) -> None:
        self.replies, self.fail, self.delay, self.stop = replies or {}, set(fail), delay or {}, stop or {}
        self.calls: list[tuple[str, str, str]] = []  # (role, system, user)
        self._lock, self.active, self.max_active = threading.Lock(), 0, 0

    def roles(self) -> list[str]:
        return [c[0] for c in self.calls]

    def generate(self, *, system: str, messages: list[Message], deadline: float | None = None) -> LLMResponse:
        role = re.search(r"ROLE:(\w+)", system).group(1)  # type: ignore[union-attr]
        user = messages[0].text
        with self._lock:
            self.calls.append((role, system, user))
            self.active += 1
            self.max_active = max(self.max_active, self.active)
        try:
            time.sleep(self.delay.get(role, 0.0))
            if role in self.fail:
                raise ThrottledError()
            r = self.replies.get(role, {})
            text = r if isinstance(r, str) else json.dumps({**default_reply(role, user), **r})
            return LLMResponse(text=text, stop_reason=self.stop.get(role, "end_turn"), usage=Usage(input_tokens=100, output_tokens=50, total_tokens=150),
                               model_id="us.anthropic.claude-sonnet-5-5", latency_ms=5)
        finally:
            with self._lock:
                self.active -= 1


def run(snap: MarketSnapshot, prov: LLMProvider, **kw: Any):
    return run_analysis(snap, lambda: prov, Settings(), **kw)


def snap_with(overrides: dict[Any, Any] | None = None) -> MarketSnapshot:
    """Snapshot over the fake terminal. overrides: path or (path, interval) -> httpx.Response / callable."""
    term = Terminal()
    term.overrides.update(overrides or {})
    return collect(term)


def skip_latest(tf: str) -> Any:
    step = INTERVAL_MS[tf]
    return lambda req: httpx.Response(200, json=klines(tf, NOW, skip={NOW - NOW % step - step}))


def all_klines(**kw: Any) -> Any:
    return lambda req: httpx.Response(200, json=klines(req.url.params["interval"], NOW, **kw))


def all_footprints(**over: Any) -> Any:
    return lambda req: httpx.Response(200, json=footprint(req.url.params["interval"], NOW, **over))
