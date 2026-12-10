"""Hub / Client coverage with fake upstream streams, fake REST and fake client sockets (no network)."""
import asyncio
import json
import time

import pytest

from app import persist
from app.core import hub as hub_mod
from app.core.hub import INTERVALS, Client, Hub
from app.core.metrics import metrics

NOW = 1_800_000_000_000
M = 60_000
META = {"symbol": "BTCUSDT", "base": "BTC", "tick_size": 0.1, "price_precision": 1}
ETH = {"symbol": "ETHUSDT", "base": "ETH", "tick_size": 0.01, "price_precision": 2}
SNAP = {"lastUpdateId": 100, "bids": [["99.9", "5"]], "asks": [["100.1", "5"]]}


class FakeStream:
    def __init__(self, name):
        self.name, self.desired, self.log, self.started, self.stopped = name, set(), [], False, False

    def start(self):
        self.started = True

    async def stop(self):
        self.stopped = True

    async def subscribe(self, streams):
        self.log.append(("sub", list(streams)))
        self.desired.update(streams)

    async def unsubscribe(self, streams):
        self.log.append(("unsub", list(streams)))
        self.desired.difference_update(streams)


def one_min_rows(n, start=NOW - NOW % (2 * M) - 40 * M):
    return [[start + i * M, 10.0, 12.0, 9.0, 11.0, 5.0, 2.0, 50.0, 7, 20.0] for i in range(n)]


class FakeRest:
    def __init__(self):
        self.closed, self.fail_klines, self.kline_calls = False, False, []

    async def symbols(self):
        return [META, ETH]

    async def klines(self, symbol, interval, count=1000, end_ms=None, full=False):
        self.kline_calls.append((symbol, interval, count, end_ms, full))
        if self.fail_klines:
            raise RuntimeError("klines down")
        return one_min_rows(min(count, 40))

    async def agg_trades(self, symbol, **kw):
        return [{"a": 5, "T": NOW, "E": NOW, "p": "100.0", "q": "1", "m": False}]

    async def depth(self, symbol, limit=1000):
        return SNAP

    async def close(self):
        self.closed = True


class FakeWs:
    def __init__(self):
        self.closed_with = None

    async def close(self, code=1000):
        self.closed_with = code


def drain(c):
    out = []
    while not c.q.empty():
        out.append(json.loads(c.q.get_nowait()))
    return out


@pytest.fixture
async def hub(monkeypatch):
    h = Hub()
    h.rest, h.market, h.public = FakeRest(), FakeStream("market"), FakeStream("public")
    h.meta = {"BTCUSDT": META, "ETHUSDT": ETH}
    monkeypatch.setattr(persist, "writer", None)
    saved = metrics.dropped, metrics.events_processed, metrics.last_event_ms, metrics.last_event_exchange_ms, metrics.broadcasts
    yield h
    metrics.dropped, metrics.events_processed, metrics.last_event_ms, metrics.last_event_exchange_ms, metrics.broadcasts = saved
    tasks = [t for e in h.engines.values() for t in (e._book_task, e._sr_task) if t]
    for t in tasks:
        t.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)


async def settle():
    await asyncio.sleep(0.05)


# ---- Client ----
def test_client_push_drops_when_queue_is_full_then_emits_resync_marker_first(monkeypatch):
    monkeypatch.setattr(hub_mod.settings, "client_queue_size", 2)
    before = metrics.dropped
    c = Client(FakeWs())
    c.push({"a": 1})
    c.push({"a": 2})
    c.push({"a": 3})  # full: dropped, client flagged
    assert c.need_resync and metrics.dropped == before + 1
    c.q.get_nowait()
    c.q.get_nowait()
    c.push({"a": 4})
    assert not c.need_resync and drain(c) == [{"type": "resync"}, {"a": 4}]
    metrics.dropped = before


