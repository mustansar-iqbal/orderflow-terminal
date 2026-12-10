"""Hub subscription management, history, health and background loops (fakes only; loop sleeps are replaced by a counting fake)."""
import asyncio
import json
from types import SimpleNamespace

import pytest

from app import persist
from app.binance.rest import UpstreamError
from app.core import hub as hub_mod
from app.core.engine import SymbolEngine
from app.core.hub import Client, Hub
from app.core.metrics import metrics
from tests.test_cov_hub import ETH, META, NOW, FakeRest, FakeStream, FakeWs, drain, one_min_rows

M = 60_000


class AsyncioProxy:
    """Stands in for `asyncio` inside app.core.hub: every attribute is real except `sleep`, which lets `stop_after - 1` calls through
    and then cancels the loop under test."""

    def __init__(self, stop_after):
        self.calls, self.stop_after = [], stop_after

    def __getattr__(self, name):
        return getattr(asyncio, name)

    async def sleep(self, delay):
        self.calls.append(delay)
        await asyncio.sleep(0)
        if len(self.calls) >= self.stop_after:
            raise asyncio.CancelledError


def patch_sleep(monkeypatch, stop_after):
    proxy = AsyncioProxy(stop_after)
    monkeypatch.setattr(hub_mod, "asyncio", proxy)
    return proxy


@pytest.fixture
async def hub(monkeypatch):
    h = Hub()
    h.rest, h.market, h.public = FakeRest(), FakeStream("market"), FakeStream("public")
    h.meta = {"BTCUSDT": META, "ETHUSDT": ETH}
    monkeypatch.setattr(persist, "writer", None)
    saved = metrics.dropped, metrics.events_processed, metrics.last_event_ms, metrics.broadcasts
    yield h
    metrics.dropped, metrics.events_processed, metrics.last_event_ms, metrics.broadcasts = saved
    tasks = [t for e in h.engines.values() for t in (e._book_task, e._sr_task) if t]
    for t in tasks:
        t.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)


def attached(hub, symbol):
    """A client already bound to a bare engine (no subscribe(): that would start the engine's own 60 s S/R loop)."""
    hub.engines[symbol] = SymbolEngine(hub.meta[symbol], None)
    c = client(hub)
    c.sub, c.symbol, c.interval = (symbol, "1m"), symbol, "1m"
    return c


def client(hub):
    c = Client(FakeWs())
    hub.clients.add(c)
    return c


# ---- subscribe validation ----
@pytest.mark.parametrize("symbol,interval,group,msg", [("NOPEUSDT", "1m", 1, "unknown or unsupported symbol"),
                                                       ("BTCUSDT", "7m", 1, "unsupported interval"),
                                                       ("BTCUSDT", "1m", 0, "group out of range"),
                                                       ("BTCUSDT", "1m", 1001, "group out of range")])
async def test_subscribe_rejects_bad_input_without_touching_the_current_subscription(hub, symbol, interval, group, msg):
    c = client(hub)
    await hub.subscribe(c, "BTCUSDT", "1m", 1)
    with pytest.raises(ValueError, match=msg):
        await hub.subscribe(c, symbol, interval, group)
    assert c.sub == ("BTCUSDT", "1m") and "BTCUSDT" in hub.engines


async def test_subscribe_snapshot_contains_history_stats_zones_and_registers_client(hub):
    c = client(hub)
    await hub.subscribe(c, "BTCUSDT", "1m", 5)
    snap = drain(c)[0]
    assert snap["type"] == "snapshot" and snap["interval"] == "1m" and snap["hist_error"] is None and len(snap["klines"]) == 40
    assert snap["symbol"] == "BTCUSDT" and snap["group"] == 5 and snap["partial_klines"] == [] and snap["zones"] is None and "stats" in snap
    assert (c.symbol, c.interval, c.group) == ("BTCUSDT", "1m", 5)
    assert ("sub", ["btcusdt@kline_1m"]) in hub.market.log and ("sub", ["btcusdt@depth@100ms", "btcusdt@bookTicker"]) in hub.public.log


