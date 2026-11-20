"""Acceptance tests against the REAL Binance USDⓈ-M Futures feed (network required).
Run: pytest -m live -s   (BTCUSDT/ETHUSDT are liquid enough to trade within seconds)."""
import asyncio
import json

import pytest
import pytest_asyncio

from app.core.hub import Client, Hub
from app.core.metrics import metrics

pytestmark = [pytest.mark.live, pytest.mark.asyncio(loop_scope="module")]


class FakeWs:  # Client only needs a queue; no socket involved
    pass


def drain(c: Client) -> list[dict]:
    out = []
    while not c.q.empty():
        out.append(json.loads(c.q.get_nowait()))
    return out


@pytest_asyncio.fixture(scope="module", loop_scope="module")
async def hub():
    h = Hub()
    await h.start()
    yield h
    await h.stop()


async def collect(c: Client, seconds: float) -> list[dict]:
    msgs: list[dict] = []
    for _ in range(int(seconds * 10)):
        await asyncio.sleep(0.1)
        msgs += drain(c)
    return msgs


async def wait_for(pred, timeout):
    for _ in range(int(timeout * 10)):
        if pred():
            return True
        await asyncio.sleep(0.1)
    return False


async def test_01_live_trades_candle_footprint_book_and_raw_comparison(hub: Hub):
    c = Client(FakeWs())
    hub.clients.add(c)
    await hub.subscribe(c, "BTCUSDT", "1m", 1)
    snap = [m for m in drain(c) if m["type"] == "snapshot"][0]
    assert snap["symbol"] == "BTCUSDT" and snap["footprint"] and snap["klines"]
    assert snap["coverage_start_ms"] and snap["coverage_start_ms"] < snap["footprint"][-1]["t"] + 60_000
    eng = hub.engines["BTCUSDT"]
    assert await wait_for(lambda: eng.book.state.value == "synced", 15), "order book never synced"

    a_id, buy0, sell0 = eng.store.last_agg_id, eng.store.total_buy, eng.store.total_sell
    msgs = await collect(c, 15)
    b_id, buy1, sell1 = eng.store.last_agg_id, eng.store.total_buy, eng.store.total_sell
    batches = [m for m in msgs if m["type"] == "batch"]
    streamed = [t for m in batches for t in m["trades"]]
    assert len(streamed) > 0, "no live aggTrades received from Binance in 15s"
    assert all(m["symbol"] == "BTCUSDT" for m in batches)
    ids = [t[0] for t in streamed]
    assert ids == sorted(set(ids)), "batch trade ids must be strictly increasing (no dupes/disorder)"
    assert any(m["book"] for m in batches), "order book never updated"
    book = [m["book"] for m in batches if m["book"]][-1]
    assert book["bids"][0][0] < book["asks"][0][0], "book crossed"
    assert eng.book.resyncs == 0 or eng.book.state.value == "synced"

    # Raw trades vs calculated totals: refetch exactly the id range (a_id, b_id] from REST.
    raw, frm = [], a_id + 1
    while frm <= b_id:
        page = await hub.rest.agg_trades("BTCUSDT", fromId=frm)
        raw += [t for t in page if t["a"] <= b_id]
        if page[-1]["a"] >= b_id or len(page) < 1000:
            break
        frm = page[-1]["a"] + 1
    raw_buy = sum(float(t["q"]) for t in raw if not t["m"])
    raw_sell = sum(float(t["q"]) for t in raw if t["m"])
    print(f"\nRAW {len(raw)} trades buy={raw_buy:.3f} sell={raw_sell:.3f} delta={raw_buy-raw_sell:.3f}")
    print(f"CALC buy={buy1-buy0:.3f} sell={sell1-sell0:.3f} delta={(buy1-buy0)-(sell1-sell0):.3f}")
    assert len(raw) == b_id - a_id
    assert abs((buy1 - buy0) - raw_buy) < 1e-6 and abs((sell1 - sell0) - raw_sell) < 1e-6
    # footprint cell sums == store totals
    cs = eng.store.aggregate("1m", 1, 10_000)
    assert abs(sum(x.ask for x in cs) - eng.store.total_buy) < 1e-6
    assert eng.store.gaps == 0 and eng.store.duplicates == 0, (eng.store.gaps, eng.store.duplicates)
    await hub.unsubscribe(c)
    hub.clients.discard(c)


