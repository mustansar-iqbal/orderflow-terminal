"""Data-reliability hardening (offline: httpx.MockTransport + fakes, no sockets, no live Binance).
HTTP 451 classification, REST-vs-WebSocket health, bounded depth backoff, backfill/recovery readiness, structured 502s."""
import asyncio
import time

import httpx
import pytest
from fastapi.testclient import TestClient

from app.binance.rest import BinanceRest, UpstreamError
from app.core import engine as engine_mod
from app.core.engine import BOOK_RETRY_MAX_S, BOOK_RETRY_MIN_S, BOOK_RETRY_RESTRICTED_MAX_S, SymbolEngine, book_backoff_delay
from app.core.footprint import Trade
from app.core.health import combine, engine_health
from app.core.metrics import metrics
from app.core.orderbook import BookState

META = {"symbol": "BTCUSDT", "tick_size": 0.1, "price_precision": 1}
SNAP = {"lastUpdateId": 100, "bids": [["10", "1"]], "asks": [["11", "1"]]}
BODY_451 = {"code": 0, "msg": "Service unavailable from a restricted location according to 'b. Eligibility' ... SECRET-UPSTREAM-TEXT"}


def diff(U, u, pu):
    return {"U": U, "u": u, "pu": pu, "b": [], "a": []}


def agg(i):
    return {"a": i, "T": 1_800_000_000_000 + i, "E": 1, "p": "100.0", "q": "1", "m": False}


def err451():
    return UpstreamError("upstream_restricted", 451, "Binance REST HTTP 451: restricted")


def rest_with(handler) -> BinanceRest:
    r = BinanceRest()
    r.http = httpx.AsyncClient(base_url="https://mock.invalid", transport=httpx.MockTransport(handler))  # never reaches a network
    return r


@pytest.fixture(autouse=True)
def clean_metrics():
    from app.core.metrics import RestHealth
    metrics.rest = RestHealth()
    saved = dict(metrics.upstream_connected), metrics.last_event_ms
    metrics.last_event_ms = 0  # a stale event timestamp left by earlier live tests would make feed_ok False
    yield
    metrics.upstream_connected.update(saved[0])
    metrics.last_event_ms = saved[1]
    metrics.rest = RestHealth()


# ---------- 1/2: REST classification ----------
async def test_rest_451_is_classified_not_retried_and_body_not_copied():
    calls = []

    def handler(req):
        calls.append(req.url.path)
        return httpx.Response(451, json=BODY_451, headers={"x-secret": "hunter2"})

    rest = rest_with(handler)
    with pytest.raises(UpstreamError) as ei:
        await rest.depth("BTCUSDT")
    e = ei.value
    assert (e.kind, e.status, e.restricted) == ("upstream_restricted", 451, True) and len(calls) == 1
    assert "SECRET-UPSTREAM-TEXT" not in str(e) and "hunter2" not in str(e) and len(str(e)) < 200
    assert e.detail() == {"error": "upstream_error", "classification": "upstream_restricted", "upstream_status": 451, "message": e.message}
    assert metrics.rest.status() == "unavailable" and metrics.rest.last_error["upstream_status"] == 451
    await rest.close()


async def test_rest_200_marks_rest_ok_and_returns_payload():
    rest = rest_with(lambda req: httpx.Response(200, json=SNAP))
    assert await rest.depth("BTCUSDT") == SNAP
    assert metrics.rest.status() == "ok" and metrics.rest.last_error is None
    await rest.close()


@pytest.mark.parametrize("exc,kind,status", [(httpx.ReadTimeout("t"), "upstream_timeout", None), (httpx.ConnectError("dns failure for secret.host"), "upstream_unreachable", None)])
async def test_rest_timeout_and_connection_errors_are_classified(exc, kind, status):
    def handler(req):
        raise exc

    rest = rest_with(handler)
    with pytest.raises(UpstreamError) as ei:
        await rest.depth("BTCUSDT")
    assert (ei.value.kind, ei.value.status) == (kind, status) and "secret.host" not in str(ei.value)
    await rest.close()


async def test_rest_other_http_error_keeps_status_and_only_numeric_code():
    rest = rest_with(lambda req: httpx.Response(400, json={"code": -1121, "msg": "Invalid symbol <script>"}))
    with pytest.raises(UpstreamError) as ei:
        await rest.depth("BAD")
    assert (ei.value.kind, ei.value.status) == ("upstream_http_error", 400) and "-1121" in str(ei.value) and "script" not in str(ei.value)
    await rest.close()


