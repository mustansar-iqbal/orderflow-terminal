"""Explicitly triggered snapshot collection. One call = one bounded set of read-only GETs against the terminal backend:
1 health + 7 klines + 7 footprint + 1 liquidations. No loop, no background task, no model call.

Failure isolation: every source is fetched and parsed independently; a failure marks only that source unavailable (with a reason) and
never turns into zeros or a substitute source. If the backend itself is unreachable, remaining requests are skipped so a
collection is bounded in time.
"""
from __future__ import annotations

import logging
import time
import uuid
from collections.abc import Callable
from typing import Any

from orderflow_ai.config import Settings
from orderflow_ai.parsers import ShapeError, datum, no_datum, parse_candles, parse_footprint, parse_liquidations, parse_order_book
from orderflow_ai.schemas import INTERVAL_MS
from orderflow_ai.snapshot import (CandleSeries, FeedStatus, FootprintSeries, Funding, LiquidationBlock, MarketContext, MarketSnapshot, OrderBook,
                                   SourceStatus, TimeframeData, ms_to_utc)
from orderflow_ai.terminal_client import Fetched, SourceError, TerminalClient

log = logging.getLogger("orderflow_ai.collector")
SYMBOL = "BTCUSDT"
TIMEFRAMES = tuple(INTERVAL_MS)  # 1m, 2m, 3m, 5m, 15m, 1h, 4h
LIVE_DECISION_TOLERANCE_MS = 5_000  # live-only data can only be point-in-time for a decision that is (about) now
DOWN_KINDS = ("timeout", "unreachable")


class _Run:
    """Per-collection bookkeeping: source statuses, errors, and the backend-down circuit breaker."""

    def __init__(self, client: TerminalClient) -> None:
        self.client, self.sources, self.errors, self.down = client, [], [], False

    def fetch(self, name: str, path: str, parse: Callable[[Any, int], Any], **params: Any) -> tuple[Any, Fetched | None, str | None]:
        """-> (parsed, fetched, failure_reason). Exactly one of parsed/failure_reason is meaningful."""
        if self.down:
            reason = "skipped: terminal backend was unreachable earlier in this collection"
            self.sources.append(SourceStatus(name=name, endpoint=path, available=False, reason=reason, attempts=0))
            return None, None, reason
        kind = status = latency = up_status = None
        attempts = 0
        try:
            f = self.client.get(path, **params)
            attempts, latency = f.attempts, f.latency_ms
            try:
                parsed = parse(f.payload, f.retrieved_ms)
            except ShapeError as e:
                raise SourceError("invalid_response", str(e), attempts=attempts, latency_ms=latency) from None
            self.sources.append(SourceStatus(name=name, endpoint=path, available=True, attempts=attempts, latency_ms=latency, retrieved_at=ms_to_utc(f.retrieved_ms)))
            return parsed, f, None
        except SourceError as e:
            kind, status, attempts, latency, reason, up_status = e.kind, e.http_status, e.attempts, e.latency_ms, str(e), e.upstream_status
        self.down = self.down or kind in DOWN_KINDS
        self.sources.append(SourceStatus(name=name, endpoint=path, available=False, reason=reason, error_kind=kind, http_status=status, upstream_status=up_status, attempts=attempts, latency_ms=latency))
        self.errors.append(f"{name}: {reason}")
        return None, None, reason


def _unavailable_context(reason: str, lookback: int) -> MarketContext:
    d = no_datum(reason)
    return MarketContext(feed=FeedStatus(available=False, reason="health source unavailable"), last_price=d, mark_price=d, index_price=d, best_bid=d, best_bid_qty=d,
                         best_ask=d, best_ask_qty=d, funding=Funding(rate=d), order_book=OrderBook(available=False, reason=reason),
                         liquidations=LiquidationBlock(available=False, reason=reason, lookback_minutes=lookback))


def build_context(live: tuple[Any, int] | None, live_reason: str, feed: FeedStatus, liq: LiquidationBlock, lookback: int) -> MarketContext:
    """Live-only values come exclusively from the terminal's /api/footprint payload (price / mark / bbo / book). Latest value only."""
    if live is None:
        ctx = _unavailable_context(live_reason, lookback)
        return ctx.model_copy(update={"feed": feed, "liquidations": liq})
    payload, ret = live
    price = payload.get("price") if isinstance(payload.get("price"), dict) else {}
    mark = price.get("mark") if isinstance(price.get("mark"), dict) else {}
    bbo = price.get("bbo") if isinstance(price.get("bbo"), dict) else {}
    nxt = mark.get("next_funding")
    return MarketContext(
        feed=feed, liquidations=liq, order_book=parse_order_book(payload.get("book"), ret),
        last_price=datum(price.get("last"), price.get("last_trade_ms"), ret, "last price"),
        mark_price=datum(mark.get("mark"), mark.get("ts"), ret, "mark price"), index_price=datum(mark.get("index"), mark.get("ts"), ret, "index price"),
        best_bid=datum(bbo.get("bid"), bbo.get("ts"), ret, "best bid"), best_bid_qty=datum(bbo.get("bid_qty"), bbo.get("ts"), ret, "best bid qty"),
        best_ask=datum(bbo.get("ask"), bbo.get("ts"), ret, "best ask"), best_ask_qty=datum(bbo.get("ask_qty"), bbo.get("ts"), ret, "best ask qty"),
        funding=Funding(rate=datum(mark.get("funding"), mark.get("ts"), ret, "funding rate (latest only)"),
                        next_funding_time=ms_to_utc(nxt) if isinstance(nxt, int) and not isinstance(nxt, bool) and nxt > 0 else None))


