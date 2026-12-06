"""Data layer: pagination, caching, hole reporting, integrity. Binance is replaced by an in-process httpx MockTransport that serves a known candle set."""
from __future__ import annotations

import httpx
import pytest

from app.backtest.data import Fetcher, Store, connect, validate_candles
from app.backtest.types import Candle

TF = 300_000
T0 = 1_700_000_100_000 - 1_700_000_100_000 % TF
N = 3200  # > 2 pages of 1500
HOLE = range(100, 110)  # candles the "exchange" does not have
CALLS: list[dict] = []


def kline(i: int) -> list:
    t, p = T0 + i * TF, 100 + i * 0.01
    return [t, str(p), str(p + 1), str(p - 1), str(p + 0.5), "10", t + TF - 1, "1000", 5, "4", "400", "0"]


def handler(req: httpx.Request) -> httpx.Response:
    q = dict(req.url.params)
    CALLS.append(q)
    if req.url.path == "/fapi/v1/klines":
        a, b, lim = int(q["startTime"]), int(q["endTime"]), int(q["limit"])
        rows = [kline(i) for i in range(N) if a <= T0 + i * TF <= b and i not in HOLE][:lim]
        return httpx.Response(200, json=rows)
    if req.url.path == "/fapi/v1/fundingRate":
        return httpx.Response(200, json=[{"fundingTime": T0 + k * 8 * 3_600_000, "fundingRate": "0.0001"} for k in range(4)])
    return httpx.Response(404)


@pytest.fixture
def fx(monkeypatch):
    monkeypatch.setattr("app.backtest.data.MIN_REQUEST_GAP_S", 0)
    monkeypatch.setattr("app.backtest.data.closed_edge", lambda interval, now_ms=None: T0 + N * TF)
    CALLS.clear()
    st = Store(connect(":memory:"))
    return st, Fetcher(st, httpx.AsyncClient(base_url="https://x", transport=httpx.MockTransport(handler)))


async def test_paginates_reports_hole_and_does_not_fabricate(fx):
    st, f = fx
    cov = await f.ensure("BTCUSDT", "5m", T0, T0 + N * TF)
    assert len(CALLS) == 3  # 1500 + 1500 + remainder
    assert cov["present"] == N - len(HOLE) and cov["missing"] == len(HOLE)
    assert cov["missing_ranges"] == [{"from": T0 + 100 * TF, "to": T0 + 109 * TF, "candles": 10}]
    assert cov["integrity_errors"] == []
    assert all(c.t not in {T0 + i * TF for i in HOLE} for c in st.load("BTCUSDT", "5m", T0, T0 + N * TF))


async def test_cache_avoids_redownload_and_refresh_forces_it(fx):
    st, f = fx
    await f.ensure("BTCUSDT", "5m", T0, T0 + 2000 * TF)
    n = len(CALLS)
    await f.ensure("BTCUSDT", "5m", T0 + 500 * TF, T0 + 1500 * TF)  # fully cached
    assert len(CALLS) == n
    await f.ensure("BTCUSDT", "5m", T0, T0 + 3000 * TF)  # only the tail is new
    assert all(int(c["startTime"]) >= T0 + 2000 * TF - TF or int(c["startTime"]) == T0 + 2000 * TF for c in CALLS[n:])
    n = len(CALLS)
    await f.ensure("BTCUSDT", "5m", T0, T0 + 200 * TF, refresh=True)
    assert len(CALLS) > n


def test_duplicates_ignored_and_integrity_checks():
    st = Store(connect(":memory:"))
    row = [T0, 1, 2, 0.5, 1.5, 3]
    st.save("X", "5m", [row, row])
    assert len(st.load("X", "5m", 0, T0 + TF)) == 1
    bad = [Candle(T0, 100, 99, 98, 100, 1), Candle(T0 + 1, 1, 2, 1, 1, 1), Candle(T0, 1, 1, 1, 1, 1)]
    assert len(validate_candles(bad, TF)) >= 3


async def test_funding_loaded_once(fx):
    st, f = fx
    r = await f.ensure_funding("BTCUSDT", T0, T0 + 5 * 8 * 3_600_000)
    assert r["events"] == 4
    n = len(CALLS)
    await f.ensure_funding("BTCUSDT", T0, T0 + 5 * 8 * 3_600_000)
    assert len(CALLS) == n