async def test_snapshot_includes_last_zone_message_once_the_engine_has_one(hub):
    eng = await hub._ensure_engine("BTCUSDT")
    eng.on_agg_trade({"a": 6, "T": NOW, "E": NOW, "p": "100", "q": "1", "m": False}, 1)
    eng.zones.last_msg = {"type": "zones"}
    c = client(hub)
    await hub.subscribe(c, "BTCUSDT", "1m", 1)
    assert drain(c)[0]["zones"] == {"type": "zones"}


async def test_timeframe_change_swaps_only_the_kline_stream_and_ref_counts_shared_streams(hub):
    a, b = client(hub), client(hub)
    await hub.subscribe(a, "BTCUSDT", "1m", 1)
    await hub.subscribe(b, "BTCUSDT", "1m", 1)
    assert hub.refs["btcusdt@kline_1m"] == 2
    await hub.subscribe(a, "BTCUSDT", "5m", 1)  # a leaves 1m (b still holds it), joins 5m
    assert hub.refs["btcusdt@kline_1m"] == 1 and hub.refs["btcusdt@kline_5m"] == 1
    assert ("unsub", ["btcusdt@kline_1m"]) not in hub.market.log
    await hub.subscribe(b, "BTCUSDT", "5m", 1)  # last holder leaves 1m -> upstream unsubscribe
    assert ("unsub", ["btcusdt@kline_1m"]) in hub.market.log and "btcusdt@kline_1m" not in hub.refs
    assert hub.sym_clients["BTCUSDT"] == 2


async def test_engine_creation_failure_leaves_no_half_registered_client(hub, monkeypatch):
    async def boom(symbol):
        raise RuntimeError("engine start failed")
    monkeypatch.setattr(hub, "_ensure_engine", boom)
    c = client(hub)
    with pytest.raises(RuntimeError, match="engine start failed"):
        await hub.subscribe(c, "BTCUSDT", "1m", 1)
    assert c.sub is None and c.symbol is None and hub.sym_clients.get("BTCUSDT", 0) == 0


async def test_subscribe_returns_without_snapshot_when_client_switched_while_loading(hub, monkeypatch):
    c = client(hub)
    orig = hub._history_or_error

    async def switching(symbol, interval):
        out = await orig(symbol, interval)
        c.sub = ("ETHUSDT", "1m")  # client moved on during the awaited history fetch
        return out
    monkeypatch.setattr(hub, "_history_or_error", switching)
    await hub.subscribe(c, "BTCUSDT", "1m", 1)
    assert drain(c) == []


async def test_history_failure_blanks_chart_but_snapshot_still_ships_live_state(hub):
    hub.rest.fail_klines = True
    c = client(hub)
    await hub.subscribe(c, "BTCUSDT", "1m", 1)
    snap = drain(c)[0]
    assert snap["klines"] == [] and "1m history unavailable" in snap["hist_error"] and snap["ready"] is True


async def test_derived_2m_subscription_seeds_a_live_aggregator_and_rides_the_1m_stream(hub):
    c = client(hub)
    await hub.subscribe(c, "BTCUSDT", "2m", 1)
    assert ("BTCUSDT", "2m") in hub.aggs and hub.refs["btcusdt@kline_1m"] == 1 and "btcusdt@kline_2m" not in hub.refs
    assert hub.rest.kline_calls[-1][1] == "1m" and hub.rest.kline_calls[-1][4] is True
    assert drain(c)[0]["interval"] == "2m"


# ---- unsubscribe ----
async def test_unsubscribe_without_subscription_is_a_noop(hub):
    c = client(hub)
    await hub.unsubscribe(c)
    assert hub.engines == {} and hub.market.log == []


async def test_last_client_leaving_tears_down_engine_tasks_aggs_and_upstream_streams(hub):
    a, b = client(hub), client(hub)
    await hub.subscribe(a, "BTCUSDT", "2m", 1)
    await hub.subscribe(b, "BTCUSDT", "2m", 1)
    eng = hub.engines["BTCUSDT"]
    eng._book_task = asyncio.create_task(asyncio.sleep(60))
    await hub.unsubscribe(a)
    assert "BTCUSDT" in hub.engines and a.sub is None  # b still needs it
    await hub.unsubscribe(b)
    await asyncio.sleep(0)
    assert "BTCUSDT" not in hub.engines and ("BTCUSDT", "2m") not in hub.aggs and "BTCUSDT" not in hub.sym_clients
    assert eng._book_task.cancelled() and eng._sr_task.cancelled()
    assert ("unsub", ["btcusdt@aggTrade", "btcusdt@markPrice@1s"]) in hub.market.log
    assert ("unsub", ["btcusdt@depth@100ms", "btcusdt@bookTicker"]) in hub.public.log