def _parse_feed(payload: Any, _ret: int) -> FeedStatus:
    if not isinstance(payload, dict) or not isinstance(payload.get("feed_ok"), bool) or not isinstance(payload.get("active_symbols"), list):
        raise ShapeError("health: expected {feed_ok: bool, active_symbols: [...]}")
    age = payload.get("last_event_age_s")
    md = payload.get("market_data")
    mstatus = md.get("status") if isinstance(md, dict) and md.get("status") in ("HEALTHY", "DEGRADED", "DISCONNECTED") else None  # absent/unknown -> None, never assumed healthy
    return FeedStatus(available=True, feed_ok=payload["feed_ok"], market_data_status=mstatus,
                      last_event_age_s=float(age) if isinstance(age, (int, float)) and not isinstance(age, bool) else None)


def collect_snapshot(client: TerminalClient, settings: Settings, *, decision_ms: int | None = None,
                     clock_ms: Callable[[], int] = lambda: int(time.time() * 1000)) -> MarketSnapshot:
    started = clock_ms()
    decision = started if decision_ms is None else decision_ms
    if decision > started:
        raise ValueError("decision_ms cannot be in the future")
    run, warnings, lookback = _Run(client), [], settings.liquidation_lookback_minutes
    live_allowed = started - decision <= LIVE_DECISION_TOLERANCE_MS

    feed, _, why = run.fetch("health", "/api/health", _parse_feed)
    feed = feed or FeedStatus(available=False, reason=why)
    if feed.available and feed.feed_ok is False:
        warnings.append("terminal reports its upstream feed is not healthy (feed_ok=false): live data may be stale")
    if feed.available and feed.market_data_status in ("DEGRADED", "DISCONNECTED"):
        warnings.append(f"terminal market data is {feed.market_data_status}: feed_ok only covers the WebSocket; REST-fed data (order book, candles, backfill) may be unavailable or incomplete")

    tfs, live, live_reason = [], None, "footprint source unavailable: live context cannot be obtained and no substitute source is used"
    for tf in TIMEFRAMES:
        n = settings.candle_limit
        cs, _, why = run.fetch(f"klines:{tf}", "/api/klines", lambda p, r, tf=tf, n=n: parse_candles(p, tf, decision, r, n), symbol=SYMBOL, interval=tf, limit=n + 1)
        cs = cs or CandleSeries(timeframe=tf, available=False, reason=why, requested=n)
        kv = {int(k.open_time.timestamp() * 1000): k.volume for k in cs.candles}  # cross-check source: confirmed klines only
        fp, f, why = run.fetch(f"footprint:{tf}", "/api/footprint", lambda p, r, tf=tf, kv=kv: parse_footprint(p, tf, decision, settings.footprint_limit, kv),
                               symbol=SYMBOL, interval=tf, group=1, limit=settings.footprint_limit)
        if fp is None:
            fp = FootprintSeries(timeframe=tf, available=False, reason=why)
            if "not found" in (why or ""):
                live_reason = "symbol not active in the terminal (footprint 404): live context unavailable and no substitute source is used"
        elif live is None and isinstance(f.payload, dict):
            live = (f.payload, f.retrieved_ms)
        tfs.append(TimeframeData(timeframe=tf, candles=cs, footprint=fp))

    liq, _, why = run.fetch("liquidations", "/api/liquidations", lambda p, r: parse_liquidations(p, SYMBOL, decision, lookback))
    liq = liq or LiquidationBlock(available=False, reason=why, lookback_minutes=lookback)
    if not live_allowed:
        live = None
        live_reason = "decision_time is in the past: live-only data cannot be point-in-time"
        warnings.append(live_reason)
    ctx = build_context(live, live_reason, feed, liq, lookback)

    done = clock_ms()
    snap = MarketSnapshot(snapshot_id=f"snap_{uuid.uuid4().hex}", symbol=SYMBOL, decision_time=ms_to_utc(decision), collection_started=ms_to_utc(started),
                          collection_completed=ms_to_utc(max(done, started)), timeframes=tuple(tfs), context=ctx, sources=tuple(run.sources),
                          warnings=tuple(warnings), errors=tuple(run.errors))
    log.info("snapshot_collected id=%s sources_ok=%d sources_failed=%d duration_ms=%d", snap.snapshot_id, sum(s.available for s in run.sources),
             sum(not s.available for s in run.sources), done - started)
    return snap
