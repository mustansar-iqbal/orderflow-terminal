"""Binance REST + WebSocket client coverage: kline validation, status classification, 429 retry, paging, symbols, reconnect loop (all faked, no network)."""
import asyncio
import json
from types import SimpleNamespace

import httpx
import pytest

from app.binance import rest as rest_mod
from app.binance import stream as stream_mod
from app.binance.rest import BinanceRest, UpstreamError, classify_status, parse_klines
from app.binance.stream import UpstreamStream
from app.core.metrics import RestHealth, metrics

MIN = 60_000


def _rest(handler) -> BinanceRest:
    r = BinanceRest()
    r.http = httpx.AsyncClient(base_url="https://mock.invalid", transport=httpx.MockTransport(handler))
    return r


@pytest.fixture(autouse=True)
def fresh_rest_health():
    metrics.rest = RestHealth()
    yield
    metrics.rest = RestHealth()


def _row(t, o=10, h=12, lo=9, c=11, v=5, tb=2):
    return [t, str(o), str(h), str(lo), str(c), str(v), t + MIN - 1, "50", 7, str(tb), "20", "0"]


# ---- parse_klines ----
def test_parse_klines_drops_malformed_and_invalid_rows_and_sorts_dedupes():
    raw = [_row(2 * MIN), _row(MIN), _row(MIN, c=11.5),  # later duplicate wins
           [1, 2],                                       # too short -> IndexError
           ["x"] + _row(0)[1:],                          # non-numeric open time
           _row(3 * MIN + 1),                            # not aligned to the step
           _row(4 * MIN, h=8),                           # high below open/close
           _row(5 * MIN, tb=99),                         # taker-buy volume above volume
           _row(6 * MIN, v="inf", tb=1)]                 # non-finite volume
    out = parse_klines(raw, MIN)
    assert [r[0] for r in out] == [MIN, 2 * MIN] and out[0][4] == 11.5 and len(out[0]) == 7


def test_parse_klines_full_adds_quote_volume_trades_and_taker_quote():
    assert parse_klines([_row(MIN)], MIN, full=True)[0][7:] == [50.0, 7, 20.0]


# ---- classify_status / UpstreamError ----
@pytest.mark.parametrize("status,kind", [(451, "upstream_restricted"), (418, "upstream_rate_limited"), (429, "upstream_rate_limited"),
                                         (500, "upstream_http_error")])
def test_classify_status_kinds(status, kind):
    err = classify_status(httpx.Response(status, json={"code": -1}))
    assert err.kind == kind and err.status == status and err.restricted == (status == 451)


@pytest.mark.parametrize("body", [b"<html>not json</html>", b"[1, 2]", b'{"code": "text"}'])
def test_classify_status_ignores_unparseable_or_non_numeric_code(body):
    err = classify_status(httpx.Response(502, content=body))
    assert err.message == "Binance REST HTTP 502" and err.detail()["classification"] == "upstream_http_error"


# ---- _get ----
async def test_get_retries_429_with_capped_retry_after_then_succeeds(monkeypatch):
    sleeps, calls = [], []

    async def fake_sleep(s):
        sleeps.append(s)
    monkeypatch.setattr(rest_mod.asyncio, "sleep", fake_sleep)

    def handler(req):
        calls.append(1)
        if len(calls) == 1:
            return httpx.Response(429, headers={"Retry-After": "120"})
        if len(calls) == 2:
            return httpx.Response(429)  # no header -> default 5 s
        return httpx.Response(200, json={"ok": True})

    r = _rest(handler)
    assert await r.premium("BTCUSDT") == {"ok": True}
    assert sleeps == [30, 5] and len(calls) == 3 and metrics.rest.status() == "ok"
    await r.close()


async def test_get_gives_up_after_four_requests_when_always_rate_limited(monkeypatch):
    calls = []

    async def fake_sleep(_):
        return None
    monkeypatch.setattr(rest_mod.asyncio, "sleep", fake_sleep)

    def handler(req):
        calls.append(1)
        return httpx.Response(429)

    r = _rest(handler)
    with pytest.raises(UpstreamError) as ei:
        await r.depth("BTCUSDT")
    assert ei.value.kind == "upstream_rate_limited" and len(calls) == 4 and metrics.rest.status() == "unavailable"
    await r.close()


