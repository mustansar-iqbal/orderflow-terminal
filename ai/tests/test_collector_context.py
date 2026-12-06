"""Phase 2 tests (part 2): live context, liquidations, stale/missing data, failure isolation, client reliability, immutability, endpoints."""
from __future__ import annotations

import json
import sys
from typing import Any

import httpx
import pytest
from pydantic import ValidationError

from orderflow_ai import main as main_module
from orderflow_ai.config import Settings
from orderflow_ai.parsers import ShapeError, datum, parse_liquidations, parse_order_book
from orderflow_ai.snapshot import MarketSnapshot
from orderflow_ai.terminal_client import SourceError
from tests.fake_terminal import NOW, Terminal, footprint, health, liquidations, make_client
from tests.test_collector import collect, tf_data


# ---------- 5, 8, 9: missing never zero; no fabricated L2; latest-only funding ----------
def _walk(o: Any):
    if isinstance(o, dict):
        for v in o.values():
            yield from _walk(v)
    elif isinstance(o, list):
        for v in o:
            yield from _walk(v)
    else:
        yield o


def test_missing_values_are_null_with_reason_never_zero() -> None:
    term = Terminal()
    p = footprint("1m", NOW)
    del p["price"]["bbo"]
    p["price"]["mark"]["index"] = None
    p["book"] = None
    term.overrides["/api/footprint"] = httpx.Response(200, json=p)
    c = collect(term).context
    for d in (c.best_bid, c.best_ask, c.best_bid_qty, c.best_ask_qty, c.index_price):
        assert (d.value, d.available) == (None, False) and d.reason
    assert c.mark_price.available and c.mark_price.value == 60001.0  # unrelated fields still available
    assert not c.order_book.available and c.order_book.bids == () and c.order_book.spread is None and c.order_book.imbalance_top10 is None


def test_order_book_is_live_only_and_historical_l2_is_never_fabricated() -> None:
    c = collect().context
    assert c.order_book.available and c.order_book.live_only and c.order_book.historical_available is False
    assert not hasattr(tf_data(collect(), "1m").candles, "order_book")  # no per-candle / historical L2 field exists anywhere
    assert "order_book" not in json.dumps([t.model_dump(mode="json") for t in collect().timeframes])
    absent = parse_order_book(None, NOW)
    assert not absent.available and "no historical L2" in absent.reason


@pytest.mark.parametrize("book", [{"bids": [], "asks": [[1, 1]], "ts": NOW}, {"bids": [[2, 1]], "asks": [[1, 1]], "ts": NOW},  # crossed
                                  {"bids": [[1, 1], [2, 1]], "asks": [[3, 1]], "ts": NOW},  # unsorted
                                  {"bids": [[1, 0]], "asks": [[2, 1]], "ts": NOW}, {"bids": [[1, 1]], "asks": [[2, 1]]}, "junk", {"bids": [["a", 1]], "asks": [[2, 1]], "ts": NOW}])
def test_invalid_order_book_rejected(book: Any) -> None:
    assert not parse_order_book(book, NOW).available


def test_funding_is_latest_only_not_historical() -> None:
    f = collect().context.funding
    assert f.scope == "latest_only" and f.historical_available is False and f.rate.value == 0.0001 and f.next_funding_time is not None
    assert "funding" not in json.dumps([t.model_dump(mode="json") for t in collect().timeframes])  # never attached to historical candles
    with pytest.raises(ValidationError):
        type(f)(rate=f.rate, historical_available=True)


# ---------- 10: liquidations ----------
def test_liquidation_limitations_are_explicit_and_other_symbols_filtered() -> None:
    liq = collect().context.liquidations
    assert liq.available and liq.observed_only and liq.memory_only and liq.observation_start is None
    assert [e.side for e in liq.events] == ["LONG"] and len(liq.events) == 1  # ETHUSDT event excluded
    text = " ".join(liq.limitations)
    assert "observed-only" in text and "memory-only" in text and "does NOT mean no liquidations" in text


def test_liquidations_respect_decision_time_and_lookback_and_buffer_full() -> None:
    evs = [{"ts": NOW + 5_000, "symbol": "BTCUSDT", "side": "SHORT", "price": 1.0, "qty": 1.0, "usd": 1.0},  # after the decision: future
           {"ts": NOW - 2 * 3_600_000, "symbol": "BTCUSDT", "side": "LONG", "price": 1.0, "qty": 1.0, "usd": 1.0},  # outside 60 min lookback
           {"ts": NOW - 1_000, "symbol": "BTCUSDT", "side": "LONG", "price": 1.0, "qty": 1.0, "usd": 1.0},
           {"ts": NOW - 900, "symbol": "BTCUSDT", "side": "BAD", "price": 1.0, "qty": 1.0, "usd": 1.0}]
    b = parse_liquidations(liquidations(NOW, stored=5000, cap=5000, events=evs), "BTCUSDT", NOW, 60)
    assert len(b.events) == 1 and b.buffer_full and any("evicted" in x for x in b.limitations) and any("malformed" in x for x in b.limitations)


