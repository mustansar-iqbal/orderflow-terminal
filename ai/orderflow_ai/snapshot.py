"""Immutable market snapshot: the single object every future agent receives for one analysis run.

Immutability: all models are frozen and every collection is a tuple (no mutable list/dict inside).
Time: every timestamp is a timezone-aware UTC datetime (naive or non-UTC values are rejected).
Missing data: `value=None` + `available=False` + `reason` (never 0). Stale live data is also unavailable (`stale=True`).
Point-in-time: the model itself rejects any confirmed candle that was not closed at `decision_time`.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Annotated, Literal

from pydantic import AfterValidator, Field, model_validator

from orderflow_ai.schemas import INTERVAL_MS, Num, PosNum, Strict, Timeframe

# Schema history. "2" (Phase 2.1): `FootprintCandle.fully_covered` changed meaning (it was `open >= coverage_start`; it is now True only for
# coverage == "verified") and `coverage`, `coverage_reason`, `footprint_volume`, `kline_volume`, `volume_check` were added (required for
# new snapshots' consistency checks). Compatibility: `schema_version` is a Literal, so a stored v1 snapshot is REJECTED by MarketSnapshot
# validation rather than silently read as v2 (its `fully_covered=True` must not be trusted). Snapshots are in-memory only (no persistence yet);
# any future reader of v1 data needs an explicit migration that treats every v1 footprint candle as coverage="unverified".
SCHEMA_VERSION = "2"
EXCHANGE = "BINANCE_USDM_FUTURES"


def _require_utc(v: datetime) -> datetime:
    if v.tzinfo is None or v.utcoffset() != timedelta(0):
        raise ValueError("timestamp must be timezone-aware UTC")
    return v


UTC = Annotated[datetime, AfterValidator(_require_utc)]
NonNeg = Annotated[float, Field(ge=0, allow_inf_nan=False)]
Coverage = Literal["verified", "incomplete", "unverified"]  # complete & proven / known loss / cannot be established
VolumeCheck = Literal["consistent", "footprint_lower", "footprint_higher", "kline_missing"]


def ms_to_utc(ms: int) -> datetime:
    return datetime.fromtimestamp(ms / 1000, tz=timezone.utc)


def _explicit_missing(available: bool, reason: str | None, has_value: bool) -> None:
    if available and (reason or not has_value):
        raise ValueError("an available item needs a value and no missing-reason")
    if not available and (has_value or not reason):
        raise ValueError("an unavailable item must have no value and an explicit reason")


# ---------- provenance ----------
class SourceStatus(Strict):
    """One terminal API request (path only: the backend URL is never recorded)."""
    name: str
    endpoint: str
    available: bool
    reason: str | None = None
    # Additive (schema stays "2"): the five `upstream_*` kinds are set when the terminal backend answered 502 for a failed Binance REST call;
    # `http_status` stays the BACKEND's status, `upstream_status` is Binance's (e.g. 451), None for timeout/connection failures.
    error_kind: Literal["timeout", "unreachable", "not_found", "rate_limited", "http_error", "invalid_response",
                        "upstream_restricted", "upstream_rate_limited", "upstream_timeout", "upstream_unreachable", "upstream_http_error"] | None = None
    http_status: int | None = None
    upstream_status: int | None = None
    attempts: int = Field(ge=0)
    latency_ms: int | None = Field(default=None, ge=0)
    retrieved_at: UTC | None = None


# ---------- confirmed candles ----------
class Candle(Strict):
    """A CLOSED candle: close_time = open_time + timeframe (exclusive end)."""
    open_time: UTC
    close_time: UTC
    open: PosNum
    high: PosNum
    low: PosNum
    close: PosNum
    volume: NonNeg
    taker_buy_base_volume: NonNeg

    @model_validator(mode="after")
    def _ohlc(self) -> Candle:
        if not (self.high >= max(self.open, self.close, self.low) and self.low <= min(self.open, self.close, self.high)):
            raise ValueError("inconsistent OHLC")
        return self


class ProvisionalCandle(Candle):
    """The still-forming candle. Live price context only: NEVER part of `CandleSeries.candles`."""
    is_provisional: Literal[True] = True
    as_of: UTC


class TimeRange(Strict):
    start: UTC  # first missing open time
    end: UTC  # close of the last missing candle
    missing_count: int = Field(ge=1)


class CandleSeries(Strict):
    timeframe: Timeframe
    available: bool
    reason: str | None = None
    candles: tuple[Candle, ...] = ()
    requested: int = Field(ge=0)
    coverage_start: UTC | None = None  # open of the first confirmed candle
    coverage_end: UTC | None = None  # close of the last confirmed candle
    complete: bool = False  # True only if: no interior gap, not stale, and the full requested history exists
    stale: bool = False  # newest expected closed candle is missing
    missing_intervals: tuple[TimeRange, ...] = ()
    excluded_forming: int = Field(default=0, ge=0)
    excluded_future: int = Field(default=0, ge=0)
    excluded_invalid: int = Field(default=0, ge=0)
    provisional: ProvisionalCandle | None = None
    warnings: tuple[str, ...] = ()

    @model_validator(mode="after")
    def _consistent(self) -> CandleSeries:
        if not self.available and (self.candles or not self.reason or self.complete):
            raise ValueError("unavailable candle series: no candles, explicit reason, never complete")
        step = timedelta(milliseconds=INTERVAL_MS[self.timeframe])
        for a, b in zip(self.candles, self.candles[1:]):
            if b.open_time <= a.open_time:
                raise ValueError("candles must be strictly ascending")
        if any(c.close_time - c.open_time != step for c in self.candles):
            raise ValueError("candle length does not match timeframe")
        return self


# ---------- footprint ----------
class FootprintLevel(Strict):
    price: PosNum  # tick_index * tick
    bid_volume: NonNeg  # aggressive SELL volume (terminal: trades with buyer_is_maker)
    ask_volume: NonNeg  # aggressive BUY volume


class FootprintCandle(Strict):
    open_time: UTC
    close_time: UTC
    trades: int = Field(ge=0)
    ohlc_from_trades: tuple[Num, Num, Num, Num] | None  # [open, high, low, close] of executed trades
    levels: tuple[FootprintLevel, ...]
    # Coverage is three-valued. `fully_covered` is kept for compatibility and is True ONLY for coverage == "verified"; False means
    # EITHER "incomplete" (known loss) OR "unverified" (cannot be proven): read `coverage` / `coverage_reason`, never infer from the bool.
    # (Before Phase 2.1 it was only `open >= coverage_start`, which live data showed does not exclude internal holes.)
    fully_covered: bool
    coverage: Coverage = "unverified"
    coverage_reason: str = "coverage not assessed"
    footprint_volume: NonNeg = 0.0  # sum of level volumes exactly as the terminal sent them (raw, never scaled or repaired)
    kline_volume: NonNeg | None = None  # volume of the matching confirmed kline, if any
    volume_check: VolumeCheck = "kline_missing"  # a veto signal only: "consistent" never proves completeness

    @model_validator(mode="after")
    def _coverage_consistent(self) -> FootprintCandle:
        if self.fully_covered != (self.coverage == "verified"):
            raise ValueError("fully_covered must be True exactly when coverage == 'verified'")
        if self.coverage == "verified" and self.volume_check != "consistent":
            raise ValueError("verified coverage requires a consistent kline volume cross-check")
        return self


class FootprintSeries(Strict):
    timeframe: Timeframe
    available: bool
    reason: str | None = None
    candles: tuple[FootprintCandle, ...] = ()
    tick: PosNum | None = None
    backend_coverage_start: UTC | None = None  # first trade the terminal holds (live window only; not historical)
    partial: bool = True
    missing_intervals: tuple[TimeRange, ...] = ()  # inside coverage: no candle (no trades, or a data gap: indistinguishable)
    id_gaps: int | None = Field(default=None, ge=0)  # terminal-reported aggTrade id gaps (whole session, not per candle)
    warnings: tuple[str, ...] = ()

    @model_validator(mode="after")
    def _consistent(self) -> FootprintSeries:
        if not self.available and (self.candles or not self.reason):
            raise ValueError("unavailable footprint: no candles and an explicit reason")
        if not self.partial and (not self.available or self.missing_intervals or self.id_gaps != 0 or any(c.coverage != "verified" for c in self.candles)):
            raise ValueError("series may be partial=False only if every candle is verified, no bucket is missing and the terminal reports 0 id gaps")
        return self


# ---------- live context (latest value only, never historical) ----------
class Datum(Strict):
    value: Num | None
    available: bool
    stale: bool = False
    reason: str | None = None
    source_time: UTC | None = None
    retrieved_at: UTC | None = None
    age_ms: int | None = Field(default=None, ge=0)

    @model_validator(mode="after")
    def _missing(self) -> Datum:
        _explicit_missing(self.available, self.reason, self.value is not None)
        return self


class OrderBook(Strict):
    live_only: Literal[True] = True
    historical_available: Literal[False] = False  # the terminal keeps no historical L2
    available: bool
    reason: str | None = None
    stale: bool = False
    bids: tuple[tuple[PosNum, PosNum], ...] = ()  # (price, qty), best first
    asks: tuple[tuple[PosNum, PosNum], ...] = ()
    spread: float | None = None
    imbalance_top10: float | None = None  # terminal-computed (bid-ask)/(bid+ask) over 10 levels
    source_time: UTC | None = None  # terminal-local time of the last book update
    retrieved_at: UTC | None = None
    age_ms: int | None = Field(default=None, ge=0)

    @model_validator(mode="after")
    def _missing(self) -> OrderBook:
        _explicit_missing(self.available, self.reason, bool(self.bids and self.asks))
        return self


class Funding(Strict):
    scope: Literal["latest_only"] = "latest_only"
    historical_available: Literal[False] = False
    rate: Datum
    next_funding_time: UTC | None = None


class Liquidation(Strict):
    time: UTC
    side: Literal["LONG", "SHORT"]  # position that was force-closed
    price: PosNum
    quantity: PosNum
    usd: PosNum


class LiquidationBlock(Strict):
    observed_only: Literal[True] = True  # Binance sends at most 1 snapshot per symbol per second; not a complete record
    memory_only: Literal[True] = True  # lost on every terminal restart
    available: bool
    reason: str | None = None
    events: tuple[Liquidation, ...] = ()
    lookback_minutes: int = Field(gt=0)
    observation_start: UTC | None = None  # unknown: the terminal does not expose when observation began
    stored_count: int | None = Field(default=None, ge=0)
    buffer_full: bool | None = None  # True: oldest events were already evicted
    last_event_time: UTC | None = None
    limitations: tuple[str, ...] = ()

    @model_validator(mode="after")
    def _missing(self) -> LiquidationBlock:
        if not self.available and (self.events or not self.reason):
            raise ValueError("unavailable liquidations: no events and an explicit reason")
        return self


class FeedStatus(Strict):
    available: bool
    reason: str | None = None
    feed_ok: bool | None = None  # terminal-reported: upstream connected AND events fresh
    last_event_age_s: float | None = None
    market_data_status: Literal["HEALTHY", "DEGRADED", "DISCONNECTED"] | None = None  # terminal-reported overall status (None = older backend that does not report it)


class MarketContext(Strict):
    feed: FeedStatus
    last_price: Datum  # last executed aggTrade
    mark_price: Datum
    index_price: Datum
    best_bid: Datum
    best_bid_qty: Datum
    best_ask: Datum
    best_ask_qty: Datum
    funding: Funding
    order_book: OrderBook
    liquidations: LiquidationBlock


# ---------- snapshot ----------
class TimeframeData(Strict):
    timeframe: Timeframe
    candles: CandleSeries
    footprint: FootprintSeries


class MarketSnapshot(Strict):
    snapshot_id: str
    schema_version: Literal["2"] = SCHEMA_VERSION
    symbol: Literal["BTCUSDT"]
    exchange: Literal["BINANCE_USDM_FUTURES"] = EXCHANGE
    decision_time: UTC
    collection_started: UTC
    collection_completed: UTC
    timeframes: tuple[TimeframeData, ...]
    context: MarketContext
    sources: tuple[SourceStatus, ...]
    warnings: tuple[str, ...] = ()
    errors: tuple[str, ...] = ()

    @model_validator(mode="after")
    def _point_in_time(self) -> MarketSnapshot:
        if not self.decision_time <= self.collection_started <= self.collection_completed:
            raise ValueError("require decision_time <= collection_started <= collection_completed")
        if len({t.timeframe for t in self.timeframes}) != len(self.timeframes):
            raise ValueError("duplicate timeframe")
        for t in self.timeframes:
            if t.candles.timeframe != t.timeframe or t.footprint.timeframe != t.timeframe:
                raise ValueError("timeframe mismatch")
            for c in (*t.candles.candles, *t.footprint.candles):
                if c.close_time > self.decision_time:
                    raise ValueError("look-ahead: a confirmed candle was not closed at decision_time")
        return self
