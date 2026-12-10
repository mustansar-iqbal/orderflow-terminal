"""app.main coverage: HTTP routes, price-check verdicts, lifespan and the /ws endpoint with fake upstreams (no network)."""
import time

import pytest
from fastapi.testclient import TestClient

import app.main as m
from app import persist
from app.binance.rest import UpstreamError
from app.core.engine import SymbolEngine
from app.core.hub import Hub
from app.core.metrics import metrics
from tests.test_cov_hub import META, FakeRest, FakeStream, FakeWs

PRICE = 100.0


class PriceRest(FakeRest):
    """FakeRest plus the four REST answers /api/price-check compares against."""

    def __init__(self):
        super().__init__()
        self.price, self.fail, self.kl = PRICE, None, [[1_700_000_000_000, "1", "2", "0.5", "1.5", "9"]]

    async def last_price(self, symbol):
        if self.fail:
            raise self.fail
        return {"price": str(self.price), "time": 11}

    async def book_ticker(self, symbol):
        return {"bidPrice": "99.9", "askPrice": "100.1", "time": 12}

    async def premium(self, symbol):
        return {"markPrice": "100.0", "indexPrice": "100.0", "time": 13}

    async def klines(self, symbol, interval, count=1000, end_ms=None, full=False):
        if interval == "1m" and count == 1:
            return self.kl
        return await super().klines(symbol, interval, count, end_ms, full)


@pytest.fixture
def fake_hub(monkeypatch):
    h = Hub()
    h.rest, h.market, h.public = PriceRest(), FakeStream("market"), FakeStream("public")
    h.meta = {"BTCUSDT": META}
    monkeypatch.setattr(m, "hub", h)
    monkeypatch.setattr(persist, "writer", None)
    saved = metrics.dropped, metrics.events_processed, metrics.last_event_ms, metrics.last_event_exchange_ms, metrics.broadcasts
    yield h
    metrics.dropped, metrics.events_processed, metrics.last_event_ms, metrics.last_event_exchange_ms, metrics.broadcasts = saved


@pytest.fixture
def client(fake_hub):
    return TestClient(m.app)  # no `with`: lifespan (Binance start-up) is not run


@pytest.fixture
def engine(fake_hub):
    e = SymbolEngine(META, fake_hub.rest)
    fake_hub.engines["BTCUSDT"] = e
    return e


def feed_trade(e, price=PRICE):
    e.ready = True  # not-ready engines only buffer trades and never publish a price
    e.on_agg_trade({"a": 1, "T": int(time.time() * 1000), "E": int(time.time() * 1000), "p": str(price), "q": "1", "m": False})


# ---- simple routes ----

def test_health_reports_feed_age_and_active_symbols(client, engine, monkeypatch):
    monkeypatch.setattr(metrics, "last_event_ms", 0)
    metrics.upstream_connected.update(market=True, public=True)
    d = client.get("/api/health").json()
    assert d["last_event_age_s"] is None and d["feed_ok"] is True and d["active_symbols"] == ["BTCUSDT"]
    monkeypatch.setattr(metrics, "last_event_ms", time.time() * 1000)
    assert client.get("/api/health").json()["last_event_age_s"] >= 0


def test_symbols_tickers_and_liquidations_routes_serve_hub_state(client, fake_hub):
    fake_hub.meta["ETHUSDT"] = {"symbol": "ETHUSDT"}
    fake_hub.tickers["BTCUSDT"] = {"c": 1}
    assert [s["symbol"] for s in client.get("/api/symbols").json()] == ["BTCUSDT", "ETHUSDT"]
    assert client.get("/api/tickers").json() == {"BTCUSDT": {"c": 1}}
    d = client.get("/api/liquidations").json()
    assert d["events"] == [] and "diag" in d


def test_diagnostics_lists_engines_and_upstream_stream_ages(client, engine, fake_hub):
    fake_hub.market.last_msg, fake_hub.public.last_msg = time.time() - 3, 0
    fake_hub.market.desired.update({"b", "a"})
    d = client.get("/api/diagnostics").json()
    assert d["engines"]["BTCUSDT"]["ready"] is False and d["clients"] == 0 and d["max_rss_mb"] > 0
    assert d["upstream_msg_age_s"]["market"] >= 3 and d["upstream_msg_age_s"]["public"] is None
    assert d["upstream_streams"]["market"] == ["a", "b"]


