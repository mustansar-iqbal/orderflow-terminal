from __future__ import annotations

import time
from collections import deque
from dataclasses import dataclass, field


@dataclass
class RestHealth:
    """Outcome of the most recent Binance REST requests (success / classified failure). Only the classification, status and the fixed
    bounded message from `UpstreamError` are kept - never URLs, headers or upstream bodies."""
    last_ok_ms: int = 0
    last_fail_ms: int = 0
    consecutive_failures: int = 0
    last_error: dict | None = None
    last_probe_ms: int | None = None

    BREAKER_FAILURES = 3  # consecutive failures, the latest being HTTP 451, before optional background REST pauses
    PROBE_EVERY_MS = 900_000  # while paused, at most one recovery probe per 15 min (across all symbols)

    def restricted_persistent(self) -> bool:
        return self.consecutive_failures >= self.BREAKER_FAILURES and bool(self.last_error) and self.last_error["classification"] == "upstream_restricted"

    def background_allowed(self, now_ms: int | None = None) -> bool:
        """Circuit breaker for OPTIONAL periodic REST work (S/R history). Closed -> True. Open (persistent 451) -> False, except one bounded probe per
        PROBE_EVERY_MS; any successful REST response resets `consecutive_failures` and closes it. Required paths (depth sync, backfill/recovery,
        user-requested history) have their own backoff and are not gated here."""
        if not self.restricted_persistent():
            return True
        now = int(time.time() * 1000) if now_ms is None else now_ms
        if self.last_probe_ms is None or now - self.last_probe_ms >= self.PROBE_EVERY_MS:
            self.last_probe_ms = now
            return True
        return False

    def record_success(self) -> None:
        self.last_ok_ms, self.consecutive_failures = int(time.time() * 1000), 0

    def record_failure(self, err) -> None:
        self.last_fail_ms, self.consecutive_failures = int(time.time() * 1000), self.consecutive_failures + 1
        self.last_error = {"classification": err.kind, "upstream_status": err.status, "message": err.message, "at_ms": self.last_fail_ms}

    def status(self) -> str:
        """unknown (no request yet) | ok (last request succeeded) | unavailable (last request failed)."""
        if self.consecutive_failures:
            return "unavailable"
        return "ok" if self.last_ok_ms else "unknown"

    def snapshot(self) -> dict:
        return {"status": self.status(), "last_ok_ms": self.last_ok_ms or None, "last_fail_ms": self.last_fail_ms or None,
                "consecutive_failures": self.consecutive_failures, "last_error": self.last_error}


@dataclass
class Metrics:
    """Process-wide counters surfaced in the diagnostics panel."""
    trades_in: int = 0
    events_processed: int = 0
    broadcasts: int = 0
    duplicates: int = 0
    dropped: int = 0
    gaps: int = 0
    reconnects: dict = field(default_factory=lambda: {"market": 0, "public": 0})
    upstream_connected: dict = field(default_factory=lambda: {"market": False, "public": False})
    last_event_ms: int = 0  # local wall-clock when last upstream market event arrived
    last_event_exchange_ms: int = 0
    last_error: str = ""
    rest: RestHealth = field(default_factory=RestHealth)
    started: float = field(default_factory=time.time)
    _lat: deque = field(default_factory=lambda: deque(maxlen=500))

    def record_latency(self, exchange_ts: int, recv_ts: int, proc_ts: int) -> None:
        self._lat.append((recv_ts - exchange_ts, proc_ts - recv_ts))

    def snapshot(self) -> dict:
        lat = list(self._lat)
        net = sorted(x[0] for x in lat)
        proc = sorted(x[1] for x in lat)
        pct = lambda a, p: a[min(len(a) - 1, int(len(a) * p))] if a else None  # noqa: E731
        return {
            "trades_in": self.trades_in, "events_processed": self.events_processed,
            "broadcasts": self.broadcasts, "duplicates": self.duplicates,
            "dropped": self.dropped, "gaps": self.gaps, "reconnects": dict(self.reconnects),
            "upstream_connected": dict(self.upstream_connected),
            "last_event_ms": self.last_event_ms, "last_event_exchange_ms": self.last_event_exchange_ms,
            "last_error": self.last_error, "uptime_s": round(time.time() - self.started),
            "latency_exchange_to_backend_ms": {"p50": pct(net, .5), "p95": pct(net, .95)},
            "latency_processing_ms": {"p50": pct(proc, .5), "p95": pct(proc, .95)},
        }


metrics = Metrics()
