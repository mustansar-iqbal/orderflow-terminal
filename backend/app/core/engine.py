from __future__ import annotations

import asyncio
import random
import time
from collections import deque
from collections.abc import Callable

import structlog

from app.binance.rest import BinanceRest, UpstreamError
from app.config import settings
from app.core.confluence import ZoneEngine
from app.core.footprint import FootprintStore, Trade, level_of
from app.core.liquidations import detect_clusters
from app.core.sr_history import history_zones
from app.core.metrics import metrics
from app.core.orderbook import BookState, OrderBook
from app import persist

log = structlog.get_logger()
BOOK_RETRY_MIN_S, BOOK_RETRY_MAX_S = 0.5, 60.0  # depth-snapshot retry: first delay / exponential cap
BOOK_RETRY_RESTRICTED_MAX_S = 300.0  # cap while Binance answers HTTP 451 (eligibility block): retrying faster cannot help and only adds load


def book_backoff_delay(failures: int, restricted: bool = False, rand: Callable[[], float] = random.random) -> float:
    """Delay before the next depth-snapshot attempt after `failures` consecutive failures (>= 1): MIN * 2^(failures-1), capped, with
    equal jitter (uniform in [base/2, base]) so it never exceeds the cap and many symbols do not retry in lockstep."""
    cap = BOOK_RETRY_RESTRICTED_MAX_S if restricted else BOOK_RETRY_MAX_S
    base = min(cap, BOOK_RETRY_MIN_S * 2 ** min(max(failures, 1) - 1, 20))
    return base * (0.5 + 0.5 * rand())