async def test_unsubscribe_tolerates_missing_engine_and_idle_tasks(hub):
    c = client(hub)
    c.sub = ("ETHUSDT", "1m")
    hub.sym_clients["ETHUSDT"] = 1
    hub.refs["ethusdt@kline_1m"] = 1
    await hub.unsubscribe(c)  # engine never existed
    eng = SymbolEngine(ETH, None)
    hub.engines["ETHUSDT"] = eng  # engine with no background tasks started
    d = client(hub)
    d.sub = ("ETHUSDT", "1m")
    hub.sym_clients["ETHUSDT"] = 1
    hub.refs["ethusdt@kline_1m"] = 1
    await hub.unsubscribe(d)
    assert "ETHUSDT" not in hub.engines


async def test_ensure_engine_is_created_once_even_for_concurrent_callers(hub):
    a, b = await asyncio.gather(hub._ensure_engine("BTCUSDT"), hub._ensure_engine("BTCUSDT"))
    assert a is b and sum(1 for k, v in hub.market.log if k == "sub") == 1


# ---- history ----
async def test_history_state_tracks_failures_with_classification_and_recovery(hub):
    hub.rest.fail_klines = True
    with pytest.raises(RuntimeError):
        await hub.history("BTCUSDT", "5m")
    st = hub.history_state
    assert st["status"] == "unavailable" and st["last_error"]["classification"] == "error" and st["last_error"]["upstream_status"] is None
    hub.rest.fail_klines = False
    await hub.history("BTCUSDT", "5m")
    assert hub.history_state["status"] == "ok" and hub.history_state["last_error"] is None

    async def restricted(*a, **k):
        raise UpstreamError("upstream_restricted", 451, "restricted")
    hub.rest.klines = restricted
    with pytest.raises(UpstreamError):
        await hub.history("BTCUSDT", "5m")
    assert hub.history_state["last_error"]["classification"] == "upstream_restricted" and hub.history_state["last_error"]["upstream_status"] == 451


async def test_native_interval_history_passes_through_without_partials(hub):
    out = await hub.history("BTCUSDT", "5m", 10, 123)
    assert len(out[0]) == 10 and out[1] == [] and out[2] == [] and hub.rest.kline_calls[-1] == ("BTCUSDT", "5m", 10, 123, False)


async def test_derived_history_reports_partial_bucket_when_a_source_minute_is_missing(hub):
    rows = one_min_rows(40)
    del rows[20]  # a hole in the middle of the window

    async def klines(symbol, interval, count=1000, end_ms=None, full=False):
        return rows
    hub.rest.klines = klines
    candles, partial, src = await hub.history("BTCUSDT", "2m", 10)
    assert len(candles) == 10 and len(partial) <= 1 and src == rows and all(len(c) == 7 for c in candles)


# ---- health ----
async def test_market_data_health_reports_each_engine_and_ws_freshness(hub):
    eng = await hub._ensure_engine("BTCUSDT")
    eng.book.load_snapshot({"lastUpdateId": 1, "bids": [["99", "1"]], "asks": [["101", "1"]]})
    saved = dict(metrics.upstream_connected), metrics.last_event_ms
    metrics.upstream_connected.update(market=True, public=True)
    metrics.last_event_ms = 0
    try:
        h = hub.market_data_health()
    finally:
        metrics.upstream_connected.update(saved[0])
        metrics.last_event_ms = saved[1]
    assert h["websocket"]["status"] == "connected" and h["websocket"]["last_event_age_s"] is None and "BTCUSDT" in h["order_book"]["symbols"]