# ---------- 3/4/12: health (REST vs WebSocket) ----------
def healthy_engine():
    eng = SymbolEngine(META, None)
    eng.book.load_snapshot(SNAP)  # SYNCED, last_update_ms = now
    eng.backfill_ok = True
    return eng


def health_for(engines, *, up=True, age=0.4, history=None):
    now = int(time.time() * 1000)
    return combine(upstream_connected={"market": up, "public": up}, last_event_age_s=age, stale_after_s=5.0, rest=metrics.rest.snapshot(),
                   history=history or {"status": "ok"}, engines={s: engine_health(e, now) for s, e in engines.items()})


def test_healthy_rest_and_websocket_is_healthy():
    metrics.rest.record_success()
    h = health_for({"BTCUSDT": healthy_engine()})
    assert h["status"] == "HEALTHY" and h["reasons"] == [] and h["websocket"]["status"] == "connected" and h["order_book"]["status"] == "synced"


def test_rest_451_with_connected_websocket_is_degraded_and_ws_stays_connected():
    metrics.rest.record_failure(err451())
    eng = healthy_engine()
    eng.book.reset()  # a resync that could not fetch a snapshot
    eng.book_error, eng.book_error_kind, eng.book_failures = "depth snapshot failed: Binance REST HTTP 451", "upstream_restricted", 5
    h = health_for({"BTCUSDT": eng}, history={"status": "unavailable"})
    assert h["status"] == "DEGRADED" and h["websocket"]["status"] == "connected"
    assert h["rest"]["status"] == "unavailable" and h["rest"]["last_error"]["upstream_status"] == 451
    assert h["order_book"]["status"] == "unsynced" and h["order_book"]["symbols"]["BTCUSDT"]["error_kind"] == "upstream_restricted"
    assert any("451" in r for r in h["reasons"]) and any("order_book" in r for r in h["reasons"])


def test_websocket_disconnected_is_disconnected_and_keeps_rest_status():
    metrics.rest.record_failure(err451())
    h = health_for({"BTCUSDT": healthy_engine()}, up=False)
    assert h["status"] == "DISCONNECTED" and h["websocket"]["status"] == "disconnected" and h["rest"]["status"] == "unavailable"
    assert h["reasons"][0] == "websocket: disconnected"


def test_connected_websocket_with_stale_events_is_degraded_not_disconnected():
    metrics.rest.record_success()
    h = health_for({"BTCUSDT": healthy_engine()}, age=30.0)
    assert h["status"] == "DEGRADED" and h["websocket"]["status"] == "stale" and h["websocket"]["market"] and h["websocket"]["public"]
    assert h["rest"]["status"] == "ok" and h["reasons"] == ["websocket: stale"]  # the two status fields stay independent


def test_stale_websocket_and_failed_rest_report_both_reasons():
    metrics.rest.record_failure(err451())
    h = health_for({"BTCUSDT": healthy_engine()}, age=30.0)
    assert h["status"] == "DEGRADED" and h["websocket"]["status"] == "stale" and h["rest"]["status"] == "unavailable"
    assert h["reasons"][0] == "websocket: stale" and any("451" in r for r in h["reasons"])


def test_failed_backfill_or_recovery_degrades_health():
    metrics.rest.record_success()
    e = healthy_engine()
    e.recovery_ok = False
    h = health_for({"BTCUSDT": e})
    assert h["status"] == "DEGRADED" and h["backfill"]["status"] == "failed"


# ---------- 5: API error handling + health endpoint ----------
@pytest.fixture
def api(monkeypatch):
    import app.main as m
    monkeypatch.setitem(m.hub.meta, "BTCUSDT", META)
    return m, TestClient(m.app)  # no `with`: lifespan (Binance start-up) is not run


def test_klines_502_preserves_upstream_451(api, monkeypatch):
    m, client = api

    async def boom(*a, **k):
        raise err451()
    monkeypatch.setattr(m.hub, "history", boom)
    r = client.get("/api/klines", params={"symbol": "BTCUSDT", "interval": "1m"})
    assert r.status_code == 502
    d = r.json()["detail"]
    assert d["classification"] == "upstream_restricted" and d["upstream_status"] == 451 and d["error"] == "upstream_error" and "SECRET" not in r.text