# ---- footprint / klines ----

@pytest.mark.parametrize("symbol", ["BTCUSDT", "lower", "ETHUSDT"])
def test_footprint_404_when_symbol_invalid_or_not_subscribed(client, symbol):
    assert client.get("/api/footprint", params={"symbol": symbol}).status_code == 404


def test_footprint_returns_engine_snapshot_with_clamped_parameters(client, engine):
    r = client.get("/api/footprint", params={"symbol": "BTCUSDT", "group": 0, "limit": 99999})
    assert r.status_code == 200 and r.json() == engine.snapshot("1m", 1, 500)


@pytest.mark.parametrize("params", [{"symbol": "bad!"}, {"symbol": "ETHUSDT"}, {"symbol": "BTCUSDT", "interval": "7m"}])
def test_klines_400_for_invalid_symbol_unknown_symbol_or_interval(client, params):
    assert client.get("/api/klines", params=params).status_code == 400


def test_klines_returns_history_rows(client):
    rows = client.get("/api/klines", params={"symbol": "BTCUSDT", "interval": "1m", "limit": 5}).json()
    assert len(rows) == 5


def test_klines_502_when_history_fails(client, monkeypatch):
    async def boom(*a, **k):
        raise UpstreamError("upstream_timeout", None, "timeout")
    monkeypatch.setattr(m.hub, "history", boom)
    r = client.get("/api/klines", params={"symbol": "BTCUSDT"})
    assert r.status_code == 502 and r.json()["detail"]["classification"] == "upstream_timeout"


# ---- price check ----

def test_price_check_404_when_symbol_invalid_or_not_subscribed(client, engine):
    assert client.get("/api/price-check", params={"symbol": "nope"}).status_code == 404
    assert client.get("/api/price-check", params={"symbol": "ETHUSDT"}).status_code == 404


def test_price_check_is_stale_without_a_live_trade_and_has_no_stream_diffs(client, engine, fake_hub):
    fake_hub.rest.kl = []
    d = client.get("/api/price-check", params={"symbol": "BTCUSDT"}).json()
    assert d["verdict"] == "STALE" and d["last"]["diff"] is None and d["last"]["stream_age_ms"] is None
    assert d["mark"]["mark_diff"] is None and d["bbo"]["bid_diff"] is None and d["mid"] is None
    assert d["kline"] == {"rest_open_ms": None, "rest_close": None}


def test_price_check_matches_when_fresh_stream_price_agrees_with_rest(client, engine):
    feed_trade(engine)
    engine.on_book_ticker({"b": "99.9", "B": "1", "a": "100.1", "A": "1", "E": 1}, 1)
    engine.on_mark({"p": "100.0", "i": "100.0", "r": "0.0001", "T": 2, "E": 3}, 1)
    d = client.get("/api/price-check", params={"symbol": "BTCUSDT"}).json()
    assert d["verdict"] == "MATCH" and d["last"]["diff_ticks"] == 0
    assert d["mid"] == pytest.approx(100.0) and d["bbo"]["bid_diff"] == pytest.approx(0) and d["mark"]["index_diff"] == 0
    assert d["kline"]["rest_open_ms"] == 1_700_000_000_000


def test_price_check_mismatch_when_fresh_stream_price_is_far_from_rest(client, engine, fake_hub):
    feed_trade(engine)
    fake_hub.rest.price = PRICE * 1.01
    assert client.get("/api/price-check", params={"symbol": "BTCUSDT"}).json()["verdict"] == "MISMATCH"


def test_price_check_mismatch_when_feed_is_fresh_but_has_no_price(client, engine):
    engine.last_trade_recv_ms = int(time.time() * 1000)
    assert client.get("/api/price-check", params={"symbol": "BTCUSDT"}).json()["verdict"] == "MISMATCH"