@pytest.mark.parametrize("method,args,path", [("agg_trades", ("BTCUSDT",), "/fapi/v1/aggTrades"), ("depth", ("BTCUSDT", 50), "/fapi/v1/depth"),
                                              ("premium", ("BTCUSDT",), "/fapi/v1/premiumIndex"),
                                              ("last_price", ("BTCUSDT",), "/fapi/v2/ticker/price"),
                                              ("book_ticker", ("BTCUSDT",), "/fapi/v1/ticker/bookTicker")])
async def test_simple_endpoints_hit_expected_path_with_symbol(method, args, path):
    seen = []

    def handler(req):
        seen.append(req)
        return httpx.Response(200, json={"echo": True})

    r = _rest(handler)
    assert await getattr(r, method)(*args) == {"echo": True}
    assert seen[0].url.path == path and seen[0].url.params["symbol"] == "BTCUSDT"
    await r.close()


def test_upstream_error_restricted_flag():
    assert UpstreamError("upstream_restricted", 451, "x").restricted and not UpstreamError("upstream_timeout", None, "x").restricted


# ---- symbols ----
def _sym(name, **over):
    s = {"symbol": name, "baseAsset": name[:-4], "quoteAsset": "USDT", "contractType": "PERPETUAL", "status": "TRADING",
         "pricePrecision": 2, "quantityPrecision": 3,
         "filters": [{"filterType": "PRICE_FILTER", "tickSize": "0.10"}, {"filterType": "LOT_SIZE", "stepSize": "0.001", "minQty": "0.002"},
                     {"filterType": "MIN_NOTIONAL", "notional": "5"}]}
    s.update(over)
    return s


async def test_symbols_keeps_only_trading_usdt_perpetuals_and_parses_filters():
    bare = _sym("ETHUSDT", filters=[{"filterType": "PRICE_FILTER", "tickSize": "0.01"}, {"filterType": "LOT_SIZE", "stepSize": "1", "minQty": "1"}])
    info = {"symbols": [_sym("BTCUSDT"), bare, _sym("OLDUSDT", contractType="CURRENT_QUARTER"), _sym("BTCBUSD", quoteAsset="BUSD"),
                        _sym("HALTUSDT", status="BREAK")]}
    r = _rest(lambda req: httpx.Response(200, json=info))
    out = await r.symbols()
    assert [s["symbol"] for s in out] == ["BTCUSDT", "ETHUSDT"]
    assert out[0] == {"symbol": "BTCUSDT", "base": "BTC", "tick_size": 0.1, "step_size": 0.001, "min_qty": 0.002, "min_notional": 5.0,
                      "price_precision": 2, "qty_precision": 3}
    assert out[1]["min_notional"] == 0.0  # filter absent
    await r.close()


# ---- klines paging ----
def _kline_server(oldest_open, last_open, calls):
    """Serves minute candles in [oldest_open, last_open], honouring endTime and limit like Binance."""
    def handler(req):
        p = req.url.params
        calls.append(dict(p))
        end = int(p["endTime"]) if "endTime" in p else last_open
        end = min(end, last_open)
        n = int(p["limit"])
        start = max(oldest_open, end - end % MIN - (n - 1) * MIN)
        return httpx.Response(200, json=[_row(t) for t in range(start, end - end % MIN + 1, MIN)])
    return handler


async def test_klines_pages_backwards_past_the_1500_cap():
    calls = []
    last = 10_000 * MIN
    r = _rest(_kline_server(0, last, calls))
    out = await r.klines("BTCUSDT", "1m", 2000)
    assert len(out) == 2000 and out[-1][0] == last and [c[0] for c in out] == sorted(c[0] for c in out)
    assert [c["limit"] for c in calls] == ["1500", "500"] and "endTime" not in calls[0] and int(calls[1]["endTime"]) == out[500][0] - 1
    await r.close()