def test_klines_502_for_unexpected_error_is_structured_and_generic(api, monkeypatch):
    m, client = api

    async def boom(*a, **k):
        raise ValueError("internal path /Users/x/secret")
    monkeypatch.setattr(m.hub, "history", boom)
    d = client.get("/api/klines", params={"symbol": "BTCUSDT", "interval": "1m"}).json()["detail"]
    assert d["classification"] == "internal_error" and d["upstream_status"] is None and "secret" not in str(d)


def test_health_endpoint_adds_market_data_and_keeps_legacy_fields(api):
    m, client = api
    metrics.upstream_connected.update(market=True, public=True)
    metrics.rest.record_failure(err451())
    h = client.get("/api/health").json()
    assert {"status", "upstream_connected", "last_event_age_s", "feed_ok", "active_symbols"} <= set(h)
    assert h["feed_ok"] is True and h["market_data"]["status"] == "DEGRADED"  # feed_ok alone must not read as 'all healthy'
    assert h["market_data"]["websocket"]["status"] == "connected" and h["market_data"]["rest"]["last_error"]["upstream_status"] == 451


async def test_hub_history_records_outcome(api, monkeypatch):
    m, _ = api

    async def boom(*a, **k):
        raise err451()
    monkeypatch.setattr(m.hub.rest, "klines", boom)
    with pytest.raises(UpstreamError):
        await m.hub.history("BTCUSDT", "1m")
    assert m.hub.history_state["status"] == "unavailable" and m.hub.history_state["last_error"]["upstream_status"] == 451

    async def ok(*a, **k):
        return []
    monkeypatch.setattr(m.hub.rest, "klines", ok)
    await m.hub.history("BTCUSDT", "1m")
    assert m.hub.history_state["status"] == "ok" and m.hub.history_state["last_error"] is None


# ---------- 7/8: depth backoff ----------
def test_backoff_is_exponential_capped_and_jittered_within_bounds():
    top = lambda: 1.0  # noqa: E731 - jitter at its upper bound = the un-jittered base
    low = lambda: 0.0  # noqa: E731
    assert [book_backoff_delay(n, rand=top) for n in range(1, 6)] == [BOOK_RETRY_MIN_S * 2 ** i for i in range(5)]
    assert book_backoff_delay(50, rand=top) == BOOK_RETRY_MAX_S and book_backoff_delay(50, restricted=True, rand=top) == BOOK_RETRY_RESTRICTED_MAX_S
    assert book_backoff_delay(3, rand=low) == book_backoff_delay(3, rand=top) / 2
    assert all(book_backoff_delay(n) <= BOOK_RETRY_MAX_S for n in range(1, 200))  # random jitter can never exceed the cap


class DepthRest:
    def __init__(self, fail_first=0, exc=None):
        self.calls, self.fail_first, self.exc = 0, fail_first, exc or err451()

    async def depth(self, symbol, limit=1000):
        self.calls += 1
        if self.calls <= self.fail_first:
            raise self.exc
        return SNAP


async def wait_for(pred, timeout=3.0):
    for _ in range(int(timeout / 0.01)):
        if pred():
            return True
        await asyncio.sleep(0.01)
    return False


async def test_repeated_451_triggers_growing_bounded_backoff_with_single_loop(monkeypatch):
    seen = []

    def spy(failures, restricted=False, rand=None):
        d = book_backoff_delay(failures, restricted)
        seen.append((failures, restricted, d))
        return 0.005  # keep the test fast; the real delay is asserted via `seen`
    monkeypatch.setattr(engine_mod, "book_backoff_delay", spy)
    rest = DepthRest(fail_first=10**6)
    eng = SymbolEngine(META, rest)
    for i in range(20):
        eng.on_depth(diff(98, 105, 97))  # a stream of diffs must not spawn competing retry loops
    assert await wait_for(lambda: len(seen) >= 6)
    first_task = eng._book_task
    eng.on_depth(diff(106, 110, 105))
    assert eng._book_task is first_task
    eng._book_task.cancel()
    assert [s[0] for s in seen[:6]] == [1, 2, 3, 4, 5, 6] and all(s[1] for s in seen)  # consecutive count, restricted flag from the 451
    assert eng.book.state is BookState.WAITING_SNAPSHOT and eng.book_msg() is None  # never synced / served after failures
    assert eng.book_error_kind == "upstream_restricted" and "451" in eng.book_error and eng.book_failures >= 6
    assert all(s[2] <= BOOK_RETRY_RESTRICTED_MAX_S for s in seen)


