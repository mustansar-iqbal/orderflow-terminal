from __future__ import annotations

import asyncio
import json
import logging
import re
import resource
import sys
import time
from contextlib import asynccontextmanager

import structlog
from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware

from app.backtest import api as bt_api
from app.lab import api as lab_api
from app.binance.rest import UpstreamError
from app.config import settings
from app.core.hub import INTERVALS, Client, Hub
from app.core.metrics import metrics

logging.basicConfig(stream=sys.stdout, level=settings.log_level, format="%(message)s")
structlog.configure(processors=[structlog.processors.add_log_level, structlog.processors.TimeStamper(fmt="iso"),
                                structlog.processors.JSONRenderer()],
                    wrapper_class=structlog.make_filtering_bound_logger(logging.getLevelName(settings.log_level)))
log = structlog.get_logger()
SYMBOL_RE = re.compile(r"^[A-Z0-9]{2,20}$")
hub = Hub()


def upstream_http_error(e: Exception) -> HTTPException:
    """502 whose `detail` is structured ({error, classification, upstream_status, message}) so callers can tell an upstream HTTP 451 from a
    timeout, a connection/DNS failure or another HTTP error. Only the fixed, bounded text of `UpstreamError` is returned, never upstream bodies."""
    if isinstance(e, UpstreamError):
        return HTTPException(502, e.detail())
    return HTTPException(502, {"error": "upstream_error", "classification": "internal_error", "upstream_status": None, "message": "history unavailable"})


@asynccontextmanager
async def lifespan(_: FastAPI):
    await hub.start()
    yield
    for c in list(hub.clients):  # graceful shutdown: close client sockets first
        await c.ws.close(code=1001)
    await bt_api.shutdown()
    await hub.stop()


app = FastAPI(title="Orderflow Terminal", lifespan=lifespan)
bt_api.meta_of = lambda sym: hub.meta.get(sym)  # exchange tick/step sizes for the simulator
app.include_router(bt_api.router)
app.include_router(lab_api.router)
app.add_middleware(CORSMiddleware, allow_origins=settings.cors_origins.split(","), allow_methods=["GET"],
                   allow_headers=["*"])


@app.get("/api/health")
def health() -> dict:
    """Liveness AND feed truth: `feed_ok` is true only when upstream is connected and events are fresh."""
    age = (time.time() * 1000 - metrics.last_event_ms) / 1000 if metrics.last_event_ms else None
    up = all(metrics.upstream_connected.values())
    return {"status": "ok", "upstream_connected": metrics.upstream_connected, "last_event_age_s": age,
            "feed_ok": bool(up and (age is None or age < settings.stale_after_seconds)),  # WebSocket freshness ONLY: not proof the whole market-data system is healthy
            "market_data": hub.market_data_health(),  # additive: overall HEALTHY/DEGRADED/DISCONNECTED + WS / REST / book / history / backfill detail
            "active_symbols": sorted(hub.engines)}


@app.get("/api/symbols")
def symbols() -> list[dict]:
    return sorted(hub.meta.values(), key=lambda s: s["symbol"])


@app.get("/api/tickers")
def tickers() -> dict:
    """24h rolling stats pushed by Binance !miniTicker@arr (stream-fed, not polled)."""
    return hub.tickers


@app.get("/api/liquidations")
def liquidations() -> dict:
    return {"events": list(hub.liqs.events), "diag": hub.liqs.diag()}


@app.get("/api/diagnostics")
def diagnostics() -> dict:
    rss_kb = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return {**metrics.snapshot(), "clients": len(hub.clients), "max_rss_mb": round(rss_kb / (1024 * 1024 if sys.platform == "darwin" else 1024), 1),
            "engines": {s: {"last_agg_id": e.store.last_agg_id, "coverage_start_ms": e.store.coverage_start_ms,
                            "book": e.book.state.value, "ready": e.ready, "duplicates": e.store.duplicates,
                            "gaps": e.store.gaps, "stages": e.stages, "last_price": e.last_price, "last_trade_ms": e.last_trade_ms}
                        for s, e in hub.engines.items()},
            "upstream_msg_age_s": {u.name: (round(time.time() - u.last_msg, 2) if u.last_msg else None) for u in (hub.market, hub.public)},
            "upstream_streams": {u.name: sorted(u.desired) for u in (hub.market, hub.public)}}


PRICE_OK_BPS = 2.0  # REST vs stream last price may legitimately differ by the move between two requests; > 2 bps on a fresh feed means a real problem
PRICE_FRESH_MS = 10_000