async def test_02_switch_symbol_never_mixes(hub: Hub):
    c = Client(FakeWs())
    hub.clients.add(c)
    await hub.subscribe(c, "BTCUSDT", "1m", 1)
    drain(c)
    await hub.subscribe(c, "ETHUSDT", "1m", 1)
    msgs = await collect(c, 8)
    snaps = [m for m in msgs if m["type"] == "snapshot"]
    assert [s["symbol"] for s in snaps] == ["ETHUSDT"]
    data = [m for m in msgs if m["type"] in ("batch", "kline")]
    assert data and all(m["symbol"] == "ETHUSDT" for m in data), "foreign-symbol event leaked"
    prices = [t[2] for m in data if m["type"] == "batch" for t in m["trades"]]
    assert prices and max(prices) < 20_000, "BTC-scale prices leaked into ETH stream"
    assert "BTCUSDT" not in hub.engines, "BTC engine/subscriptions not released"
    await hub.unsubscribe(c)
    hub.clients.discard(c)


async def test_03_reconnect_recovers_without_gap(hub: Hub):
    c = Client(FakeWs())
    hub.clients.add(c)
    await hub.subscribe(c, "BTCUSDT", "1m", 1)
    drain(c)
    eng = hub.engines["BTCUSDT"]
    before_id, before_rc = eng.store.last_agg_id, metrics.reconnects["market"]
    await hub.market.force_reconnect()  # kill the real upstream socket mid-stream
    assert await wait_for(lambda: metrics.reconnects["market"] > before_rc, 10), "reconnect not counted"
    assert await wait_for(lambda: metrics.upstream_connected["market"], 30), "did not reconnect"
    msgs = await collect(c, 8)
    assert any(m["type"] == "resync" for m in msgs), "clients were not told to resnapshot after reconnect"
    assert eng.store.last_agg_id > before_id, "no new trades after reconnect"
    assert eng.store.gaps == 0, f"trade-id hole after reconnect: gaps={eng.store.gaps}"
    print(f"\nreconnect ok: id {before_id} -> {eng.store.last_agg_id}, gaps={eng.store.gaps}")
    await hub.unsubscribe(c)
    hub.clients.discard(c)


async def test_03b_depth_reconnect_resyncs_book(hub: Hub):
    """Depth socket drop -> hub resets the book -> must re-sync from a fresh REST snapshot by itself (was: stuck 'synchronising…')."""
    c = Client(FakeWs())
    hub.clients.add(c)
    await hub.subscribe(c, "BTCUSDT", "1m", 1)
    eng = hub.engines["BTCUSDT"]
    assert await wait_for(lambda: eng.book.state.value == "synced", 15)
    rc = metrics.reconnects["public"]
    await hub.public.force_reconnect()
    assert await wait_for(lambda: metrics.reconnects["public"] > rc, 10), "depth reconnect not counted"
    assert await wait_for(lambda: eng.book.state.value == "synced" and eng.book_msg() is not None, 20), "book did not re-sync after depth reconnect"
    assert not eng.book_error and not eng.book.crossed()
    await hub.unsubscribe(c)
    hub.clients.discard(c)


async def test_04_two_clients_same_symbol_and_refcount(hub: Hub):
    a, b = Client(FakeWs()), Client(FakeWs())
    hub.clients.update({a, b})
    await hub.subscribe(a, "BTCUSDT", "1m", 1)
    await hub.subscribe(b, "BTCUSDT", "5m", 5)
    drain(a); drain(b)
    ma, mb = await collect(a, 6), await collect(b, 1)
    ta = [t[0] for m in ma if m["type"] == "batch" for t in m["trades"]]
    assert ta and hub.sym_clients["BTCUSDT"] == 2
    await hub.unsubscribe(a)
    assert "BTCUSDT" in hub.engines, "engine dropped while another client still subscribed"
    mb2 = await collect(b, 5)
    assert any(m["type"] == "batch" and m["trades"] for m in mb + mb2), "remaining client stopped receiving"
    await hub.unsubscribe(b)
    assert "BTCUSDT" not in hub.engines
    hub.clients.difference_update({a, b})