# ---- lifecycle ----
async def test_start_loads_symbols_starts_streams_and_stop_tears_everything_down(hub, monkeypatch):
    calls = []

    class W:
        async def start(self):
            calls.append("start")

        async def stop(self):
            calls.append("stop")

    monkeypatch.setattr(persist, "writer", W())
    await hub.start()
    assert calls == ["start"] and set(hub.meta) == {"BTCUSDT", "ETHUSDT"}
    assert hub.market.started and hub.public.started and hub.market.desired == {"!forceOrder@arr", "!miniTicker@arr"}
    assert len(hub._tasks) == 3
    book_task = asyncio.create_task(asyncio.sleep(60))
    eng = await hub._ensure_engine("BTCUSDT")
    eng._book_task = book_task
    await hub.stop()
    assert calls == ["start", "stop"] and hub.market.stopped and hub.public.stopped and hub.rest.closed
    await settle()
    assert all(t.done() for t in hub._tasks) and book_task.cancelled() and eng._sr_task.cancelled()


async def test_stop_without_persistence_or_engine_tasks(hub):
    hub._tasks = []
    eng = await hub._ensure_engine("ETHUSDT")
    eng._sr_task.cancel()
    eng._sr_task = None  # an engine whose background tasks never started
    await hub.stop()
    assert hub.rest.closed


# ---- upstream connect callbacks ----
async def test_first_market_connect_is_silent_and_reconnect_recovers_and_resyncs_clients(hub):
    c = Client(FakeWs())
    hub.clients.add(c)
    await hub.subscribe(c, "BTCUSDT", "1m", 1)
    drain(c)
    await hub._on_market_connect()  # first connect: nothing to recover
    assert drain(c) == []
    await hub._on_market_connect()  # reconnect
    msgs = drain(c)
    assert msgs[0]["type"] == "gap" and msgs[0]["symbol"] == "BTCUSDT" and msgs[0]["missed_large"] == 0
    assert msgs[-1] == {"type": "resync"}


async def test_public_reconnect_resets_every_book_and_marks_dirty(hub):
    eng = await hub._ensure_engine("BTCUSDT")
    eng.book.load_snapshot(SNAP)
    eng.book_dirty = False
    await hub._on_public_connect()
    assert hub._public_connects == 1 and eng.book.state.value == "waiting_snapshot" and eng.book_dirty


# ---- market stream handler ----
def liq_msg(ts=NOW):
    return {"e": "forceOrder", "E": ts, "o": {"s": "BTCUSDT", "S": "SELL", "p": "1", "ap": "60000", "q": "1", "z": "1", "X": "FILLED", "T": ts}}


async def test_market_force_order_is_broadcast_once_and_duplicates_or_garbage_are_ignored(hub):
    c = Client(FakeWs())
    hub.clients.add(c)
    before = metrics.events_processed
    await hub._on_market("!forceOrder@arr", liq_msg(), 1)
    await hub._on_market("!forceOrder@arr", liq_msg(), 2)       # duplicate
    await hub._on_market("!forceOrder@arr", {"junk": True}, 3)  # rejected
    msgs = drain(c)
    assert len(msgs) == 1 and msgs[0]["type"] == "liq" and msgs[0]["side"] == "LONG" and metrics.events_processed == before + 1


async def test_market_mini_ticker_updates_ticker_table(hub):
    await hub._on_market("!miniTicker@arr", [{"s": "BTCUSDT", "c": "1", "o": "2", "h": "3", "l": "0.5", "q": "9"}], 1)
    assert hub.tickers["BTCUSDT"] == {"c": 1.0, "o": 2.0, "h": 3.0, "l": 0.5, "q": 9.0}


async def test_market_event_for_unsubscribed_symbol_is_ignored(hub):
    await hub._on_market("x@aggTrade", {"s": "BTCUSDT", "e": "aggTrade"}, 5)
    assert hub.last_event_by_symbol == {}


