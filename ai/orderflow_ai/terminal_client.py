"""Read-only HTTP client for the existing terminal backend (GET only, fixed path whitelist).

Reliability: per-request timeout, bounded retries for transient failures only (timeout / connect error / 5xx / 429 with a capped Retry-After),
a short TTL cache for identical GETs, and classified errors whose messages never contain the backend URL, query strings or SDK text.
"""
from __future__ import annotations

import logging
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Literal

import httpx

from orderflow_ai.config import Settings

log = logging.getLogger("orderflow_ai.terminal")
ALLOWED_PATHS = frozenset({"/api/health", "/api/klines", "/api/footprint", "/api/liquidations"})  # the whole read surface this phase uses
RETRY_AFTER_CAP_S = 5.0
RETRY_BACKOFF_S = 0.5
UPSTREAM_KINDS = ("upstream_restricted", "upstream_rate_limited", "upstream_timeout", "upstream_unreachable", "upstream_http_error")
ErrorKind = Literal["timeout", "unreachable", "not_found", "rate_limited", "http_error", "invalid_response",
                    "upstream_restricted", "upstream_rate_limited", "upstream_timeout", "upstream_unreachable", "upstream_http_error"]


class SourceError(Exception):
    def __init__(self, kind: ErrorKind, message: str, *, http_status: int | None = None, attempts: int = 1, latency_ms: int | None = None,
                 upstream_status: int | None = None):
        super().__init__(message)
        self.kind, self.http_status, self.attempts, self.latency_ms, self.upstream_status = kind, http_status, attempts, latency_ms, upstream_status


@dataclass(frozen=True, slots=True)
class Fetched:
    payload: Any
    attempts: int  # 0 = served from cache
    latency_ms: int
    retrieved_ms: int  # when the response was received (UTC epoch ms)


def _retry_after(r: httpx.Response) -> float:
    try:
        return max(0.0, min(float(r.headers.get("Retry-After", 1)), RETRY_AFTER_CAP_S))
    except ValueError:
        return 1.0


def _upstream_detail(r: httpx.Response) -> tuple[ErrorKind, int | None, str] | None:
    """Structured 502 from the terminal ({"detail": {"error": "upstream_error", classification, upstream_status, message}}) -> (kind, binance status,
    sanitized message). Anything else (legacy string detail, unknown classification, wrong types) -> None, i.e. a plain http_error. The message is
    length-bounded and stripped of control characters; no URL is ever added."""
    try:
        d = r.json().get("detail")
    except (ValueError, AttributeError):
        return None
    if not isinstance(d, dict) or d.get("error") != "upstream_error" or d.get("classification") not in UPSTREAM_KINDS:
        return None
    st, msg = d.get("upstream_status"), d.get("message")
    st = st if isinstance(st, int) and not isinstance(st, bool) and 100 <= st <= 599 else None
    msg = "".join(ch for ch in msg if ch.isprintable())[:200] if isinstance(msg, str) else ""
    return d["classification"], st, msg or f"upstream failure ({d['classification']})"


class TerminalClient:
    def __init__(self, settings: Settings, *, transport: httpx.BaseTransport | None = None, sleep: Callable[[float], None] = time.sleep,
                 clock_ms: Callable[[], int] = lambda: int(time.time() * 1000)):
        self._s, self._sleep, self._clock = settings, sleep, clock_ms
        self._http = httpx.Client(base_url=settings.terminal_url, timeout=settings.terminal_timeout_seconds, transport=transport)
        self._cache: dict[tuple, tuple[float, Fetched]] = {}

    def close(self) -> None:
        self._http.close()

    def get(self, path: str, **params: Any) -> Fetched:
        if path not in ALLOWED_PATHS:
            raise ValueError(f"path not allowed: {path}")  # programming error, not a runtime source failure
        key = (path, tuple(sorted(params.items())))
        hit = self._cache.get(key)
        if hit and time.monotonic() - hit[0] < self._s.terminal_cache_ttl_seconds:
            return Fetched(hit[1].payload, 0, 0, hit[1].retrieved_ms)
        attempts = 1 + self._s.terminal_max_retries
        for attempt in range(1, attempts + 1):
            t0 = time.monotonic()
            delay = RETRY_BACKOFF_S
            try:
                r = self._http.get(path, params=params)
                latency = int((time.monotonic() - t0) * 1000)
                err = self._classify(path, r, attempt, latency)
                if err is None:
                    try:
                        payload = r.json()
                    except ValueError:
                        raise SourceError("invalid_response", f"{path}: body is not JSON", http_status=r.status_code, attempts=attempt, latency_ms=latency) from None
                    out = Fetched(payload, attempt, latency, self._clock())
                    self._cache[key] = (time.monotonic(), out)
                    return out
                if err.kind == "rate_limited":
                    delay = _retry_after(r)
            except httpx.TimeoutException:
                err = SourceError("timeout", f"{path}: request timed out", attempts=attempt, latency_ms=int((time.monotonic() - t0) * 1000))
            except httpx.TransportError:
                err = SourceError("unreachable", f"{path}: terminal backend unreachable", attempts=attempt, latency_ms=int((time.monotonic() - t0) * 1000))
            # upstream_restricted (Binance 451) / upstream_rate_limited / upstream_http_error are never retried: repeating cannot help and would only
            # add REST load behind the terminal while a restriction persists. upstream timeouts/connection failures keep the bounded retry.
            retryable = err.kind in ("timeout", "unreachable", "rate_limited", "upstream_timeout", "upstream_unreachable") or (err.kind == "http_error" and (err.http_status or 0) >= 500)
            log.warning("terminal_request_failed path=%s kind=%s status=%s attempt=%d/%d", path, err.kind, err.http_status, attempt, attempts)
            if not retryable or attempt == attempts:
                raise err
            self._sleep(delay)
        raise AssertionError("unreachable")  # the loop always returns or raises

    @staticmethod
    def _classify(path: str, r: httpx.Response, attempt: int, latency: int) -> SourceError | None:
        s = r.status_code
        kw = {"http_status": s, "attempts": attempt, "latency_ms": latency}
        if s == 200:
            return None
        if s == 404:
            return SourceError("not_found", f"{path}: not found (symbol not active in the terminal)", **kw)
        if s == 429:
            return SourceError("rate_limited", f"{path}: rate limited", **kw)
        up = _upstream_detail(r)
        if up is not None:
            return SourceError(up[0], f"{path}: {up[2]}", upstream_status=up[1], **kw)
        return SourceError("http_error", f"{path}: HTTP {s}", **kw)
