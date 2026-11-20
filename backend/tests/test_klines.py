"""Kline history: validation unit tests (offline) + live acceptance against real Binance Futures REST."""
import httpx
import pytest

from app.binance.rest import BinanceRest, parse_klines
from app.core.footprint import interval_ms

M = 60_000


def raw(i, o=10, h=12, lo=9, c=11, v=5, tb=2):  # Binance row shape: index 9 = taker buy base volume
    return [i * M, str(o), str(h), str(lo), str(c), str(v), 0, "0", 0, str(tb), "0", "0"]


def test_parse_sorts_dedupes_and_drops_invalid():
    rows = parse_klines([raw(3), raw(1), raw(2), raw(2), raw(4, h=1), raw(5, tb=9), [M + 1, "1", "1", "1", "1", "1", 0, "0", 0, "0"]], M)
    assert [r[0] // M for r in rows] == [1, 2, 3]  # bad high, taker>vol and misaligned rows removed, nothing invented
    assert rows[0] == [M, 10.0, 12.0, 9.0, 11.0, 5.0, 2.0]


@pytest.mark.live
@pytest.mark.asyncio
@pytest.mark.parametrize("interval", ["1m", "3m", "5m", "15m", "30m", "1h", "4h", "1d"])
async def test_live_history_and_pagination(interval):
    rest, step = BinanceRest(), interval_ms(interval)
    try:
        first = await rest.klines("BTCUSDT", interval, 1000)
        assert len(first) == 1000, f"{interval}: got {len(first)}"
        ts = [k[0] for k in first]
        assert ts == sorted(set(ts)) and all(b - a == step for a, b in zip(ts, ts[1:])), "gaps/dups/misalignment"
        older = await rest.klines("BTCUSDT", interval, 1000, ts[0] - 1)  # backward page
        assert len(older) == 1000 and older[-1][0] == ts[0] - step, "page must end exactly before the earliest candle"
        paged = await rest.klines("BTCUSDT", interval, 2500)  # exercises >1500 multi-request paging
        assert len(paged) == 2500 and len({k[0] for k in paged}) == 2500
        # close values match raw Binance REST byte-for-byte
        async with httpx.AsyncClient(base_url="https://fapi.binance.com") as h:
            r = (await h.get("/fapi/v1/klines", params={"symbol": "BTCUSDT", "interval": interval, "limit": 50, "endTime": ts[-1] - 1})).json()
        ref = {k[0]: (float(k[4]), float(k[5])) for k in r}
        assert all(ref[k[0]] == (k[4], k[5]) for k in first if k[0] in ref) and any(k[0] in ref for k in first)
        print(f"LOADED {interval}: first={len(first)} older={len(older)} paged={len(paged)}")
    finally:
        await rest.close()
