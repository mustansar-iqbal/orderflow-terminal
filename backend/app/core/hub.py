from __future__ import annotations

import asyncio
import json
import time
from collections import Counter

import structlog
from fastapi import WebSocket

from app.binance.rest import BinanceRest
from app.binance.stream import UpstreamStream
from app.config import settings
from app.core.engine import SymbolEngine
from app.core.liquidations import LiqStore
from app.core.metrics import metrics
from app import persist

log = structlog.get_logger()
INITIAL_KLINES = 1000  # candles delivered with every snapshot; older ones are paged on demand via /api/klines
INTERVALS = {"1m", "3m", "5m", "15m", "30m", "1h", "4h", "1d"}


class Client:
    def __init__(self, ws: WebSocket):
        self.ws = ws
        self.q: asyncio.Queue[str] = asyncio.Queue(maxsize=settings.client_queue_size)
        self.symbol: str | None = None  # set only once a snapshot is delivered
        self.sub: tuple[str, str] | None = None
        self.interval = "1m"
        self.group = 1
        self.need_resync = False

    def push(self, msg: dict) -> None:
        if self.q.full():  # slow client: drop, and tell it to resnapshot instead of silently diverging
            self.need_resync = True
            metrics.dropped += 1
            return
        if self.need_resync:
            self.need_resync = False
            self.q.put_nowait(json.dumps({"type": "resync"}))
        self.q.put_nowait(json.dumps(msg, separators=(",", ":")))


