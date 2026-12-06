"""Offline fake of the terminal backend (httpx.MockTransport: no sockets). Payload shapes follow backend/app/main.py + core/engine.py."""
from __future__ import annotations

from typing import Any

import httpx

from orderflow_ai.config import Settings
from orderflow_ai.schemas import INTERVAL_MS
from orderflow_ai.terminal_client import TerminalClient

NOW = 1_800_000_000_000 - 1_800_000_000_000 % 14_400_000 + 3 * 3_600_000 + 7 * 60_000 + 30_000  # mid-candle for every timeframe
TICK = 0.1


def klines(tf: str, now: int = NOW, n: int = 30, skip: set[int] | None = None, forming: bool = True, future: int = 0, volume: float = 10.0) -> list[list[float]]:
    step = INTERVAL_MS[tf]
    last_open = now - now % step  # the forming candle
    rows = []
    for i in range(-n + 1, 1 + future):
        t = last_open + i * step
        if (t == last_open and not forming) or (skip and t in skip):
            continue
        p = 60_000.0 + (t // step) % 50
        rows.append([t, p, p + 10, p - 10, p + 5, volume, volume * 0.4])
    return rows


def footprint(tf: str, now: int = NOW, cov_offset_candles: int = 5, ready: bool = True, book: Any = "default", **over: Any) -> dict[str, Any]:
    step = INTERVAL_MS[tf]
    last_open = now - now % step
    cov = last_open - cov_offset_candles * step + 1_000
    candles = [{"t": last_open + i * step, "trades": 10, "ohlc": [60000.0, 60010.0, 59990.0, 60005.0], "levels": [[600000, 3.0, 4.0], [600001, 1.0, 2.0]]}
               for i in range(-cov_offset_candles, 1)]
    if book == "default":
        book = {"bids": [[59999.9, 1.0], [59999.8, 2.0]], "asks": [[60000.1, 1.5], [60000.2, 2.5]], "spread": 0.2, "imbalance": 0.1, "u": 1, "ts": now - 500}
    return {"symbol": "BTCUSDT", "tick": TICK, "group": 1, "price_precision": 1, "last_agg_id": 5, "coverage_start_ms": cov, "ready": ready, "duplicates": 0,
            "gaps": 0, "footprint": candles, "large_trades": [], "book": book,
            "mark": {"mark": 60001.0, "index": 60000.5, "funding": 0.0001, "next_funding": now + 3_600_000, "ts": now - 800},
            "price": {"last": 60000.0, "last_trade_ms": now - 300, "last_trade_recv_ms": now - 250,
                      "mark": {"mark": 60001.0, "index": 60000.5, "funding": 0.0001, "next_funding": now + 3_600_000, "ts": now - 800},
                      "bbo": {"bid": 59999.9, "bid_qty": 1.0, "ask": 60000.1, "ask_qty": 1.5, "ts": now - 400}, "tick": TICK, "precision": 1, "source": "aggTrade"},
            **over}


def liquidations(now: int = NOW, stored: int = 2, cap: int = 5000, events: list[dict] | None = None) -> dict[str, Any]:
    evs = events if events is not None else [
        {"ts": now - 60_000, "symbol": "BTCUSDT", "side": "LONG", "price": 59900.0, "qty": 2.0, "usd": 119800.0},
        {"ts": now - 30_000, "symbol": "ETHUSDT", "side": "SHORT", "price": 3000.0, "qty": 1.0, "usd": 3000.0}]
    return {"events": evs, "diag": {"stored": stored, "max_history": cap, "received": 3, "rejected": 0}}


def health(feed_ok: bool = True) -> dict[str, Any]:
    return {"status": "ok", "upstream_connected": {"market": True}, "last_event_age_s": 0.4, "feed_ok": feed_ok, "active_symbols": ["BTCUSDT"]}


class Terminal:
    """Routes by path; `overrides[path]` may be a callable(request)->httpx.Response, a Response, or an Exception to raise."""

    def __init__(self, now: int = NOW) -> None:
        self.now, self.overrides, self.calls = now, {}, []

    def __call__(self, req: httpx.Request) -> httpx.Response:
        self.calls.append((req.url.path, dict(req.url.params)))
        o = self.overrides.get((req.url.path, req.url.params.get("interval"))) or self.overrides.get(req.url.path)
        if isinstance(o, Exception):
            raise o
        if callable(o):
            return o(req)
        if o is not None:
            return o
        tf = req.url.params.get("interval", "1m")
        match req.url.path:
            case "/api/health":
                return httpx.Response(200, json=health())
            case "/api/klines":
                return httpx.Response(200, json=klines(tf, self.now))
            case "/api/footprint":
                return httpx.Response(200, json=footprint(tf, self.now))
            case "/api/liquidations":
                return httpx.Response(200, json=liquidations(self.now))
        return httpx.Response(404)


def make_client(term: Terminal, **settings: Any) -> tuple[TerminalClient, list[float]]:
    sleeps: list[float] = []
    s = Settings(terminal_cache_ttl_seconds=0, **settings)
    return TerminalClient(s, transport=httpx.MockTransport(term), sleep=sleeps.append, clock_ms=lambda: term.now), sleeps