def test_empty_liquidations_do_not_claim_zero_liquidations() -> None:
    b = parse_liquidations(liquidations(NOW, events=[]), "BTCUSDT", NOW, 60)
    assert b.available and b.events == () and b.last_event_time is None and any("does NOT mean" in x for x in b.limitations)


@pytest.mark.parametrize("payload", [[], {"events": 1, "diag": {}}, {"events": []}, None])
def test_invalid_liquidation_shape_rejected(payload: Any) -> None:
    with pytest.raises(ShapeError):
        parse_liquidations(payload, "BTCUSDT", NOW, 60)


# ---------- 12: stale ----------
def test_stale_live_values_are_unavailable_and_flagged() -> None:
    d = datum(60000.0, NOW - 60_000, NOW, "last price")
    assert d.value is None and not d.available and d.stale and "stale" in d.reason and d.age_ms == 60_000
    assert datum(1.0, NOW + 60_000, NOW, "x").reason.endswith("future")
    assert "no source timestamp" in datum(1.0, None, NOW, "x").reason
    assert datum(1.0, NOW - 500, NOW, "x").available


def test_stale_book_and_trade_in_a_collection() -> None:
    term = Terminal()
    p = footprint("1m", NOW)
    p["price"]["last_trade_ms"] = NOW - 120_000
    p["book"]["ts"] = NOW - 120_000
    term.overrides["/api/footprint"] = httpx.Response(200, json=p)
    c = collect(term).context
    assert c.last_price.stale and c.last_price.value is None and c.order_book.stale and not c.order_book.available and c.mark_price.available


def test_stale_candle_history_is_flagged_and_feed_unhealthy_warns() -> None:
    term = Terminal()
    term.overrides["/api/health"] = httpx.Response(200, json=health(feed_ok=False))
    snap = collect(term)
    assert snap.context.feed.feed_ok is False and any("feed_ok=false" in w for w in snap.warnings)


def test_past_decision_makes_live_only_data_unavailable() -> None:
    snap = collect(decision_ms=NOW - 3_600_000)
    assert not snap.context.last_price.available and "live-only data cannot be point-in-time" in snap.context.last_price.reason
    assert not snap.context.order_book.available and snap.context.liquidations.available  # liquidations are filtered by decision time instead
    with pytest.raises(ValueError):
        collect(decision_ms=NOW + 1)


# ---------- 13, 14: failures ----------
def test_backend_timeout_is_handled_bounded_and_does_not_crash() -> None:
    term = Terminal()
    for p in ("/api/health", "/api/klines", "/api/footprint", "/api/liquidations"):
        term.overrides[p] = httpx.ReadTimeout("t")
    snap = collect(term)
    assert len(term.calls) == 2  # health: 1 try + 1 retry, then the circuit breaker skips the other 15 sources
    assert all(not t.candles.available and not t.footprint.available for t in snap.timeframes)
    assert not snap.context.feed.available and not snap.context.last_price.available and not snap.context.liquidations.available
    assert snap.errors and "timed out" in snap.errors[0]
    assert sum(1 for s in snap.sources if s.reason and s.reason.startswith("skipped")) == 15
    assert "localhost" not in json.dumps(snap.model_dump(mode="json")) and "8000" not in json.dumps(snap.model_dump(mode="json"))


def test_unreachable_backend_degrades_every_source_explicitly() -> None:
    term = Terminal()
    term.overrides["/api/health"] = httpx.ConnectError("refused http://localhost:8000")
    snap = collect(term)
    assert all(not s.available for s in snap.sources) and snap.sources[0].error_kind == "unreachable"
    assert "localhost" not in " ".join(snap.errors)  # SDK/exception text never leaks


def test_one_failed_source_does_not_invalidate_the_others() -> None:
    term = Terminal()
    term.overrides[("/api/klines", "1h")] = httpx.Response(502, json={"detail": "binance klines failed"})
    term.overrides["/api/liquidations"] = httpx.Response(500)
    snap = collect(term)
    bad = tf_data(snap, "1h")
    assert not bad.candles.available and bad.candles.candles == () and bad.footprint.available  # same timeframe, other source fine
    assert all(t.candles.available and t.footprint.available for t in snap.timeframes if t.timeframe != "1h")
    assert snap.context.last_price.available and snap.context.order_book.available and not snap.context.liquidations.available
    assert len(snap.errors) == 2


