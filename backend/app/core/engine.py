from __future__ import annotations

import asyncio
import time
from collections import deque

import structlog

from app.binance.rest import BinanceRest
from app.config import settings
from app.core.confluence import ZoneEngine
from app.core.footprint import FootprintStore, Trade, level_of
from app.core.liquidations import detect_clusters
from app.core.sr_history import history_zones
from app.core.metrics import metrics
from app.core.orderbook import BookState, OrderBook
from app import persist

log = structlog.get_logger()
BOOK_RETRY_MIN_S, BOOK_RETRY_MAX_S = 0.5, 5.0  # depth-snapshot retry backoff step / cap


class SymbolEngine:
    """All live state for one symbol. Trades arriving during backfill/recovery are buffered
    then applied in id order, so footprint is contiguous and duplicate-free."""

    def __init__(self, meta: dict, rest: BinanceRest):
        self.meta, self.rest = meta, rest
        self.symbol = meta["symbol"]
        self.tick = meta["tick_size"]
        self.store = FootprintStore(self.tick)
        self.book = OrderBook()
        self.ready = False  # footprint backfill complete
        self._buf: list[Trade] = []
        self._recovering = False
        self.last_price: float | None = None
        self.last_trade_ms = 0
        self.mark: dict | None = None
        self.large: deque = deque(maxlen=200)
        self._tape: deque = deque()  # (ts, qty, is_buy) for last 60s
        self._prev_delta_rate = 0.0
        self.out_trades: list[list] = []  # drained by hub flush
        self.out_large: list[dict] = []
        self.gap_large = 0  # large trades found by the last reconnect recovery (reported to clients as "missed", not replayed)
        self.book_dirty = False
        self._book_task: asyncio.Task | None = None
        self.book_error = ""  # last depth-snapshot failure while unsynced; "" when healthy
        self._sr_task: asyncio.Task | None = None
        self.zones: ZoneEngine | None = None  # liquidity & S/R confluence (created on first trade price)

    # ---------- trades ----------
    def on_agg_trade(self, d: dict) -> None:
        t = Trade(d["a"], d["T"], float(d["p"]), float(d["q"]), bool(d["m"]))
        metrics.trades_in += 1
        if not self.ready or self._recovering:
            self._buf.append(t)
            if len(self._buf) > 200_000:
                self._buf.pop(0)
                metrics.dropped += 1
            return
        self._apply(t)

    def _feed_flow(self, t: Trade) -> None:
        if self.zones is None:
            self.zones = ZoneEngine(self.tick, t.price, large_trade_usd=settings.sr_large_trade_usd, liq_ref_usd=settings.sr_liq_ref_usd)
        self.zones.flow.add(t.ts, t.price, t.qty, t.is_buy)

    def _apply(self, t: Trade) -> None:
        before_gaps = self.store.gaps
        if not self.store.add(t):
            metrics.duplicates += 1
            return
        metrics.gaps += self.store.gaps - before_gaps
        metrics.events_processed += 1
        if persist.writer:
            persist.writer.add(self.symbol, t)
        self.last_price, self.last_trade_ms = t.price, t.ts
        self._feed_flow(t)
        self._tape.append((t.ts, t.qty, t.is_buy))
        self.out_trades.append([t.agg_id, t.ts, t.price, t.qty, int(t.buyer_is_maker), level_of(t.price, self.tick)])
        if t.price * t.qty >= settings.large_trade_usd:
            # kind: only real executions (WS aggTrade) are ever emitted here; the UI's live-only feed rejects anything else
            ev = {"id": t.agg_id, "ts": t.ts, "price": t.price, "qty": t.qty, "side": "buy" if t.is_buy else "sell",
                  "usd": round(t.price * t.qty), "kind": "executed"}
            self.large.append(ev)
            self.out_large.append(ev)

    async def backfill(self) -> None:
        """Seed from REST aggTrades: start N trades before the newest id and page forward to now."""
        try:
            latest = (await self.rest.agg_trades(self.symbol))[-1]["a"]
            from_id = max(0, latest - settings.footprint_backfill_trades)
            await self._page_from(from_id)
        except Exception as e:  # footprint stays empty but live stream continues; coverage reflects reality
            log.error("backfill_failed", symbol=self.symbol, error=str(e))
            metrics.last_error = f"backfill {self.symbol}: {e}"
        self._drain_buffer()
        self.ready = True
        log.info("backfill_done", symbol=self.symbol, last_id=self.store.last_agg_id,
                 coverage_start=self.store.coverage_start_ms)

    async def _page_from(self, from_id: int) -> None:
        while True:
            page = await self.rest.agg_trades(self.symbol, fromId=from_id)
            for d in page:
                self._apply_backfill(Trade(d["a"], d["T"], float(d["p"]), float(d["q"]), bool(d["m"])))
            if len(page) < 1000:
                return
            from_id = page[-1]["a"] + 1

    def _apply_backfill(self, t: Trade) -> None:
        # History is stored but not re-broadcast to clients (they get it via /api/snapshot).
        if self.store.add(t):
            self.last_price, self.last_trade_ms = t.price, t.ts
            self._feed_flow(t)
            if self._recovering and t.price * t.qty >= settings.large_trade_usd:
                self.gap_large += 1  # large trade executed during an upstream outage: never replayed to live feeds, only counted

    def _drain_buffer(self) -> None:
        buf, self._buf = sorted(self._buf, key=lambda x: x.agg_id), []
        for t in buf:
            if t.agg_id > self.store.last_agg_id:  # ids <= last were already loaded via REST: expected overlap, not a stream dup
                self._apply(t)

    async def recover(self) -> int:
        """After an upstream reconnect: fill the hole [last_id+1, now] from REST, then replay buffer.
        Returns how many large trades the outage hid; REST-recovered trades feed the footprint but never the live large-trade feed."""
        if not self.ready:
            return 0
        self.gap_large = 0
        self._recovering = True
        try:
            if self.store.last_agg_id:
                await self._page_from(self.store.last_agg_id + 1)
        except Exception as e:
            log.error("recover_failed", symbol=self.symbol, error=str(e))
            metrics.last_error = f"recover {self.symbol}: {e}"
        finally:
            self._recovering = False
            self._drain_buffer()
        return self.gap_large

    # ---------- order book ----------
    def on_depth(self, d: dict) -> None:
        ok = self.book.on_diff(d)
        self.book_dirty = True
        if not ok or self.book.state is BookState.WAITING_SNAPSHOT:
            self.start_book_sync()  # no-op while a sync task is already running; restarts one after reset()/gap/earlier give-up

    def start_book_sync(self) -> None:
        if self._book_task is None or self._book_task.done():
            self._book_task = asyncio.create_task(self._sync_book())

    async def _sync_book(self) -> None:
        """Retries until synced (capped backoff) instead of giving up: a transient 429/timeout must never leave the book waiting forever.
        The last error is exposed to the UI via `book_error` (cleared on success)."""
        attempt = 0
        while self.book.state is BookState.WAITING_SNAPSHOT:
            try:
                snap = await self.rest.depth(self.symbol, 1000)
                if self.book.load_snapshot(snap):
                    self.book_dirty, self.book_error = True, ""
                    log.info("book_synced", symbol=self.symbol, snapshot_id=snap["lastUpdateId"], attempts=attempt + 1)
                    return
                self.book_error = "snapshot older than buffered diffs, retrying"  # not a failure of the exchange, just a race: retry quickly
            except Exception as e:
                self.book_error = f"depth snapshot failed: {e}"
                log.warning("book_snapshot_failed", symbol=self.symbol, error=str(e), attempt=attempt + 1)
            attempt += 1
            await asyncio.sleep(min(BOOK_RETRY_MAX_S, BOOK_RETRY_MIN_S * attempt))

    def book_msg(self) -> dict | None:
        if self.book.state is not BookState.SYNCED:
            return None
        bids, asks = self.book.top(settings.book_depth_levels)
        if not bids or not asks:
            return None
        return {"bids": bids, "asks": asks, "spread": round(asks[0][0] - bids[0][0], self.meta["price_precision"]),
                "imbalance": self.book.imbalance(10), "u": self.book.last_u, "resyncs": self.book.resyncs, "gaps": self.book.gaps,
                "dups": self.book.duplicates, "ts": self.book.last_update_ms, "tick": self.tick}

    # ---------- derived stats ----------
    def tape_stats(self) -> dict:
        now = int(time.time() * 1000)
        while self._tape and self._tape[0][0] < now - 60_000:
            self._tape.popleft()
        w = 5_000
        recent = [x for x in self._tape if x[0] >= now - w]
        buy = sum(q for _, q, b in recent if b)
        sell = sum(q for _, q, b in recent if not b)
        rate = (buy - sell) / (w / 1000)
        accel = (rate - self._prev_delta_rate)
        self._prev_delta_rate = rate
        return {"trades_per_s": len(recent) / (w / 1000), "vol_per_s": (buy + sell) / (w / 1000),
                "buy_per_s": buy / (w / 1000), "sell_per_s": sell / (w / 1000),
                "delta_per_s": rate, "delta_accel": accel, "window_s": w / 1000}

    def snapshot(self, interval: str, group: int, limit: int) -> dict:
        prec = self.meta["price_precision"]
        candles = self.store.aggregate(interval, group, limit)
        return {
            "symbol": self.symbol, "tick": self.tick, "group": group, "price_precision": prec,
            "last_agg_id": self.store.last_agg_id, "coverage_start_ms": self.store.coverage_start_ms,
            "ready": self.ready, "duplicates": self.store.duplicates, "gaps": self.store.gaps,
            "footprint": [{"t": c.start, "trades": c.trades, "ohlc": c.ohlc,
                           "levels": [[lvl, b, a] for lvl, (b, a) in sorted(c.levels.items())]} for c in candles],
            "large_trades": list(self.large)[-50:],
            "book": self.book_msg(), "mark": self.mark,
        }

    # ---------- liquidity & S/R confluence ----------
    async def refresh_history(self) -> None:
        """Closed candles only (the forming candle is dropped) -> non-repainting historical zones; plus volume profile."""
        try:
            kl = (await self.rest.klines(self.symbol, settings.sr_history_interval, 500))[:-1]
            if self.zones:
                self.zones.set_history(history_zones(kl), int(time.time() * 1000))
        except Exception as e:  # history stays unavailable (excluded from scores) instead of fabricated
            log.warning("sr_history_failed", symbol=self.symbol, error=str(e))

    def refresh_profile(self, now: int) -> None:
        """Volume by price from executed trades we hold (last 4h of 1m footprint candles). Bounded work."""
        if not self.zones or self.store.coverage_start_ms is None:
            return
        levels: dict[int, float] = {}
        for start in sorted(self.store.candles)[-240:]:
            for lvl, (b, a) in self.store.candles[start].levels.items():
                levels[lvl] = levels.get(lvl, 0.0) + b + a
        self.zones.set_profile(levels, min(4 * 3_600_000, now - self.store.coverage_start_ms))

    def sr_tick(self, now: int, liq_events: list[dict], liq_up: bool) -> dict | None:
        z = self.zones
        if z is None or self.last_price is None:
            return None
        z.flow.mark_price(now, self.last_price)
        bids, asks = self.book.top(100_000)  # whole local book (REST snapshot depth + live diffs), not just the UI slice
        synced = self.book.state is BookState.SYNCED and bool(bids and asks)
        book_age = now - self.book.last_update_ms
        if synced and book_age <= 15_000:
            z.book.sample(bids, asks, now)
        trade_age = now - self.last_trade_ms
        health = {
            "book": (synced and book_age <= 15_000, "L2 book synced" if synced and book_age <= 15_000 else "book not synced / stale"),
            "trades": (z.flow.seen >= 100 and trade_age <= 120_000, "aggTrades flowing" if trade_age <= 120_000 else "no recent trades"),
            "liq": (liq_up, "forceOrder stream connected (observed, incomplete)" if liq_up else "forceOrder stream down"),
        }
        events = [e for e in liq_events if e["symbol"] == self.symbol and now - e["ts"] <= 4 * 3_600_000]
        return z.compute(now, self.last_price, events, detect_clusters(events), health, self.symbol)
