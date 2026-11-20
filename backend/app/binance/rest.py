from __future__ import annotations

import asyncio

import httpx
import structlog

from app.config import settings
from app.core.footprint import interval_ms

log = structlog.get_logger()
KLINE_MAX_LIMIT = 1500  # Binance /fapi/v1/klines hard cap per request


def parse_klines(raw: list[list], step_ms: int) -> list[list]:
    """Raw Binance rows -> [t,o,h,l,c,volume,takerBuyBase], sorted, deduped, validated.
    Invalid rows are dropped (never repaired or fabricated) and logged."""
    by_t: dict[int, list] = {}
    bad = 0
    for k in raw:
        try:
            t, o, h, lo, c, v, tb = int(k[0]), float(k[1]), float(k[2]), float(k[3]), float(k[4]), float(k[5]), float(k[9])
        except (TypeError, ValueError, IndexError):
            bad += 1
            continue
        ok = (t % step_ms == 0 and min(o, h, lo, c) > 0 and h >= max(o, c, lo) and lo <= min(o, c, h)
              and 0 <= tb <= v * (1 + 1e-9) and all(x == x and x != float("inf") for x in (o, h, lo, c, v, tb)))
        if ok:
            by_t[t] = [t, o, h, lo, c, v, tb]
        else:
            bad += 1
    if bad:
        log.warning("klines_rejected", count=bad)
    return [by_t[t] for t in sorted(by_t)]


class BinanceRest:
    """REST is used only for init/snapshots/recovery - never as the live feed."""

    def __init__(self) -> None:
        self.http = httpx.AsyncClient(base_url=settings.fapi_url, timeout=15)
        self._inflight: dict[tuple, asyncio.Future] = {}

    async def close(self) -> None:
        await self.http.aclose()

    async def _get(self, path: str, **params):
        """GET with rate-limit awareness: on 429 honour Retry-After (Binance weight limit is per-IP/minute)."""
        for attempt in range(4):
            r = await self.http.get(path, params=params)
            if r.status_code == 429 and attempt < 3:
                wait = min(float(r.headers.get("Retry-After", 5)), 30)
                log.warning("rest_rate_limited", path=path, retry_in_s=wait)
                await asyncio.sleep(wait)
                continue
            r.raise_for_status()
            return r.json()

    async def symbols(self) -> list[dict]:
        info = await self._get("/fapi/v1/exchangeInfo")
        out = []
        for s in info["symbols"]:
            if s.get("contractType") != "PERPETUAL" or s.get("quoteAsset") != "USDT" or s.get("status") != "TRADING":
                continue
            f = {x["filterType"]: x for x in s["filters"]}
            out.append({
                "symbol": s["symbol"], "base": s["baseAsset"],
                "tick_size": float(f["PRICE_FILTER"]["tickSize"]),
                "step_size": float(f["LOT_SIZE"]["stepSize"]),
                "min_qty": float(f["LOT_SIZE"]["minQty"]),
                "min_notional": float(f.get("MIN_NOTIONAL", {}).get("notional", 0)),
                "price_precision": s["pricePrecision"], "qty_precision": s["quantityPrecision"],
            })
        return out

    async def klines(self, symbol: str, interval: str, count: int = 1000, end_ms: int | None = None) -> list[list]:
        """Newest `count` validated candles with open time <= end_ms (None = now), oldest first.
        Pages backwards in <=1500 chunks (Binance max); identical concurrent requests share one fetch."""
        key = (symbol, interval, count, end_ms)
        task = self._inflight.get(key)
        if task is None:
            task = self._inflight[key] = asyncio.ensure_future(self._klines_back(symbol, interval, count, end_ms))
            task.add_done_callback(lambda _: self._inflight.pop(key, None))
        return await asyncio.shield(task)

    async def _klines_back(self, symbol: str, interval: str, count: int, end_ms: int | None) -> list[list]:
        out: list[list] = []
        while len(out) < count:
            want = min(KLINE_MAX_LIMIT, count - len(out))
            p = {"endTime": end_ms} if end_ms is not None else {}
            rows = parse_klines(await self._get("/fapi/v1/klines", symbol=symbol, interval=interval, limit=want, **p),
                                interval_ms(interval))
            if not rows:
                break
            out = rows + out
            end_ms = rows[0][0] - 1
            if len(rows) < want:  # exchange has no older history
                break
        return out[-count:]

    async def agg_trades(self, symbol: str, **kw) -> list[dict]:
        return await self._get("/fapi/v1/aggTrades", symbol=symbol, limit=1000, **kw)

    async def depth(self, symbol: str, limit: int = 1000) -> dict:
        return await self._get("/fapi/v1/depth", symbol=symbol, limit=limit)

    async def premium(self, symbol: str) -> dict:
        return await self._get("/fapi/v1/premiumIndex", symbol=symbol)