# ---------- client reliability ----------
def test_transient_failure_retried_once_then_succeeds() -> None:
    term, n = Terminal(), {"n": 0}

    def flaky(req: httpx.Request) -> httpx.Response:
        n["n"] += 1
        return httpx.Response(503) if n["n"] == 1 else httpx.Response(200, json=health())
    term.overrides["/api/health"] = flaky
    client, sleeps = make_client(term)
    assert client.get("/api/health").attempts == 2 and sleeps == [0.5]


def test_retries_are_bounded() -> None:
    term = Terminal()
    term.overrides["/api/health"] = httpx.Response(503)
    client, _ = make_client(term, terminal_max_retries=2)
    with pytest.raises(SourceError) as e:
        client.get("/api/health")
    assert e.value.attempts == 3 and e.value.kind == "http_error" and len(term.calls) == 3


@pytest.mark.parametrize("status,kind", [(400, "http_error"), (404, "not_found")])
def test_non_transient_errors_are_not_retried(status: int, kind: str) -> None:
    term = Terminal()
    term.overrides["/api/health"] = httpx.Response(status)
    client, sleeps = make_client(term)
    with pytest.raises(SourceError) as e:
        client.get("/api/health")
    assert e.value.kind == kind and len(term.calls) == 1 and not sleeps


def test_rate_limit_honours_capped_retry_after() -> None:
    term, n = Terminal(), {"n": 0}

    def limited(req: httpx.Request) -> httpx.Response:
        n["n"] += 1
        return httpx.Response(429, headers={"Retry-After": "999"}) if n["n"] == 1 else httpx.Response(200, json=health())
    term.overrides["/api/health"] = limited
    client, sleeps = make_client(term)
    assert client.get("/api/health").attempts == 2 and sleeps == [5.0]  # capped


def test_rate_limit_exhausted_is_classified() -> None:
    term = Terminal()
    term.overrides["/api/health"] = httpx.Response(429, headers={"Retry-After": "1"})
    client, _ = make_client(term)
    with pytest.raises(SourceError) as e:
        client.get("/api/health")
    assert e.value.kind == "rate_limited"


def test_identical_requests_are_cached_briefly() -> None:
    term = Terminal()
    client, _ = make_client(term)
    client._s = Settings(terminal_cache_ttl_seconds=30)
    a, b = client.get("/api/liquidations"), client.get("/api/liquidations")
    assert len(term.calls) == 1 and b.attempts == 0 and a.payload == b.payload
    client.get("/api/klines", symbol="BTCUSDT", interval="1m")  # different params are different cache keys
    assert len(term.calls) == 2


def test_client_only_reads_whitelisted_paths_with_get() -> None:
    client, _ = make_client(Terminal())
    for bad in ("/api/diagnostics", "/api/price-check", "/ws", "/fapi/v1/order", "/api/tickers"):
        with pytest.raises(ValueError):
            client.get(bad)
    term = Terminal()
    collect(term)
    assert {c[0] for c in term.calls} == {"/api/health", "/api/klines", "/api/footprint", "/api/liquidations"}
    assert all(p.get("symbol", "BTCUSDT") == "BTCUSDT" for _, p in term.calls)


def test_logs_contain_no_url(caplog: pytest.LogCaptureFixture) -> None:
    term = Terminal()
    term.overrides["/api/health"] = httpx.ConnectError("boom http://secret-host:9999")
    with caplog.at_level("DEBUG"):
        collect(term)
    assert "secret-host" not in caplog.text and "9999" not in caplog.text and "terminal_request_failed" in caplog.text


# ---------- 15, 16: timezone + immutability ----------
def test_all_timestamps_are_timezone_aware_utc() -> None:
    snap = collect()
    from datetime import datetime, timedelta

    def stamps(o: Any):
        if isinstance(o, datetime):
            yield o
        elif hasattr(o, "model_fields"):
            for k in type(o).model_fields:
                yield from stamps(getattr(o, k))
        elif isinstance(o, tuple):
            for v in o:
                yield from stamps(v)
    found = list(stamps(snap))
    assert len(found) > 100 and all(d.tzinfo is not None and d.utcoffset() == timedelta(0) for d in found)
    d = snap.model_dump()
    d["decision_time"] = d["decision_time"].replace(tzinfo=None)
    with pytest.raises(ValidationError, match="timezone-aware UTC"):
        MarketSnapshot.model_validate(d)
    from datetime import timezone
    d["decision_time"] = snap.decision_time.astimezone(timezone(timedelta(hours=5)))
    with pytest.raises(ValidationError, match="timezone-aware UTC"):
        MarketSnapshot.model_validate(d)