class Hub:
    def __init__(self) -> None:
        self.rest = BinanceRest()
        self.meta: dict[str, dict] = {}
        self.engines: dict[str, SymbolEngine] = {}
        self._engine_locks: dict[str, asyncio.Lock] = {}
        self.clients: set[Client] = set()
        self.refs: Counter[str] = Counter()  # kline stream -> refcount
        self.sym_clients: Counter[str] = Counter()
        self.market = UpstreamStream("market", settings.ws_market_url, self._on_market, self._on_market_connect)
        self.public = UpstreamStream("public", settings.ws_public_url, self._on_public, self._on_public_connect)
        self.liqs = LiqStore()  # observed forceOrder events: validated, deduped, bounded
        self.tickers: dict[str, dict] = {}
        self._tasks: list[asyncio.Task] = []
        self._market_connects = 0
        self._public_connects = 0
        self.last_event_by_symbol: dict[str, int] = {}

    # ---------- lifecycle ----------
    async def start(self) -> None:
        if persist.writer:
            await persist.writer.start()
        syms = await self.rest.symbols()
        self.meta = {s["symbol"]: s for s in syms}
        log.info("symbols_loaded", count=len(self.meta))
        self.market.desired.update({"!forceOrder@arr", "!miniTicker@arr"})
        self.market.start()
        self.public.start()
        self._tasks = [asyncio.create_task(self._flush_loop()), asyncio.create_task(self._status_loop()),
                       asyncio.create_task(self._zones_loop())]

    async def stop(self) -> None:
        for t in self._tasks:
            t.cancel()
        await asyncio.gather(*self._tasks, return_exceptions=True)
        await self.market.stop()
        await self.public.stop()
        for e in self.engines.values():
            for t in (e._book_task, e._sr_task):
                if t:
                    t.cancel()
        await self.rest.close()
        if persist.writer:
            await persist.writer.stop()

    # ---------- upstream handlers ----------
    async def _on_market_connect(self) -> None:
        self._market_connects += 1
        if self._market_connects > 1:
            # Reconnect: fill the trade hole from REST per symbol, then make clients re-snapshot.
            engines = list(self.engines.items())
            missed = await asyncio.gather(*(e.recover() for _, e in engines))
            now = int(time.time() * 1000)
            for (sym, _), n in zip(engines, missed):
                self._broadcast_symbol(sym, {"type": "gap", "symbol": sym, "missed_large": n, "to_ms": now})
            for c in self.clients:
                c.push({"type": "resync"})

    async def _on_public_connect(self) -> None:
        self._public_connects += 1
        for e in self.engines.values():
            e.book.reset()
            e.book_dirty = True

    async def _on_market(self, stream: str, d: dict, recv: int) -> None:
        if stream == "!forceOrder@arr":
            ev = self.liqs.ingest(d, recv)  # never raises; rejects/duplicates are counted for diagnostics
            if ev:
                metrics.events_processed += 1
                self._broadcast_all({"type": "liq", **ev})
            return
        if stream == "!miniTicker@arr":
            for t in d:
                self.tickers[t["s"]] = {"c": float(t["c"]), "o": float(t["o"]), "h": float(t["h"]),
                                        "l": float(t["l"]), "q": float(t["q"])}
            return
        sym = d.get("s", "")
        eng = self.engines.get(sym)
        if eng is None:
            return
        metrics.last_event_ms = recv
        metrics.last_event_exchange_ms = d.get("E", 0)
        self.last_event_by_symbol[sym] = recv
        if d.get("e") == "aggTrade":
            eng.on_agg_trade(d)
            metrics.record_latency(d["T"], recv, int(time.time() * 1000))
        elif d.get("e") == "markPriceUpdate":
            eng.mark = {"mark": float(d["p"]), "index": float(d["i"]), "funding": float(d["r"]),
                        "next_funding": d["T"], "ts": d["E"]}
        elif d.get("e") == "kline":
            k = d["k"]
            self._broadcast_symbol(sym, {"type": "kline", "symbol": sym, "interval": k["i"],
                                         "k": [k["t"], float(k["o"]), float(k["h"]), float(k["l"]), float(k["c"]),
                                               float(k["v"]), float(k["V"]), bool(k["x"])]}, interval=k["i"])

    async def _on_public(self, stream: str, d: dict, recv: int) -> None:
        eng = self.engines.get(d.get("s", ""))
        if eng is None or d.get("e") != "depthUpdate":
            return
        self.last_event_by_symbol[eng.symbol] = recv
        metrics.last_event_ms = recv
        metrics.events_processed += 1
        eng.on_depth(d)

    # ---------- subscription mgmt ----------
    async def _ensure_engine(self, symbol: str) -> SymbolEngine:
        lock = self._engine_locks.setdefault(symbol, asyncio.Lock())
        async with lock:
            if symbol in self.engines:
                return self.engines[symbol]
            eng = SymbolEngine(self.meta[symbol], self.rest)
            self.engines[symbol] = eng
            s = symbol.lower()
            await self.market.subscribe([f"{s}@aggTrade", f"{s}@markPrice@1s"])
            await self.public.subscribe([f"{s}@depth@100ms"])
            await eng.backfill()
            eng._sr_task = asyncio.create_task(self._sr_history_loop(eng))
            return eng

    async def _kline_ref(self, c: Client, delta: int) -> None:
        s = f"{c.sub[0].lower()}@kline_{c.sub[1]}"
        self.refs[s] += delta
        if delta > 0 and self.refs[s] == 1:
            await self.market.subscribe([s])
        elif delta < 0 and self.refs[s] <= 0:
            del self.refs[s]
            await self.market.unsubscribe([s])

    async def subscribe(self, c: Client, symbol: str, interval: str, group: int) -> None:
        if symbol not in self.meta:
            raise ValueError(f"unknown or unsupported symbol {symbol}")
        if interval not in INTERVALS:
            raise ValueError(f"unsupported interval {interval}")
        if not 1 <= group <= 1000:
            raise ValueError("group out of range")
        await self.unsubscribe(c)
        c.sub = (symbol, interval)
        self.sym_clients[symbol] += 1
        await self._kline_ref(c, +1)
        eng = await self._ensure_engine(symbol)
        klines = await self.rest.klines(symbol, interval, INITIAL_KLINES)
        if c.sub != (symbol, interval):  # client switched again while we were loading
            return
        # --- no awaits below: snapshot + registration are atomic w.r.t. the event loop,
        # so every trade is either in the snapshot or in a later batch, never both/neither. ---
        snap = eng.snapshot(interval, group, 120)
        snap["klines"] = klines  # [t,o,h,l,c,vol,takerBuyBase]: validated/deduped REST history; taker buy -> real delta
        snap["interval"] = interval
        snap["stats"] = eng.tape_stats()
        snap["zones"] = eng.zones.last_msg if eng.zones else None
        c.symbol, c.interval, c.group = symbol, interval, group
        c.push({"type": "snapshot", **snap})

    async def unsubscribe(self, c: Client) -> None:
        sub, c.sub, c.symbol = c.sub, None, None
        if not sub:
            return
        c.sub = sub
        await self._kline_ref(c, -1)
        c.sub = None
        sym = sub[0]
        self.sym_clients[sym] -= 1
        async with self._engine_locks.setdefault(sym, asyncio.Lock()):  # same lock as engine creation
            if self.sym_clients[sym] > 0:  # another client (or a concurrent subscribe) still needs it
                return
            del self.sym_clients[sym]
            eng = self.engines.pop(sym, None)
            self.last_event_by_symbol.pop(sym, None)
            for t in ((eng._book_task, eng._sr_task) if eng else ()):
                if t:
                    t.cancel()
            s = sym.lower()
            await self.market.unsubscribe([f"{s}@aggTrade", f"{s}@markPrice@1s"])
            await self.public.unsubscribe([f"{s}@depth@100ms"])

    # ---------- fan-out ----------
    def _broadcast_all(self, msg: dict) -> None:
        for c in self.clients:
            c.push(msg)

    def _broadcast_symbol(self, sym: str, msg: dict, interval: str | None = None) -> None:
        for c in self.clients:
            if c.symbol == sym and (interval is None or c.interval == interval):
                c.push(msg)

    async def _flush_loop(self) -> None:
        period = settings.batch_interval_ms / 1000
        while True:
            await asyncio.sleep(period)
            now = int(time.time() * 1000)
            for sym, eng in list(self.engines.items()):
                if not eng.ready:
                    continue
                trades, eng.out_trades = eng.out_trades, []
                large, eng.out_large = eng.out_large, []
                book = eng.book_msg() if eng.book_dirty else None
                eng.book_dirty = False
                if not (trades or large or book):
                    continue
                self._broadcast_symbol(sym, {"type": "batch", "symbol": sym, "trades": trades, "large": large,
                                             "book": book, "sent_ms": now})
                metrics.broadcasts += 1

    async def _sr_history_loop(self, eng: SymbolEngine) -> None:
        """Slow cadence inputs for the confluence engine: closed-candle S/R every 5 min, volume profile every minute."""
        n = 0
        while True:
            now = int(time.time() * 1000)
            if n % 5 == 0:
                await eng.refresh_history()
            eng.refresh_profile(now)
            n += 1
            await asyncio.sleep(60)

    async def _zones_loop(self) -> None:
        """Every 2 s: sample book, aggregate, publish zones to clients of that symbol (bounded: <= max_zones per message)."""
        while True:
            await asyncio.sleep(2)
            now = int(time.time() * 1000)
            events = list(self.liqs.events)
            up = bool(metrics.upstream_connected.get("market"))
            for sym, eng in list(self.engines.items()):
                try:
                    msg = eng.sr_tick(now, events, up)
                except Exception as e:  # never let one symbol's analytics kill the loop
                    log.error("zones_failed", symbol=sym, error=str(e))
                    continue
                if msg:
                    self._broadcast_symbol(sym, msg)

    async def _status_loop(self) -> None:
        while True:
            await asyncio.sleep(1)
            now = int(time.time() * 1000)
            snap = metrics.snapshot()
            liq_diag = self.liqs.diag()
            for c in list(self.clients):
                eng = self.engines.get(c.symbol) if c.symbol else None
                msg = {"type": "status", "sent_ms": now, "metrics": snap, "liq": liq_diag, "clients": len(self.clients),
                       "queue_util": round(c.q.qsize() / c.q.maxsize, 3),
                       "active_symbols": sorted(self.engines),
                       "last_event_ms": self.last_event_by_symbol.get(c.symbol or "", 0)}
                if eng:
                    msg["stats"] = eng.tape_stats()
                    msg["mark"] = eng.mark
                    msg["book_state"] = eng.book.state.value
                    msg["book_error"] = eng.book_error
                    msg["last_agg_id"] = eng.store.last_agg_id
                c.push(msg)