async def test_market_agg_trade_mark_and_unknown_events_route_to_engine(hub):
    eng = await hub._ensure_engine("BTCUSDT")
    recv = int(time.time() * 1000)
    await hub._on_market("btcusdt@aggTrade", {"s": "BTCUSDT", "e": "aggTrade", "E": NOW, "a": 6, "T": recv, "p": "100", "q": "1", "m": False}, recv)
    assert eng.store.last_agg_id == 6 and metrics.last_event_ms == recv and hub.last_event_by_symbol["BTCUSDT"] == recv
    await hub._on_market("btcusdt@markPrice", {"s": "BTCUSDT", "e": "markPriceUpdate", "E": NOW, "p": "100", "i": "99", "r": "0", "T": 1}, recv)
    assert eng.mark["mark"] == 100.0
    await hub._on_market("btcusdt@x", {"s": "BTCUSDT", "e": "somethingElse", "E": NOW}, recv)  # ignored, but still counts as a live event
    assert metrics.last_event_exchange_ms == NOW


def kline_msg(interval="1m", t=None, closed=False):
    t = NOW - NOW % (2 * M) if t is None else t
    return {"s": "BTCUSDT", "e": "kline", "E": NOW, "k": {"t": t, "i": interval, "o": "10", "h": "12", "l": "9", "c": "11", "v": "5", "V": "2",
                                                          "q": "50", "n": 7, "Q": "20", "x": closed}}


async def test_market_kline_goes_only_to_clients_on_that_interval_and_feeds_derived_agg(hub):
    c1, c2 = Client(FakeWs()), Client(FakeWs())
    for c in (c1, c2):
        hub.clients.add(c)
        await hub.subscribe(c, "BTCUSDT", "1m", 1)
    await hub.subscribe(c2, "BTCUSDT", "2m", 1)  # c2 now watches the derived 2m candle
    drain(c1), drain(c2)
    await hub._on_market("btcusdt@kline_1m", kline_msg("1m"), 1)
    m1, m2 = drain(c1), drain(c2)
    assert [m["interval"] for m in m1] == ["1m"] and m1[0]["k"][:7] == [NOW - NOW % (2 * M), 10.0, 12.0, 9.0, 11.0, 5.0, 2.0]
    assert [m["interval"] for m in m2] == ["2m"] and m2[0]["partial"] is False and m2[0]["k"][-1] is False
    await hub._on_market("btcusdt@kline_5m", kline_msg("5m"), 2)  # non-1m: no derived update
    assert drain(c1) == [] and drain(c2) == []


async def test_market_kline_without_derived_agg_only_broadcasts_native_interval(hub):
    c = Client(FakeWs())
    hub.clients.add(c)
    await hub.subscribe(c, "BTCUSDT", "1m", 1)
    drain(c)
    assert ("BTCUSDT", "2m") not in hub.aggs
    await hub._on_market("btcusdt@kline_1m", kline_msg(), 1)
    assert [m["interval"] for m in drain(c)] == ["1m"]


# ---- public stream handler ----
async def test_public_handler_routes_book_ticker_and_depth_and_ignores_the_rest(hub):
    await hub._on_public("x", {"s": "NOPE", "e": "depthUpdate"}, 1)  # unknown symbol
    eng = await hub._ensure_engine("BTCUSDT")
    await hub._on_public("btcusdt@bookTicker", {"s": "BTCUSDT", "e": "bookTicker", "b": "99.9", "B": "1", "a": "100.1", "A": "2", "E": NOW}, 10)
    assert eng.bbo["bid"] == 99.9 and metrics.last_event_ms == 10 and hub.last_event_by_symbol["BTCUSDT"] == 10
    await hub._on_public("btcusdt@x", {"s": "BTCUSDT", "e": "other"}, 20)
    assert metrics.last_event_ms == 10
    before = metrics.events_processed
    await hub._on_public("btcusdt@depth", {"s": "BTCUSDT", "e": "depthUpdate", "E": NOW, "U": 98, "u": 105, "pu": 97, "b": [], "a": []}, 30)
    assert metrics.events_processed == before + 1 and metrics.last_event_ms == 30 and eng.stages["depth"]["recv_ms"] == 30
    await settle()
    assert eng.book.state.value == "synced"