def test_snapshot_is_immutable_at_every_level() -> None:
    snap = collect()
    for obj, attr, val in ((snap, "symbol", "ETHUSDT"), (snap.context, "last_price", None), (snap.timeframes[0].candles.candles[0], "close", 1.0),
                           (snap.context.funding, "scope", "x"), (snap.sources[0], "available", False)):
        with pytest.raises(ValidationError):
            setattr(obj, attr, val)
    assert isinstance(snap.timeframes, tuple) and isinstance(snap.timeframes[0].candles.candles, tuple) and isinstance(snap.errors, tuple)
    with pytest.raises(AttributeError):
        snap.timeframes.append(1)  # type: ignore[attr-defined]
    with pytest.raises(TypeError):
        snap.timeframes[0] = None  # type: ignore[index]


def test_unique_snapshot_ids_and_schema_version() -> None:
    a, b = collect(), collect()
    assert a.snapshot_id != b.snapshot_id and a.snapshot_id.startswith("snap_") and a.schema_version == "2"
    assert a.collection_started <= a.collection_completed and a.decision_time <= a.collection_started


# ---------- 8 (API): endpoints ----------
@pytest.fixture
def api(monkeypatch: pytest.MonkeyPatch):
    from fastapi.testclient import TestClient
    term = Terminal(now=NOW)
    monkeypatch.setattr(main_module, "settings", Settings(terminal_cache_ttl_seconds=0, snapshot_min_interval_seconds=0, snapshot_store_size=2))
    monkeypatch.setattr(main_module, "_new_client", lambda: make_client(term)[0])
    monkeypatch.setattr(main_module, "_last_collect_monotonic", 0.0)
    main_module._snapshots.clear()
    return TestClient(main_module.app), term


def test_post_snapshot_then_get_returns_the_same_object(api) -> None:
    client, _ = api
    r = client.post("/snapshots")
    assert r.status_code == 201
    got = client.get(f"/snapshots/{r.json()['snapshot_id']}")
    assert got.status_code == 200 and got.json() == r.json()
    MarketSnapshot.model_validate(r.json())
    assert client.get("/snapshots/nope").status_code == 404


def test_snapshot_store_is_bounded(api) -> None:
    client, _ = api
    ids = [client.post("/snapshots").json()["snapshot_id"] for _ in range(3)]
    assert client.get(f"/snapshots/{ids[0]}").status_code == 404 and client.get(f"/snapshots/{ids[2]}").status_code == 200


def test_snapshot_endpoint_is_rate_limited(api, monkeypatch: pytest.MonkeyPatch) -> None:
    client, term = api
    monkeypatch.setattr(main_module, "settings", Settings(terminal_cache_ttl_seconds=0, snapshot_min_interval_seconds=60))
    assert client.post("/snapshots").status_code == 201
    n = len(term.calls)
    r = client.post("/snapshots")
    assert r.status_code == 429 and "Retry-After" in r.headers and len(term.calls) == n  # no collection happened


def test_snapshot_endpoint_survives_backend_down(api) -> None:
    client, term = api
    for p in ("/api/health", "/api/klines", "/api/footprint", "/api/liquidations"):
        term.overrides[p] = httpx.ConnectError("x")
    r = client.post("/snapshots")
    assert r.status_code == 201 and r.json()["errors"] and all(not s["available"] for s in r.json()["sources"])


def test_health_never_collects_and_hides_terminal_url(api) -> None:
    client, term = api
    r = client.get("/health")
    assert r.status_code == 200 and term.calls == [] and "terminal" not in json.dumps(r.json()).lower() and "8000" not in r.text
    assert set(r.json()) == {"status", "service", "execution_mode", "symbol", "provider", "server_ms"}


def test_snapshot_json_never_contains_the_backend_url(api) -> None:
    client, _ = api
    assert "localhost" not in client.post("/snapshots").text


# ---------- 18, 19: no LLM / no trading ----------
def test_collection_never_imports_or_calls_an_llm_provider(api, monkeypatch: pytest.MonkeyPatch) -> None:
    client, _ = api
    for m in [k for k in sys.modules if k.startswith(("boto3", "botocore", "orderflow_ai.providers"))]:
        monkeypatch.delitem(sys.modules, m)
    assert client.post("/snapshots").status_code == 201
    assert not [k for k in sys.modules if k.startswith(("boto3", "botocore", "orderflow_ai.providers", "ollama", "openai", "anthropic"))]


def test_collector_modules_have_no_trading_surface() -> None:
    import inspect
    from orderflow_ai import collector, parsers, snapshot, terminal_client
    src = "".join(inspect.getsource(m) for m in (collector, parsers, snapshot, terminal_client)).lower()
    for word in ("neworder", "/fapi/", "apikey", "api_key", "secret", "signature", "hmac", "ollama", "bedrock", "post(", ".put(", ".delete("):
        assert word not in src, word