async def test_successful_sync_resets_backoff(monkeypatch):
    monkeypatch.setattr(engine_mod, "BOOK_RETRY_MIN_S", 0.005)
    rest = DepthRest(fail_first=4)
    eng = SymbolEngine(META, rest)
    eng.on_depth(diff(98, 105, 97))
    assert await wait_for(lambda: eng.book.state is BookState.SYNCED)
    assert rest.calls == 5 and eng.book_failures == 0 and eng.book_retry_in_s == 0.0 and eng.book_error == "" and eng.book_error_kind == ""
    # a later resync starts again from the short delay
    eng.book.reset()
    rest.calls, rest.fail_first = 0, 1
    eng.on_depth(diff(98, 105, 97))
    assert await wait_for(lambda: eng.book.state is BookState.SYNCED) and rest.calls == 2


# ---------- 9/10: backfill / recovery readiness ----------
class TradesRest:
    def __init__(self, fail=False, pages=None):
        self.fail, self.pages = fail, pages or {}

    async def agg_trades(self, symbol, **kw):
        if self.fail:
            raise err451()
        return self.pages.get(kw.get("fromId"), [{"a": 5, "T": 1_800_000_000_000, "p": "100", "q": "1", "m": False}])


async def test_failed_backfill_keeps_live_pipeline_but_not_history_ready():
    eng = SymbolEngine(META, TradesRest(fail=True))
    eng.on_agg_trade(agg(10))  # arrives during backfill: buffered
    await eng.backfill()
    assert eng.ready is True  # live trades are applied from now on
    assert eng.backfill_ok is False and "451" in eng.backfill_error
    snap = eng.snapshot("1m", 1, 10)
    assert snap["ready"] is True and snap["backfill_ok"] is False and snap["recovery_ok"] is None
    assert engine_health(eng, 0)["backfill"]["status"] == "failed"
    assert eng.store.coverage_start_ms == agg(10)["T"]  # only the real live trade; nothing fabricated for the missing history


async def test_successful_backfill_marks_history_ready():
    eng = SymbolEngine(META, TradesRest())
    await eng.backfill()
    assert eng.ready and eng.backfill_ok is True and eng.backfill_error == ""


class RecoveryFailsAfterStreamResumes(TradesRest):
    def __init__(self, eng):
        super().__init__(fail=True)
        self.eng = eng

    async def agg_trades(self, symbol, **kw):
        self.eng.on_agg_trade(agg(20))  # the live stream resumes while recovery runs: buffered, then drained after the failure
        return await super().agg_trades(symbol, **kw)


async def test_failed_recovery_is_reported_and_real_id_gap_is_preserved():
    eng = SymbolEngine(META, TradesRest())
    await eng.backfill()  # store holds id 5
    eng.rest = RecoveryFailsAfterStreamResumes(eng)
    n = await eng.recover()  # REST cannot fill the hole
    assert n == 0 and eng.recovery_ok is False and "451" in eng.recovery_error
    assert eng.store.gaps == 1 and eng.store.gap_ranges == [(6, 19)] and eng.store.missing_trades == 14  # the hole is recorded, not zero-filled
    snap = eng.snapshot("1m", 1, 10)
    assert snap["recovery_ok"] is False and snap["gap_ranges"] == [[6, 19]] and snap["missing_trades"] == 14
    assert snap["gap_windows_complete"] is True and [(w["first_id"], w["last_id"], w["ts_certain"]) for w in snap["gap_windows"]] == [(6, 19, True)]
    assert snap["gap_windows"][0]["prev_ts"] == 1_800_000_000_000  # id 5 (TradesRest page)
    assert snap["gap_windows"][0]["next_ts"] == agg(20)["T"]  # real boundary trades
    assert sum(sum(b + a for b, a in c.levels.values()) for c in eng.store.candles.values()) == 2.0  # exactly the 2 real trades (ids 5, 20)