def test_price_check_502_keeps_upstream_classification_or_hides_internal_errors(client, engine, fake_hub):
    fake_hub.rest.fail = UpstreamError("upstream_restricted", 451, "restricted")
    r = client.get("/api/price-check", params={"symbol": "BTCUSDT"})
    assert r.status_code == 502 and r.json()["detail"]["classification"] == "upstream_restricted"
    fake_hub.rest.fail = RuntimeError("secret path")
    r = client.get("/api/price-check", params={"symbol": "BTCUSDT"})
    assert r.status_code == 502 and r.json()["detail"]["classification"] == "internal_error" and "secret" not in r.text


# ---- lifespan ----

def test_lifespan_starts_hub_and_closes_client_sockets_before_stopping(fake_hub):
    ws = FakeWs()
    with TestClient(m.app):
        assert fake_hub.market.started and fake_hub.public.started and "BTCUSDT" in fake_hub.meta
        fake_hub.clients.add(m.Client(ws))
    assert ws.closed_with == 1001 and fake_hub.market.stopped and fake_hub.rest.closed


# ---- /ws ----

def recv_until(ws, kind, limit=20):
    for _ in range(limit):
        msg = ws.receive_json()
        if msg["type"] == kind:
            return msg
    raise AssertionError(f"no {kind} message within {limit} frames")


def test_ws_sends_hello_and_liq_init_then_answers_ping(fake_hub):
    with TestClient(m.app) as c, c.websocket_connect("/ws") as ws:
        assert ws.receive_json()["type"] == "hello"
        assert ws.receive_json()["type"] == "liq_init"
        ws.send_json({"op": "ping", "t": 7})
        assert recv_until(ws, "pong")["t"] == 7


def test_ws_subscribe_delivers_snapshot_and_disconnect_unsubscribes(fake_hub):
    with TestClient(m.app) as c:
        with c.websocket_connect("/ws") as ws:
            ws.send_json({"op": "subscribe", "symbol": "btcusdt", "interval": "1m", "group": 1})
            snap = recv_until(ws, "snapshot")
            assert snap["interval"] == "1m" and len(fake_hub.clients) == 1
        for _ in range(100):  # server-side finally runs after the client side closes
            if not fake_hub.clients:
                break
            time.sleep(0.02)
        assert not fake_hub.clients and fake_hub.sym_clients["BTCUSDT"] == 0


@pytest.mark.parametrize("payload,scope,text", [
    ({"op": "subscribe", "symbol": "bad!"}, "subscribe", "invalid symbol"),
    ({"op": "subscribe", "symbol": "ZZZUSDT"}, "subscribe", "unknown or unsupported"),
    ({"op": "nope"}, "op", "unknown op"),
])
def test_ws_rejects_bad_requests_with_scoped_error(fake_hub, payload, scope, text):
    with TestClient(m.app) as c, c.websocket_connect("/ws") as ws:
        ws.send_json(payload)
        err = recv_until(ws, "error")
        assert err["scope"] == scope and text in err["message"]


def test_ws_non_json_frame_reports_op_error(fake_hub):
    with TestClient(m.app) as c, c.websocket_connect("/ws") as ws:
        ws.send_text("not json")
        assert recv_until(ws, "error")["scope"] == "op"


def test_ws_unexpected_subscribe_failure_is_surfaced(fake_hub, monkeypatch):
    async def boom(*a, **k):
        raise RuntimeError("rest down")
    monkeypatch.setattr(fake_hub, "subscribe", boom)
    with TestClient(m.app) as c, c.websocket_connect("/ws") as ws:
        ws.send_json({"op": "subscribe", "symbol": "BTCUSDT"})
        err = recv_until(ws, "error")
        assert err["scope"] == "subscribe" and "subscribe failed: rest down" in err["message"]


def test_ws_rate_limits_after_twenty_control_ops(fake_hub):
    with TestClient(m.app) as c, c.websocket_connect("/ws") as ws:
        for i in range(21):
            ws.send_json({"op": "ping", "t": i})
        assert recv_until(ws, "error", limit=60)["message"] == "rate limited"
