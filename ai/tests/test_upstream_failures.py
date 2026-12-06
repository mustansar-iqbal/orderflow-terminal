"""Upstream (Binance REST) failures behind the terminal backend must stay classified end to end, and must never turn into valid-looking data.
Offline: httpx.MockTransport only."""
from __future__ import annotations

import httpx
import pytest

from orderflow_ai.snapshot import SCHEMA_VERSION, SourceStatus
from tests.fake_terminal import NOW, Terminal, footprint, health
from tests.test_collector import collect, tf_data


def upstream_502(classification: str, status: int | None, message: str = "Binance REST HTTP 451: service unavailable from a restricted location") -> httpx.Response:
    return httpx.Response(502, json={"detail": {"error": "upstream_error", "classification": classification, "upstream_status": status, "message": message}})


def src(snap, name: str) -> SourceStatus:
    return next(s for s in snap.sources if s.name == name)


def test_backend_502_from_binance_451_keeps_classification_and_both_statuses() -> None:
    term = Terminal()
    term.overrides[("/api/klines", "1h")] = upstream_502("upstream_restricted", 451)
    snap = collect(term)
    s = src(snap, "klines:1h")
    assert (s.available, s.error_kind, s.http_status, s.upstream_status) == (False, "upstream_restricted", 502, 451)
    assert "451" in (s.reason or "") and "restricted" in (s.reason or "") and "localhost" not in (s.reason or "")
    bad = tf_data(snap, "1h")
    assert not bad.candles.available and bad.candles.candles == () and bad.candles.reason  # explicit unavailable, never an empty-but-valid series
    assert sum(1 for p, q in term.calls if p == "/api/klines" and q.get("interval") == "1h") == 1  # a restriction is not retried
    assert all(t.candles.available for t in snap.timeframes if t.timeframe != "1h")  # failure stays isolated to the source
    assert snap.schema_version == SCHEMA_VERSION == "2"


@pytest.mark.parametrize("classification,status,retried", [("upstream_timeout", None, True), ("upstream_unreachable", None, True),
                                                           ("upstream_http_error", 400, False), ("upstream_rate_limited", 429, False)])
def test_each_upstream_failure_class_is_distinguishable(classification: str, status: int | None, retried: bool) -> None:
    term = Terminal()
    term.overrides[("/api/klines", "5m")] = upstream_502(classification, status, "Binance REST failure")
    s = src(collect(term), "klines:5m")
    assert (s.error_kind, s.upstream_status, s.http_status, s.available) == (classification, status, 502, False)
    n = sum(1 for p, q in term.calls if p == "/api/klines" and q.get("interval") == "5m")
    assert (n > 1) == retried


def test_legacy_or_malformed_502_bodies_stay_plain_http_error_and_are_bounded() -> None:
    term = Terminal()
    term.overrides[("/api/klines", "1h")] = httpx.Response(502, json={"detail": "binance klines failed"})  # old backend
    term.overrides[("/api/klines", "4h")] = upstream_502("made_up_kind", 451)  # unknown classification is not trusted
    term.overrides[("/api/klines", "15m")] = upstream_502("upstream_restricted", 99999, "x\x00\x1b[31m" + "A" * 5000)  # bad status, control chars, huge text
    snap = collect(term)
    for name in ("klines:1h", "klines:4h"):
        assert (src(snap, name).error_kind, src(snap, name).upstream_status) == ("http_error", None)
    s = src(snap, "klines:15m")
    assert s.error_kind == "upstream_restricted" and s.upstream_status is None and len(s.reason or "") < 260 and "\x1b" not in (s.reason or "") and "\x00" not in (s.reason or "")


def test_health_market_data_degraded_is_preserved_and_warned() -> None:
    term = Terminal()
    h = health()
    h["market_data"] = {"status": "DEGRADED", "reasons": ["binance_rest: upstream_restricted (HTTP 451)"]}
    term.overrides["/api/health"] = httpx.Response(200, json=h)
    snap = collect(term)
    assert snap.context.feed.feed_ok is True and snap.context.feed.market_data_status == "DEGRADED"  # feed_ok alone is not "all healthy"
    assert any("DEGRADED" in w for w in snap.warnings)


@pytest.mark.parametrize("md", [None, {"status": "WEIRD"}, "x"])
def test_missing_or_unknown_market_data_status_is_none_never_healthy(md) -> None:
    term = Terminal()
    h = health()
    if md is not None:
        h["market_data"] = md
    term.overrides["/api/health"] = httpx.Response(200, json=h)
    snap = collect(term)
    assert snap.context.feed.market_data_status is None and not any("DEGRADED" in w for w in snap.warnings)


@pytest.mark.parametrize("field", ["recovery_ok", "backfill_ok"])
def test_failed_terminal_backfill_or_recovery_leaves_no_verified_footprint(field: str) -> None:
    ok = collect(Terminal())
    assert any(c.coverage == "verified" for c in tf_data(ok, "1m").footprint.candles)  # baseline: healthy terminal still verifies (unchanged behaviour)
    for bad in (False, "false"):
        term = Terminal()
        term.overrides["/api/footprint"] = lambda req, bad=bad: httpx.Response(200, json=footprint(req.url.params["interval"], NOW, **{field: bad}))
        fp = tf_data(collect(term), "1m").footprint
        assert fp.available and fp.candles and not any(c.coverage == "verified" or c.fully_covered for c in fp.candles)
        rest = [c for c in fp.candles if c.coverage != "incomplete"]  # disproven-incomplete candles keep their stronger label
        assert rest and all(c.coverage == "unverified" and "REST" in c.coverage_reason for c in rest) and fp.partial and any("REST" in w for w in fp.warnings)


def test_healthy_flags_true_or_absent_do_not_change_coverage() -> None:
    term = Terminal()
    term.overrides["/api/footprint"] = lambda req: httpx.Response(200, json=footprint(req.url.params["interval"], NOW, recovery_ok=True, backfill_ok=True, gap_ranges=[], missing_trades=0))
    assert [c.coverage for c in tf_data(collect(term), "1m").footprint.candles] == [c.coverage for c in tf_data(collect(Terminal()), "1m").footprint.candles]


def test_older_source_status_without_upstream_status_still_validates() -> None:
    assert SourceStatus(name="x", endpoint="/api/klines", available=False, reason="r", error_kind="http_error", http_status=500, attempts=1).upstream_status is None