# ---------- S/R history circuit breaker (persistent 451) ----------
MIN = 60_000


def test_breaker_stays_closed_below_threshold_and_for_non_451_failures():
    r = metrics.rest
    for _ in range(2):
        r.record_failure(err451())
    assert r.background_allowed(0) and r.background_allowed(1)  # 2 failures: not persistent yet
    r.record_success()
    for _ in range(10):
        r.record_failure(UpstreamError("upstream_timeout", None, "timed out"))
    assert all(r.background_allowed(i) for i in range(5))  # timeouts never pause optional work: only a persistent restriction does


def test_breaker_open_allows_one_bounded_probe_per_interval_and_closes_on_success():
    r = metrics.rest
    for _ in range(3):
        r.record_failure(err451())
    allowed = [t for t in range(0, 61 * MIN, MIN) if r.background_allowed(t)]
    assert allowed == [0, 15 * MIN, 30 * MIN, 45 * MIN, 60 * MIN]  # first call is the first probe, then one per 15 min: never a tight loop
    r.record_success()  # any successful REST response (probe or not) resets
    assert not r.restricted_persistent() and all(r.background_allowed(61 * MIN + i) for i in range(5))
    r.record_failure(err451())  # a fresh isolated failure does not re-open the breaker
    assert r.background_allowed(62 * MIN) and r.background_allowed(62 * MIN)


async def test_sr_history_refresh_pauses_during_451_probes_and_recovers(monkeypatch):
    clock, seen, state = [0], [], {"restricted": True}

    def handler(req):
        seen.append(req.url.path)
        return httpx.Response(451, json=BODY_451) if state["restricted"] else httpx.Response(200, json=[])

    eng = SymbolEngine(META, rest_with(handler))
    orig = metrics.rest.background_allowed
    monkeypatch.setattr(metrics.rest, "background_allowed", lambda: orig(clock[0]))  # deterministic clock; same code path as production
    for _ in range(3):  # three restricted failures elsewhere (e.g. depth retries) open the breaker
        metrics.rest.record_failure(err451())
    for tick in range(12):  # the hub's 5-minute cadence for 1 hour
        clock[0] = tick * 5 * MIN
        await eng.refresh_history()
    assert len(seen) == 4  # probes at 0, 15, 30, 45 min only: 12 ticks -> 4 requests, no extra retry loops
    assert metrics.rest.status() == "unavailable"
    state["restricted"] = False  # restriction lifted: the next probe succeeds and resets everything
    clock[0] = 60 * MIN
    await eng.refresh_history()
    assert len(seen) == 5 and metrics.rest.status() == "ok" and not metrics.rest.restricted_persistent()
    clock[0] += 5 * MIN
    await eng.refresh_history()
    assert len(seen) == 6  # breaker closed: normal 5-minute cadence resumes immediately
    await eng.rest.close()


def test_breaker_does_not_gate_required_rest_or_websocket_paths():
    import inspect
    from app.binance import rest as rest_mod
    from app.core import hub as hub_mod
    for src in (inspect.getsource(rest_mod), inspect.getsource(hub_mod)):
        assert "background_allowed" not in src  # only the optional S/R refresh consults it
    assert "background_allowed" in inspect.getsource(SymbolEngine.refresh_history)


# ---------- Phase 3.7: historical id gaps are a data-quality warning, not a health failure ----------
def test_historical_gap_windows_warn_but_do_not_degrade_health():
    metrics.rest.record_success()
    eng = healthy_engine()
    eng.store.add(Trade(1, 1000, 100.0, 1, False)), eng.store.add(Trade(5, 2000, 100.0, 1, False))  # one historical hole, feed otherwise healthy
    h = health_for({"BTCUSDT": eng})
    assert h["status"] == "HEALTHY" and h["reasons"] == []
    assert h["backfill"]["symbols"]["BTCUSDT"]["historical_gap_windows"] == 1 and h["backfill"]["symbols"]["BTCUSDT"]["gap_windows_complete"] is True
    assert len(h["data_quality_warnings"]) == 1 and "BTCUSDT: 1 historical aggTrade id gap(s), 3 trade(s) missing" in h["data_quality_warnings"][0]
    assert health_for({"BTCUSDT": healthy_engine()})["data_quality_warnings"] == []