async def test_klines_stops_when_exchange_has_no_older_history():
    calls = []
    r = _rest(_kline_server(95 * MIN, 100 * MIN, calls))  # only 6 candles exist
    out = await r.klines("BTCUSDT", "1m", 50, end_ms=100 * MIN)
    assert len(out) == 6 and len(calls) == 1 and calls[0]["endTime"] == str(100 * MIN)
    await r.close()


async def test_klines_stops_on_empty_page():
    r = _rest(lambda req: httpx.Response(200, json=[]))
    assert await r.klines("BTCUSDT", "1m", 10) == []
    await r.close()


async def test_identical_concurrent_klines_requests_share_one_fetch():
    calls = []
    r = _rest(_kline_server(0, 100 * MIN, calls))
    a, b = await asyncio.gather(r.klines("BTCUSDT", "1m", 5), r.klines("BTCUSDT", "1m", 5))
    assert a == b and len(calls) == 1 and r._inflight == {}
    await r.close()


# ---- stream: lifecycle & subscribe ----
class FakeWS:
    def __init__(self, msgs=(), send_error=None):
        self.msgs, self.sent, self.closed, self.send_error = list(msgs), [], False, send_error

    async def send(self, data):
        if self.send_error:
            raise self.send_error
        self.sent.append(json.loads(data))

    async def close(self):
        self.closed = True

    def __aiter__(self):
        async def gen():
            for m in self.msgs:
                yield m
        return gen()


async def _noop(*_):
    return None


async def test_stop_without_task_or_socket_is_a_noop_and_closes_socket_when_present():
    s = UpstreamStream("market", "ws://x", _noop)
    await s.stop()  # nothing started, nothing open
    s._ws = FakeWS()
    await s.stop()
    assert s._ws.closed and s._stopping


async def test_subscribe_and_unsubscribe_send_only_deltas_with_incrementing_ids():
    s = UpstreamStream("market", "ws://x", _noop)
    await s.subscribe(["a@trade"])  # no socket yet: remembered, nothing sent
    assert s.desired == {"a@trade"}
    s._ws = ws = FakeWS()
    await s.subscribe(["a@trade", "b@trade"])  # only b is new
    await s.subscribe(["a@trade"])  # nothing new -> no send
    await s.unsubscribe(["b@trade", "zzz"])  # zzz was never subscribed
    await s.unsubscribe(["zzz"])
    assert ws.sent == [{"method": "SUBSCRIBE", "params": ["b@trade"], "id": 1}, {"method": "UNSUBSCRIBE", "params": ["b@trade"], "id": 2}]
    assert s.desired == {"a@trade"}


async def test_send_failures_are_swallowed_because_reconnect_resubscribes():
    s = UpstreamStream("market", "ws://x", _noop)
    s._ws = FakeWS(send_error=ConnectionError("closed"))
    await s.subscribe(["a@trade"])
    await s.unsubscribe(["a@trade"])
    assert s.desired == set()


async def test_force_reconnect_closes_open_socket_only():
    s = UpstreamStream("market", "ws://x", _noop)
    await s.force_reconnect()
    s._ws = FakeWS()
    await s.force_reconnect()
    assert s._ws.closed


# ---- stream: reconnect loop ----
class FakeConnect:
    """Stands in for websockets.connect: each call pops the next scenario (a FakeWS, or an exception raised on connect)."""

    def __init__(self, scenarios):
        self.scenarios, self.urls = list(scenarios), []

    def __call__(self, url, **kw):
        self.urls.append(url)
        return self._cm(self.scenarios.pop(0))

    def _cm(self, sc):
        class CM:
            async def __aenter__(_self):
                if isinstance(sc, BaseException):
                    raise sc
                return sc

            async def __aexit__(_self, *a):
                return False
        return CM()


