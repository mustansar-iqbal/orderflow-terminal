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
from app.core.health import combine, engine_health
from app.core.klineagg import DERIVED, LiveAgg, aggregate, source_interval
from app.core.liquidations import LiqStore
from app.core.metrics import metrics
from app import persist

log = structlog.get_logger()
INITIAL_KLINES = 1000  # candles delivered with every snapshot; older ones are paged on demand via /api/klines
INTERVALS = {"1m", "2m", "3m", "5m", "15m", "30m", "1h", "4h", "1d"}  # 2m is derived from 1m (Binance has no 2m kline)


class Client:
    def __init__(self, ws: WebSocket):
        self.ws = ws
        self.q: asyncio.Queue[str] = asyncio.Queue(maxsize=settings.client_queue_size)
        self.symbol: str | None = None  # symbol whose live batches this client receives (set as soon as its engine is up, before the chart snapshot)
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
        self.aggs: dict[tuple[str, str], LiveAgg] = {}  # (symbol, derived interval) -> forming-candle builder
        self.history_state: dict = {"status": "unknown", "last_ok_ms": None, "last_fail_ms": None, "last_error": None}  # outcome of the latest chart-history (klines) fetch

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
            eng.on_agg_trade(d, recv)
            metrics.record_latency(d["T"], recv, int(time.time() * 1000))
        elif d.get("e") == "markPriceUpdate":
            eng.on_mark(d, recv)
        elif d.get("e") == "kline":
            k = d["k"]
            eng.touch("kline", d.get("E", 0), recv)
            self._broadcast_symbol(sym, {"type": "kline", "symbol": sym, "interval": k["i"],
                                         "k": [k["t"], float(k["o"]), float(k["h"]), float(k["l"]), float(k["c"]),
                                               float(k["v"]), float(k["V"]), bool(k["x"])]}, interval=k["i"])
            if k["i"] == "1m":  # derived intervals (2m) are rebuilt from every 1m update
                row = [k["t"], float(k["o"]), float(k["h"]), float(k["l"]), float(k["c"]), float(k["v"]), float(k["V"]),
                       float(k["q"]), int(k["n"]), float(k["Q"])]
                for iv in DERIVED:
                    agg = self.aggs.get((sym, iv))
                    if agg is None:
                        continue
                    cand, final, partial = agg.update(row, bool(k["x"]))
                    self._broadcast_symbol(sym, {"type": "kline", "symbol": sym, "interval": iv, "partial": partial,
                                                 "k": [*cand[:7], final]}, interval=iv)

    async def _on_public(self, stream: str, d: dict, recv: int) -> None:
        eng = self.engines.get(d.get("s", ""))
        if eng is None:
            return
        if d.get("e") == "bookTicker":
            eng.on_book_ticker(d, recv)
            self.last_event_by_symbol[eng.symbol] = recv
            metrics.last_event_ms = recv
            return
        if d.get("e") != "depthUpdate":
            return
        self.last_event_by_symbol[eng.symbol] = recv
        metrics.last_event_ms = recv
        metrics.events_processed += 1
        eng.touch("depth", d.get("E", 0), recv)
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
            await self.public.subscribe([f"{s}@depth@100ms", f"{s}@bookTicker"])
            await eng.backfill()
            eng._sr_task = asyncio.create_task(self._sr_history_loop(eng))
            return eng

    async def _kline_ref(self, c: Client, delta: int) -> None:
        s = f"{c.sub[0].lower()}@kline_{source_interval(c.sub[1])}"  # derived intervals ride the 1m stream
        self.refs[s] += delta
        if delta > 0 and self.refs[s] == 1:
            await self.market.subscribe([s])
        elif delta < 0 and self.refs[s] <= 0:
            del self.refs[s]
            await self.market.unsubscribe([s])

    def market_data_health(self) -> dict:
        """Overall market-data status (HEALTHY / DEGRADED / DISCONNECTED) with WebSocket, REST, book, history and backfill reported separately."""
        now = int(time.time() * 1000)
        age = (now - metrics.last_event_ms) / 1000 if metrics.last_event_ms else None
        return combine(upstream_connected=dict(metrics.upstream_connected), last_event_age_s=age, stale_after_s=settings.stale_after_seconds,
                       rest=metrics.rest.snapshot(), history=dict(self.history_state),
                       engines={s: engine_health(e, now) for s, e in self.engines.items()})

    def _note_history(self, err: Exception | None) -> None:
        now, st = int(time.time() * 1000), self.history_state
        if err is None:
            st.update(status="ok", last_ok_ms=now, last_error=None)
        else:  # classified upstream failure -> structured; anything else is still reported as unavailable with a bounded message
            st.update(status="unavailable", last_fail_ms=now, last_error={"classification": getattr(err, "kind", "error"),
                      "upstream_status": getattr(err, "status", None), "message": str(err)[:200], "at_ms": now})

    async def history(self, symbol: str, interval: str, count: int = INITIAL_KLINES, end_ms: int | None = None) -> tuple[list[list], list[int], list[list]]:
        try:
            out = await self._history(symbol, interval, count, end_ms)
        except Exception as e:
            self._note_history(e)
            raise
        self._note_history(None)
        return out

    async def _history(self, symbol: str, interval: str, count: int, end_ms: int | None) -> tuple[list[list], list[int], list[list]]:
        """(candles, partial bucket starts, source 1m rows). Derived intervals are aggregated from real 1m candles; one extra bucket
        is fetched so the truncated window edge never shows up as a fake partial candle."""
        n = DERIVED.get(interval)
        if n is None:
            return await self.rest.klines(symbol, interval, count, end_ms), [], []
        rows = await self.rest.klines(symbol, "1m", n * (count + 1), end_ms, full=True)
        out, partial = aggregate(rows, n, int(time.time() * 1000), window_edges=True)
        return [r[:7] for r in out[-count:]], [b for b in partial if out and b >= out[-count:][0][0]], rows

    async def _history_or_error(self, symbol: str, interval: str) -> tuple[list[list], list[int], list[list], str | None]:
        """Chart history for the snapshot. A failure here (Binance REST error, timeout) must only blank the chart: the live feed
        (trades, book, mark, large trades, liquidations) never depends on the selected timeframe's history."""
        try:
            return (*await self.history(symbol, interval), None)
        except Exception as e:
            log.error("history_failed", symbol=symbol, interval=interval, error=str(e))
            return [], [], [], f"{interval} history unavailable: {e}"

    async def subscribe(self, c: Client, symbol: str, interval: str, group: int) -> None:
        # validate BEFORE touching the current subscription: a rejected request leaves the client's live feed exactly as it was
        if symbol not in self.meta:
            raise ValueError(f"unknown or unsupported symbol {symbol}")
        if interval not in INTERVALS:
            raise ValueError(f"unsupported interval {interval}")
        if not 1 <= group <= 1000:
            raise ValueError("group out of range")
        prev = c.sub
        if prev and prev[0] == symbol:  # timeframe / group change: only the kline stream changes, the symbol's engine, book and trade feed stay up
            await self._kline_ref(c, -1)
            c.sub = (symbol, interval)
            await self._kline_ref(c, +1)
        else:
            await self.unsubscribe(c)
            c.sub = (symbol, interval)
            self.sym_clients[symbol] += 1
            await self._kline_ref(c, +1)
        c.interval = ""  # no kline messages (old timeframe) until the new snapshot is delivered
        try:
            eng = await self._ensure_engine(symbol)
        except Exception:
            await self.unsubscribe(c)  # no half-registered client
            raise
        c.symbol = symbol  # live batches flow while chart history loads; the client applies them to the footprint only after the snapshot
        klines, partial, src, hist_error = await self._history_or_error(symbol, interval)
        if interval in DERIVED:
            agg = self.aggs.setdefault((symbol, interval), LiveAgg(DERIVED[interval]))
            agg.seed(src, int(time.time() * 1000))  # fills any 1m the stream missed while we were disconnected
        if c.sub != (symbol, interval):  # client switched again while we were loading
            return
        # --- no awaits below: snapshot + registration are atomic w.r.t. the event loop,
        # so every trade is either in the snapshot or in a later batch, never both/neither. ---
        snap = eng.snapshot(interval, group, 120)
        snap["partial_klines"] = partial  # bucket starts built from fewer 1m candles than the interval needs (source minute missing on the exchange / during an outage)
        snap["klines"] = klines  # [t,o,h,l,c,vol,takerBuyBase]: validated/deduped REST history; taker buy -> real delta
        snap["hist_error"] = hist_error
        snap["interval"] = interval
        snap["stats"] = eng.tape_stats()
        snap["zones"] = eng.zones.last_msg if eng.zones else None
        c.interval, c.group = interval, group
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
            for iv in DERIVED:
                self.aggs.pop((sym, iv), None)
            eng = self.engines.pop(sym, None)
            self.last_event_by_symbol.pop(sym, None)
            for t in ((eng._book_task, eng._sr_task) if eng else ()):
                if t:
                    t.cancel()
            s = sym.lower()
            await self.market.unsubscribe([f"{s}@aggTrade", f"{s}@markPrice@1s"])
            await self.public.unsubscribe([f"{s}@depth@100ms", f"{s}@bookTicker"])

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
            health = self.market_data_health()
            for c in list(self.clients):
                eng = self.engines.get(c.symbol) if c.symbol else None
                msg = {"type": "status", "sent_ms": now, "metrics": snap, "liq": liq_diag, "clients": len(self.clients),
                       "queue_util": round(c.q.qsize() / c.q.maxsize, 3),
                       "active_symbols": sorted(self.engines),
                       "last_event_ms": self.last_event_by_symbol.get(c.symbol or "", 0), "market_data": health}
                if eng:
                    msg["stats"] = eng.tape_stats()
                    msg["mark"] = eng.mark
                    msg["price"] = eng.price_block()
                    msg["book_state"] = eng.book.state.value
                    msg["book_error"] = eng.book_error
                    msg["book_error_kind"] = eng.book_error_kind
                    msg["last_agg_id"] = eng.store.last_agg_id
                c.push(msg)
