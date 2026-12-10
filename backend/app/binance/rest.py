from __future__ import annotations

import asyncio

import httpx
import structlog

from app.config import settings
from app.core.footprint import interval_ms
from app.core.metrics import metrics

log = structlog.get_logger()
KLINE_MAX_LIMIT = 1500  # Binance /fapi/v1/klines hard cap per request


def parse_klines(raw: list[list], step_ms: int, full: bool = False) -> list[list]:
    """Raw Binance rows -> [t,o,h,l,c,volume,takerBuyBase] (+ [quoteVol,trades,takerBuyQuote] when `full`), sorted, deduped, validated.
    Invalid rows are dropped (never repaired or fabricated) and logged."""
    by_t: dict[int, list] = {}
    bad = 0
    for k in raw:
        try:
            t, o, h, lo, c, v, tb = int(k[0]), float(k[1]), float(k[2]), float(k[3]), float(k[4]), float(k[5]), float(k[9])
            extra = [float(k[7]), int(k[8]), float(k[10])] if full else []
        except (TypeError, ValueError, IndexError):
            bad += 1
            continue
        ok = (t % step_ms == 0 and min(o, h, lo, c) > 0 and h >= max(o, c, lo) and lo <= min(o, c, h)
              and 0 <= tb <= v * (1 + 1e-9) and all(x == x and x != float("inf") for x in (o, h, lo, c, v, tb)))
        if ok:
            by_t[t] = [t, o, h, lo, c, v, tb, *extra]
        else:
            bad += 1
    if bad:
        log.warning("klines_rejected", count=bad)
    return [by_t[t] for t in sorted(by_t)]


class UpstreamError(Exception):
    """A Binance REST failure with a stable classification. `message` is a fixed, bounded text built here - upstream bodies and headers are
    never copied into it - so it is safe to log and to hand to the UI / AI collector.
    kind: upstream_restricted (HTTP 451 eligibility/geo block) | upstream_rate_limited (418/429) | upstream_timeout |
          upstream_unreachable (connection/DNS) | upstream_http_error (any other status)."""

    def __init__(self, kind: str, status: int | None, message: str):
        super().__init__(message)
        self.kind, self.status, self.message = kind, status, message

    @property
    def restricted(self) -> bool:
        return self.kind == "upstream_restricted"

    def detail(self) -> dict:
        """Structured API-error body: {error, classification, upstream_status, message}."""
        return {"error": "upstream_error", "classification": self.kind, "upstream_status": self.status, "message": self.message}


def classify_status(r: httpx.Response) -> UpstreamError:
    s = r.status_code
    if s == 451:
        return UpstreamError("upstream_restricted", 451, "Binance REST HTTP 451: service unavailable from a restricted location (eligibility/geographic restriction)")
    if s in (418, 429):
        return UpstreamError("upstream_rate_limited", s, f"Binance REST HTTP {s}: rate limited")
    try:
        code = r.json().get("code")
    except (ValueError, AttributeError):
        code = None
    return UpstreamError("upstream_http_error", s, f"Binance REST HTTP {s}" + (f" (code {code})" if isinstance(code, int) else ""))


class BinanceRest:
    """REST is used only for init/snapshots/recovery - never as the live feed."""

    def __init__(self) -> None:
        self.http = httpx.AsyncClient(base_url=settings.fapi_url, timeout=15)
        self._inflight: dict[tuple, asyncio.Future] = {}

    async def close(self) -> None:
        await self.http.aclose()

    async def _get(self, path: str, **params):
        """GET with rate-limit awareness: on 429 honour Retry-After (Binance weight limit is per-IP/minute)."""
        attempt = 0
        while True:  # at most 4 requests: the 4th (attempt 3) 429 falls through to the >= 400 branch and raises
            try:
                r = await self.http.get(path, params=params)
            except httpx.TimeoutException:
                err = UpstreamError("upstream_timeout", None, "Binance REST request timed out")
            except httpx.TransportError:  # connect / DNS / TLS / reset: no HTTP status exists
                err = UpstreamError("upstream_unreachable", None, "Binance REST unreachable (connection or DNS failure)")
            else:
                err = None
            if err is not None:
                metrics.rest.record_failure(err)
                raise err
            if r.status_code == 429 and attempt < 3:
                wait = min(float(r.headers.get("Retry-After", 5)), 30)
                log.warning("rest_rate_limited", path=path, retry_in_s=wait)
                await asyncio.sleep(wait)
                attempt += 1
                continue
            if r.status_code >= 400:
                err = classify_status(r)  # 451 is never retried here: callers back off, this layer must not hammer a restriction
                metrics.rest.record_failure(err)
                raise err
            metrics.rest.record_success()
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

    async def klines(self, symbol: str, interval: str, count: int = 1000, end_ms: int | None = None, full: bool = False) -> list[list]:
        """Newest `count` validated candles with open time <= end_ms (None = now), oldest first.
        Pages backwards in <=1500 chunks (Binance max); identical concurrent requests share one fetch."""
        key = (symbol, interval, count, end_ms, full)
        task = self._inflight.get(key)
        if task is None:
            task = self._inflight[key] = asyncio.ensure_future(self._klines_back(symbol, interval, count, end_ms, full))
            task.add_done_callback(lambda _: self._inflight.pop(key, None))
        return await asyncio.shield(task)

    async def _klines_back(self, symbol: str, interval: str, count: int, end_ms: int | None, full: bool) -> list[list]:
        out: list[list] = []
        while len(out) < count:
            want = min(KLINE_MAX_LIMIT, count - len(out))
            p = {"endTime": end_ms} if end_ms is not None else {}
            rows = parse_klines(await self._get("/fapi/v1/klines", symbol=symbol, interval=interval, limit=want, **p),
                                interval_ms(interval), full)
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

    async def last_price(self, symbol: str) -> dict:
        """Independent REST check of the last traded price (`/fapi/v2/ticker/price`; `time` = exchange transaction time)."""
        return await self._get("/fapi/v2/ticker/price", symbol=symbol)

    async def book_ticker(self, symbol: str) -> dict:
        return await self._get("/fapi/v1/ticker/bookTicker", symbol=symbol)