class SymbolEngine:
    """All live state for one symbol. Trades arriving during backfill/recovery are buffered
    then applied in id order, so footprint is contiguous and duplicate-free."""

    def __init__(self, meta: dict, rest: BinanceRest):
        self.meta, self.rest = meta, rest
        self.symbol = meta["symbol"]
        self.tick = meta["tick_size"]
        self.store = FootprintStore(self.tick)
        self.book = OrderBook()
        self.ready = False  # live pipeline ready: WS trades are applied/broadcast. NOT proof that historical REST backfill succeeded (see backfill_ok)
        self.backfill_ok: bool | None = None  # None = not attempted yet, True = REST backfill completed, False = it failed (footprint holds live trades only)
        self.backfill_error = ""
        self.recovery_ok: bool | None = None  # outcome of the most recent post-reconnect REST gap recovery (None = none needed yet)
        self.recovery_error = ""
        self._buf: list[Trade] = []
        self._recovering = False
        self.last_price: float | None = None
        self.last_trade_ms = 0
        self.mark: dict | None = None
        self.last_trade_recv_ms = 0  # local receive time of the newest live aggTrade (price freshness is judged on this, never on REST backfill)
        self.bbo: dict | None = None  # best bid/ask from the bookTicker stream
        self.stages: dict[str, dict] = {}  # per-stream-type last exchange / local receive time + count: tells which stage of the pipeline is silent
        self.large: deque = deque(maxlen=200)
        self._tape: deque = deque()  # (ts, qty, is_buy) for last 60s
        self._prev_delta_rate = 0.0
        self.out_trades: list[list] = []  # drained by hub flush
        self.out_large: list[dict] = []
        self.gap_large = 0  # large trades found by the last reconnect recovery (reported to clients as "missed", not replayed)
        self.book_dirty = False
        self._book_task: asyncio.Task | None = None
        self.book_error = ""  # last depth-snapshot failure while unsynced; "" when healthy
        self.book_error_kind = ""  # classification of that failure (upstream_restricted, upstream_timeout, ..., snapshot_race); "" when healthy
        self.book_failures = 0  # consecutive failed snapshot attempts (drives the backoff); reset only by a successful sync
        self.book_retry_in_s = 0.0  # delay chosen for the next attempt (diagnostic)
        self._sr_task: asyncio.Task | None = None
        self.zones: ZoneEngine | None = None  # liquidity & S/R confluence (created on first trade price)

    # ---------- price pipeline ----------
    def touch(self, stage: str, exch_ms: int, recv_ms: int) -> None:
        st = self.stages.setdefault(stage, {"exch_ms": 0, "recv_ms": 0, "count": 0})
        st["exch_ms"], st["recv_ms"], st["count"] = exch_ms, recv_ms, st["count"] + 1

    def on_book_ticker(self, d: dict, recv_ms: int) -> None:
        self.bbo = {"bid": float(d["b"]), "bid_qty": float(d["B"]), "ask": float(d["a"]), "ask_qty": float(d["A"]), "ts": d.get("T") or d.get("E", 0)}
        self.touch("bookTicker", d.get("E", 0), recv_ms)

    def on_mark(self, d: dict, recv_ms: int) -> None:
        self.mark = {"mark": float(d["p"]), "index": float(d["i"]), "funding": float(d["r"]), "next_funding": d["T"], "ts": d["E"]}
        self.touch("markPrice", d["E"], recv_ms)

    def price_block(self) -> dict:
        """Everything the UI needs to show *which* price it displays and how fresh it is. `last` is the last executed aggTrade price."""
        return {"last": self.last_price, "last_trade_ms": self.last_trade_ms, "last_trade_recv_ms": self.last_trade_recv_ms,
                "mark": self.mark, "bbo": self.bbo, "tick": self.tick, "precision": self.meta["price_precision"], "source": "aggTrade",
                "stages": self.stages}

    # ---------- trades ----------
    def on_agg_trade(self, d: dict, recv_ms: int | None = None) -> None:
        self.touch("aggTrade", d.get("E", 0), recv_ms if recv_ms is not None else int(time.time() * 1000))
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
        self.last_trade_recv_ms = int(time.time() * 1000)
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
            self.backfill_ok, self.backfill_error = True, ""
        except Exception as e:  # footprint keeps only what was loaded + live trades; coverage reflects reality, and backfill_ok says it failed
            self.backfill_ok, self.backfill_error = False, str(e)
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
            self.recovery_ok, self.recovery_error = True, ""
        except Exception as e:
            self.recovery_ok, self.recovery_error = False, str(e)  # the hole may stay: never reported as recovered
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
        """Single retry loop (guarded by start_book_sync) until synced. Failures back off exponentially with jitter (book_backoff_delay),
        longer while Binance answers HTTP 451, and the count survives across loops so a flapping reconnect cannot reset the pace; only a
        successful sync resets it. While unsynced the book is never served (book_msg -> None). Live trades/marks are unaffected.
        The last error is exposed to the UI via `book_error` (cleared on success)."""
        while self.book.state is BookState.WAITING_SNAPSHOT:
            restricted = False
            try:
                snap = await self.rest.depth(self.symbol, 1000)
                if self.book.load_snapshot(snap):
                    attempts = self.book_failures + 1
                    self.book_dirty, self.book_error, self.book_error_kind = True, "", ""
                    self.book_failures, self.book_retry_in_s = 0, 0.0
                    log.info("book_synced", symbol=self.symbol, snapshot_id=snap["lastUpdateId"], attempts=attempts)
                    return
                self.book_error, self.book_error_kind = "snapshot older than buffered diffs, retrying", "snapshot_race"  # not an exchange failure
            except Exception as e:
                restricted = isinstance(e, UpstreamError) and e.restricted
                self.book_error = f"depth snapshot failed: {e}"
                self.book_error_kind = e.kind if isinstance(e, UpstreamError) else "error"
                log.warning("book_snapshot_failed", symbol=self.symbol, error=str(e), classification=self.book_error_kind, failures=self.book_failures + 1)
            self.book_failures += 1
            self.book_retry_in_s = book_backoff_delay(self.book_failures, restricted)
            await asyncio.sleep(self.book_retry_in_s)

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
            # additive: REST history/recovery health and the actual id holes (ready alone only means the live pipeline is running)
            "backfill_ok": self.backfill_ok, "recovery_ok": self.recovery_ok,
            "gap_ranges": [list(r) for r in self.store.gap_ranges], "missing_trades": self.store.missing_trades,
            # additive: per-gap trade-time window; `gap_windows_complete` False => older windows were evicted, so absence of a window proves nothing
            "gap_windows": self.store.gap_windows_view(), "gap_windows_complete": self.store.gap_windows_complete,
            "footprint": [{"t": c.start, "trades": c.trades, "ohlc": c.ohlc,
                           "levels": [[lvl, b, a] for lvl, (b, a) in sorted(c.levels.items())]} for c in candles],
            "large_trades": list(self.large)[-50:],
            "book": self.book_msg(), "mark": self.mark, "price": self.price_block(),
        }

    # ---------- liquidity & S/R confluence ----------
    async def refresh_history(self) -> None:
        """Closed candles only (the forming candle is dropped) -> non-repainting historical zones; plus volume profile."""
        if not metrics.rest.background_allowed():  # persistent HTTP 451: skip this periodic refresh (one bounded probe per 15 min gets through)
            log.info("sr_history_paused", symbol=self.symbol, reason="upstream_restricted")
            return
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
