from __future__ import annotations

import time
from collections import deque
from dataclasses import dataclass, field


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