# ---- flush loop ----
async def test_flush_loop_batches_trades_large_and_book_only_for_ready_engines_with_data(hub, monkeypatch):
    c = attached(hub, "BTCUSDT")
    eng = hub.engines["BTCUSDT"]
    eng.ready = True
    eng.book.load_snapshot({"lastUpdateId": 1, "bids": [["99.9", "1"]], "asks": [["100.1", "1"]]})
    eng.book_dirty = True
    eng.on_agg_trade({"a": 6, "T": NOW, "E": NOW, "p": "100000", "q": "3", "m": False}, 1)  # large trade
    idle = SymbolEngine(ETH, None)
    idle.ready = True
    hub.engines["ETHUSDT"] = idle  # ready but nothing to send
    hub.engines["XRPUSDT"] = SymbolEngine({"symbol": "XRPUSDT", "tick_size": 0.1, "price_precision": 1}, None)  # not ready: skipped
    before = metrics.broadcasts
    proxy = patch_sleep(monkeypatch, stop_after=2)
    with pytest.raises(asyncio.CancelledError):
        await hub._flush_loop()
    assert proxy.calls == [hub_mod.settings.batch_interval_ms / 1000] * 2 and metrics.broadcasts == before + 1
    batch = drain(c)
    assert len(batch) == 1 and batch[0]["type"] == "batch" and len(batch[0]["trades"]) == 1 and len(batch[0]["large"]) == 1 and batch[0]["book"]["spread"] == 0.2
    assert eng.out_trades == [] and eng.book_dirty is False
    del hub.engines["ETHUSDT"], hub.engines["XRPUSDT"]


# ---- S/R history loop ----
async def test_sr_history_loop_refreshes_history_every_fifth_pass_and_profile_every_pass(hub, monkeypatch):
    calls = []

    class E:
        async def refresh_history(self):
            calls.append("history")

        def refresh_profile(self, now):
            calls.append("profile")

    proxy = patch_sleep(monkeypatch, stop_after=6)
    with pytest.raises(asyncio.CancelledError):
        await hub._sr_history_loop(E())
    assert proxy.calls == [60] * 6 and calls == ["history", "profile"] + ["profile"] * 4 + ["history", "profile"]


# ---- zones loop ----
async def test_zones_loop_broadcasts_messages_skips_empty_and_survives_a_failing_symbol(hub, monkeypatch):
    c = client(hub)
    c.symbol = "BTCUSDT"
    seen = {}

    def tick(msg):
        def f(now, events, up):
            seen[msg] = up
            if msg == "boom":
                raise RuntimeError("analytics bug")
            return {"type": "zones", "symbol": msg} if msg == "BTCUSDT" else None
        return SimpleNamespace(sr_tick=f)
    hub.engines.update({"BTCUSDT": tick("BTCUSDT"), "ETHUSDT": tick("ETHUSDT"), "BOOMUSDT": tick("boom")})
    saved = metrics.upstream_connected.get("market")
    metrics.upstream_connected["market"] = True
    proxy = patch_sleep(monkeypatch, stop_after=2)
    try:
        with pytest.raises(asyncio.CancelledError):
            await hub._zones_loop()
    finally:
        metrics.upstream_connected["market"] = saved
        del hub.engines["BTCUSDT"], hub.engines["ETHUSDT"], hub.engines["BOOMUSDT"]
    assert proxy.calls == [2, 2] and seen == {"BTCUSDT": True, "ETHUSDT": True, "boom": True}
    assert drain(c) == [{"type": "zones", "symbol": "BTCUSDT"}]


# ---- status loop ----
async def test_status_loop_pushes_per_client_status_with_engine_details_only_when_subscribed(hub, monkeypatch):
    sub, idle = attached(hub, "BTCUSDT"), client(hub)
    proxy = patch_sleep(monkeypatch, stop_after=2)
    with pytest.raises(asyncio.CancelledError):
        await hub._status_loop()
    assert proxy.calls == [1, 1]
    s, i = drain(sub)[0], drain(idle)[0]
    assert s["type"] == i["type"] == "status" and s["clients"] == 2 and s["active_symbols"] == ["BTCUSDT"]
    assert {"stats", "mark", "price", "book_state", "book_error", "book_error_kind", "last_agg_id"} <= set(s)
    assert not ({"stats", "price", "book_state"} & set(i)) and i["last_event_ms"] == 0 and 0 <= s["queue_util"] <= 1
    json.dumps(s)  # serialisable as pushed


async def test_start_without_persistence_skips_the_writer(hub):
    await hub.start()
    assert hub.market.started and len(hub._tasks) == 3
    await hub.stop()


def test_intervals_include_the_derived_2m():
    assert "2m" in hub_mod.INTERVALS
