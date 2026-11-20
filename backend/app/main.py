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


@asynccontextmanager
async def lifespan(_: FastAPI):
    await hub.start()
    yield
    for c in list(hub.clients):  # graceful shutdown: close client sockets first
        await c.ws.close(code=1001)
    await hub.stop()


app = FastAPI(title="Orderflow Terminal", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=settings.cors_origins.split(","), allow_methods=["GET"],
                   allow_headers=["*"])


@app.get("/api/health")
def health() -> dict:
    """Liveness AND feed truth: `feed_ok` is true only when upstream is connected and events are fresh."""
    age = (time.time() * 1000 - metrics.last_event_ms) / 1000 if metrics.last_event_ms else None
    up = all(metrics.upstream_connected.values())
    return {"status": "ok", "upstream_connected": metrics.upstream_connected, "last_event_age_s": age,
            "feed_ok": bool(up and (age is None or age < settings.stale_after_seconds)),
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
                            "gaps": e.store.gaps} for s, e in hub.engines.items()}}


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
        return await hub.rest.klines(symbol, interval, max(1, min(limit, 1500)), end)
    except Exception as e:  # upstream REST failure: surface to the UI instead of an empty chart
        log.error("klines_failed", error=str(e))
        raise HTTPException(502, f"binance klines failed: {e}")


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
                c.push({"type": "error", "message": str(e)})
            except Exception as e:  # upstream REST failure etc. - surface, never swallow
                log.error("subscribe_failed", error=str(e))
                c.push({"type": "error", "message": f"subscribe failed: {e}"})
    except WebSocketDisconnect:
        pass
    finally:
        send_task.cancel()
        hub.clients.discard(c)
        await hub.unsubscribe(c)