@app.get("/api/price-check")
async def price_check(symbol: str) -> dict:
    """Independent verification: compares what this backend serves (aggTrade last, bookTicker, markPrice stream, forming kline)
    with fresh Binance REST answers (ticker/price, bookTicker, premiumIndex, klines). All timestamps are returned and logged."""
    eng = hub.engines.get(symbol)
    if not SYMBOL_RE.match(symbol) or eng is None:
        raise HTTPException(404, "symbol not actively subscribed")
    t0 = int(time.time() * 1000)
    try:
        lp, bt, pi, kl = await asyncio.gather(hub.rest.last_price(symbol), hub.rest.book_ticker(symbol), hub.rest.premium(symbol), hub.rest.klines(symbol, "1m", 1))
    except Exception as e:
        log.error("price_check_failed", error=str(e))
        raise upstream_http_error(e)
    t1 = int(time.time() * 1000)
    tick, p = eng.tick, eng.price_block()

    def cmp(ours: float | None, theirs: float) -> dict:
        d = None if ours is None else ours - theirs
        return {"stream": ours, "rest": theirs, "diff": d, "diff_ticks": None if d is None else round(d / tick, 2),
                "diff_bps": None if d is None else round(d / theirs * 1e4, 2)}

    last_age = t1 - eng.last_trade_recv_ms if eng.last_trade_recv_ms else None
    last = {**cmp(eng.last_price, float(lp["price"])), "rest_time_ms": lp.get("time"), "stream_trade_ms": eng.last_trade_ms,
            "stream_recv_ms": eng.last_trade_recv_ms, "stream_age_ms": last_age}
    mark = {"stream": p["mark"], "rest_mark": float(pi["markPrice"]), "rest_index": float(pi["indexPrice"]), "rest_time_ms": pi.get("time"),
            "mark_diff": None if not p["mark"] else p["mark"]["mark"] - float(pi["markPrice"]), "index_diff": None if not p["mark"] else p["mark"]["index"] - float(pi["indexPrice"])}
    bbo = {"stream": p["bbo"], "rest_bid": float(bt["bidPrice"]), "rest_ask": float(bt["askPrice"]), "rest_time_ms": bt.get("time"),
           "bid_diff": None if not p["bbo"] else p["bbo"]["bid"] - float(bt["bidPrice"]), "ask_diff": None if not p["bbo"] else p["bbo"]["ask"] - float(bt["askPrice"])}
    kline = {"rest_open_ms": kl[-1][0] if kl else None, "rest_close": kl[-1][4] if kl else None}
    fresh = last_age is not None and 0 <= last_age <= PRICE_FRESH_MS
    verdict = "STALE" if not fresh else ("MATCH" if last["diff_bps"] is not None and abs(last["diff_bps"]) <= PRICE_OK_BPS else "MISMATCH")
    out = {"symbol": symbol, "verdict": verdict, "checked_ms": t1, "rest_latency_ms": t1 - t0, "tick": tick, "last": last, "mark": mark, "bbo": bbo, "kline": kline,
           "mid": None if not p["bbo"] else (p["bbo"]["bid"] + p["bbo"]["ask"]) / 2}
    log.info("price_check", **{k: out[k] for k in ("symbol", "verdict")}, last_stream=last["stream"], last_rest=last["rest"], diff_ticks=last["diff_ticks"],
             age_ms=last_age, rest_latency_ms=out["rest_latency_ms"])
    return out


@app.get("/api/footprint")
def footprint(symbol: str, interval: str = "1m", group: int = 1, limit: int = 120) -> dict:
    """Server-side footprint (same data the WS snapshot uses); also used by the raw-trade verification test."""
    eng = hub.engines.get(symbol)
    if not SYMBOL_RE.match(symbol) or eng is None:
        raise HTTPException(404, "symbol not actively subscribed")
    return eng.snapshot(interval, max(1, min(group, 1000)), max(1, min(limit, 500)))


@app.get("/api/klines")
async def klines(symbol: str, interval: str = "1m", end: int | None = None, limit: int = 1000) -> list[list]:
    """Older history for backward pagination: `limit` candles with open time <= `end` (ms), oldest first."""
    if not SYMBOL_RE.match(symbol) or symbol not in hub.meta or interval not in INTERVALS:
        raise HTTPException(400, "invalid symbol or interval")
    try:
        return (await hub.history(symbol, interval, max(1, min(limit, 1500)), end))[0]
    except Exception as e:  # upstream REST failure: surface to the UI instead of an empty chart
        log.error("klines_failed", error=str(e), classification=getattr(e, "kind", "error"), upstream_status=getattr(e, "status", None))
        raise upstream_http_error(e)


@app.websocket("/ws")
async def ws_endpoint(ws: WebSocket) -> None:
    await ws.accept()
    c = Client(ws)
    hub.clients.add(c)
    ops: list[float] = []

    async def sender() -> None:
        while True:
            await ws.send_text(await c.q.get())

    send_task = asyncio.create_task(sender())
    c.push({"type": "hello", "server_ms": int(time.time() * 1000), "symbols": len(hub.meta)})
    c.push({"type": "liq_init", "events": list(hub.liqs.events), "diag": hub.liqs.diag()})  # history survives client reconnects
    try:
        while True:
            raw = await ws.receive_text()
            now = time.time()
            ops[:] = [t for t in ops if now - t < 10]
            if len(ops) >= 20:  # rate limit: 20 control ops / 10 s
                c.push({"type": "error", "message": "rate limited"})
                continue
            ops.append(now)
            m: dict = {}
            try:
                m = json.loads(raw)
                if m.get("op") == "subscribe":
                    sym = str(m.get("symbol", "")).upper()
                    if not SYMBOL_RE.match(sym):
                        raise ValueError("invalid symbol")
                    await hub.subscribe(c, sym, str(m.get("interval", "1m")), int(m.get("group", 1)))
                elif m.get("op") == "ping":
                    c.push({"type": "pong", "t": m.get("t")})
                else:
                    raise ValueError("unknown op")
            except (ValueError, json.JSONDecodeError) as e:
                c.push({"type": "error", "scope": "subscribe" if m.get("op") == "subscribe" else "op", "message": str(e)})
            except Exception as e:  # upstream REST failure etc. - surface, never swallow
                log.error("subscribe_failed", error=str(e))
                c.push({"type": "error", "scope": "subscribe", "message": f"subscribe failed: {e}"})
    except WebSocketDisconnect:
        pass
    finally:
        send_task.cancel()
        hub.clients.discard(c)
        await hub.unsubscribe(c)