@pytest.fixture
def loop_env(monkeypatch):
    """Patches websockets.connect, the stream module's sleep (stops the loop after `stop_after` sleeps) and clock."""
    env = SimpleNamespace(sleeps=[], clock=[1000.0], stop_after=1)
    real_sleep = asyncio.sleep

    async def fake_sleep(d):
        env.sleeps.append(d)
        await real_sleep(0)
        if len(env.sleeps) >= env.stop_after:
            raise asyncio.CancelledError

    def install(scenarios):
        fc = FakeConnect(scenarios)
        monkeypatch.setattr(stream_mod.websockets, "connect", fc)
        return fc

    monkeypatch.setattr(stream_mod.asyncio, "sleep", fake_sleep)
    monkeypatch.setattr(stream_mod, "time", SimpleNamespace(time=lambda: env.clock[0]))
    monkeypatch.setattr(stream_mod, "backoff_delay", lambda attempt, *a, **k: float(attempt))
    env.install = install
    saved = metrics.last_error, dict(metrics.reconnects), dict(metrics.upstream_connected)
    yield env
    metrics.last_error = saved[0]
    metrics.reconnects.update(saved[1])
    metrics.upstream_connected.update(saved[2])


async def test_run_dispatches_stream_messages_and_logs_error_frames(loop_env):
    got, connected = [], []

    async def handler(stream, data, recv):
        got.append((stream, data))

    async def on_connect():
        connected.append(1)

    ws = FakeWS([json.dumps({"stream": "btcusdt@aggTrade", "data": {"a": 1}}),
                 json.dumps({"result": None, "id": 1}),                      # subscribe ack: ignored
                 json.dumps({"error": {"code": 2, "msg": "bad"}}),
                 json.dumps({"code": 3, "msg": "oops"})])
    fc = loop_env.install([ws])
    s = UpstreamStream("market", "ws://fake", handler, on_connect=on_connect)
    s.desired = {"btcusdt@aggTrade", "ethusdt@aggTrade"}
    before = metrics.reconnects["market"]
    with pytest.raises(asyncio.CancelledError):
        await s._run()
    assert got == [("btcusdt@aggTrade", {"a": 1})] and connected == [1] and fc.urls == ["ws://fake"]
    assert ws.sent[0]["method"] == "SUBSCRIBE" and ws.sent[0]["params"] == ["btcusdt@aggTrade", "ethusdt@aggTrade"]
    assert metrics.last_error == str({"code": 3, "msg": "oops"})  # last error frame wins
    assert metrics.upstream_connected["market"] is False and s._ws is None and metrics.reconnects["market"] == before + 1
    assert loop_env.sleeps == [0.0]


async def test_run_with_no_desired_streams_sends_nothing(loop_env):
    ws = FakeWS([])
    loop_env.install([ws])
    s = UpstreamStream("public", "ws://fake", _noop)
    with pytest.raises(asyncio.CancelledError):
        await s._run()
    assert ws.sent == []


async def test_run_records_connect_error_and_backs_off_with_growing_attempts(loop_env):
    loop_env.stop_after = 2
    loop_env.install([OSError("refused"), TimeoutError("slow")])
    s = UpstreamStream("market", "ws://fake", _noop)
    with pytest.raises(asyncio.CancelledError):
        await s._run()
    assert metrics.last_error == "market: TimeoutError: slow" and loop_env.sleeps == [0.0, 1.0]


async def test_run_resets_backoff_after_a_long_lived_connection(loop_env):
    loop_env.stop_after = 3
    clock = loop_env.clock

    class LongLived(FakeWS):
        def __aiter__(self):
            return self

        async def __anext__(self):
            clock[0] += 120  # connection survived > 60 s before the server closed it
            raise StopAsyncIteration

    loop_env.install([OSError("x"), LongLived(), OSError("y")])
    s = UpstreamStream("market", "ws://fake", _noop)
    with pytest.raises(asyncio.CancelledError):
        await s._run()
    assert loop_env.sleeps == [0.0, 0.0, 1.0]  # attempt 0, then reset to 0 by the long-lived link, then 1 after the next failure


async def test_run_propagates_cancellation_without_scheduling_a_reconnect(loop_env):
    loop_env.install([asyncio.CancelledError()])
    s = UpstreamStream("market", "ws://fake", _noop)
    with pytest.raises(asyncio.CancelledError):
        await s._run()
    assert loop_env.sleeps == [] and metrics.upstream_connected["market"] is False
