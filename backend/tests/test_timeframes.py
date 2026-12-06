"""Timeframe independence against the REAL Binance USDⓈ-M Futures feed (network required): the selected candle interval must never
decide whether Last Price, the order book or any other live module works. Run: pytest -m live tests/test_timeframes.py"""
import asyncio
import json

import pytest
import pytest_asyncio

from app.core.hub import Client, Hub

pytestmark = [pytest.mark.live, pytest.mark.asyncio(loop_scope="module")]


class FakeWs:
    pass


def drain(c: Client) -> list[dict]:
    out = []
    while not c.q.empty():
        out.append(json.loads(c.q.get_nowait()))
    return out


async def collect(c: Client, seconds: float) -> list[dict]:
    msgs: list[dict] = []
    for _ in range(int(seconds * 10)):
        await asyncio.sleep(0.1)
        msgs += drain(c)
    return msgs


@pytest_asyncio.fixture(scope="module", loop_scope="module")
async def hub():
    h = Hub()
    await h.start()
    yield h
    await h.stop()


async def test_switching_timeframes_keeps_one_engine_and_a_live_feed(hub: Hub):
    c = Client(FakeWs())
    hub.clients.add(c)
    await hub.subscribe(c, "BTCUSDT", "1m", 1)
    eng = hub.engines["BTCUSDT"]
    snap = [m for m in drain(c) if m["type"] == "snapshot"][-1]
    assert snap["interval"] == "1m" and snap["klines"] and snap["hist_error"] is None
    for iv in ("2m", "3m", "5m", "1m"):
        await hub.subscribe(c, "BTCUSDT", iv, 1)
        assert hub.engines["BTCUSDT"] is eng, f"{iv}: engine was torn down and rebuilt (book resync + trade backfill)"
        msgs = await collect(c, 4)
        snaps = [m for m in msgs if m["type"] == "snapshot"]
        assert [s["interval"] for s in snaps] == [iv] and snaps[0]["klines"] and snaps[0]["hist_error"] is None
        trades = [t for m in msgs if m["type"] == "batch" for t in m["trades"]]
        assert trades, f"{iv}: no live trades (Last Price would freeze)"
        assert any(m["type"] == "batch" and m["book"] for m in msgs) or eng.book.state.value == "synced", f"{iv}: order book not live"
        assert all(m["interval"] == iv for m in msgs if m["type"] == "kline"), "kline of a previous timeframe leaked"
    await hub.unsubscribe(c)
    hub.clients.discard(c)


async def test_2m_history_is_built_from_1m_and_never_requested_from_binance(hub: Hub, monkeypatch):
    asked: list[str] = []
    orig = hub.rest.klines

    async def spy(symbol, interval, *a, **kw):
        asked.append(interval)
        return await orig(symbol, interval, *a, **kw)

    monkeypatch.setattr(hub.rest, "klines", spy)
    k, _, src = await hub.history("BTCUSDT", "2m", 50)
    assert asked == ["1m"] and len(k) == 50 and all(r[0] % 120_000 == 0 for r in k) and len(src) >= 100
    assert all(b[0] - a[0] == 120_000 for a, b in zip(k, k[1:]))  # no skipped / duplicated candle


async def test_failed_2m_history_only_blanks_the_chart(hub: Hub, monkeypatch):
    c = Client(FakeWs())
    hub.clients.add(c)
    await hub.subscribe(c, "BTCUSDT", "1m", 1)
    drain(c)
    orig = hub.rest.klines

    async def boom(symbol, interval, *a, **kw):
        raise RuntimeError("binance klines 503")

    monkeypatch.setattr(hub.rest, "klines", boom)
    await hub.subscribe(c, "BTCUSDT", "2m", 1)  # must not raise
    monkeypatch.setattr(hub.rest, "klines", orig)
    msgs = await collect(c, 4)
    snap = [m for m in msgs if m["type"] == "snapshot"][-1]
    assert snap["klines"] == [] and "503" in snap["hist_error"]
    assert any(m["type"] == "batch" and m["trades"] for m in msgs), "live trades stopped after a history failure"
    assert any(m["type"] == "status" and m["price"]["last"] for m in msgs), "price block missing from status"
    await hub.subscribe(c, "BTCUSDT", "1m", 1)  # other timeframes still work
    assert [m for m in await collect(c, 3) if m["type"] == "snapshot"][-1]["hist_error"] is None
    await hub.unsubscribe(c)
    hub.clients.discard(c)


async def test_unsupported_interval_is_rejected_without_dropping_the_live_feed(hub: Hub):
    c = Client(FakeWs())
    hub.clients.add(c)
    await hub.subscribe(c, "BTCUSDT", "1m", 1)
    drain(c)
    with pytest.raises(ValueError, match="unsupported interval"):
        await hub.subscribe(c, "BTCUSDT", "7m", 1)
    assert c.sub == ("BTCUSDT", "1m") and c.symbol == "BTCUSDT"
    assert any(m["type"] == "batch" and m["trades"] for m in await collect(c, 4))
    await hub.unsubscribe(c)
    hub.clients.discard(c)


async def test_symbol_switch_resets_previous_symbol_and_keeps_timeframe_feed(hub: Hub):
    c = Client(FakeWs())
    hub.clients.add(c)
    await hub.subscribe(c, "BTCUSDT", "2m", 1)
    drain(c)
    await hub.subscribe(c, "ETHUSDT", "2m", 1)
    msgs = await collect(c, 5)
    assert "BTCUSDT" not in hub.engines
    assert all(m.get("symbol", "ETHUSDT") == "ETHUSDT" for m in msgs if m["type"] in ("snapshot", "batch", "kline"))
    snap = [m for m in msgs if m["type"] == "snapshot"][-1]
    assert snap["symbol"] == "ETHUSDT" and snap["klines"][-1][4] < 20_000 and snap["interval"] == "2m"
    await hub.unsubscribe(c)
    hub.clients.discard(c)
