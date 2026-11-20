"""Footprint aggregation from real executed aggregate trades.

Binance aggTrade `m` = buyer is maker. m=True -> the aggressor SOLD (hit the bid);
m=False -> the aggressor BOUGHT (lifted the ask). Delta = ask(aggressive buy) - bid(aggressive sell).
"""
from __future__ import annotations

from dataclasses import dataclass, field
from decimal import Decimal


@dataclass(slots=True)
class Trade:
    agg_id: int
    ts: int  # exchange trade time, ms
    price: float
    qty: float
    buyer_is_maker: bool

    @property
    def is_buy(self) -> bool:
        return not self.buyer_is_maker


def level_of(price: float, tick: float) -> int:
    """Integer tick index; Decimal avoids float drift (e.g. 0.1+0.2 style boundary errors)."""
    return int((Decimal(repr(price)) / Decimal(repr(tick))).to_integral_value(rounding="ROUND_FLOOR"))


@dataclass(slots=True)
class FootprintCandle:
    start: int  # ms
    levels: dict[int, list[float]] = field(default_factory=dict)  # level -> [bid_vol, ask_vol]
    trades: int = 0
    ohlc: list[float] | None = None  # [open, high, low, close] from executed trades

    def add(self, t: Trade, tick: float) -> None:
        cell = self.levels.setdefault(level_of(t.price, tick), [0.0, 0.0])
        cell[1 if t.is_buy else 0] += t.qty
        self.trades += 1
        if self.ohlc is None:
            self.ohlc = [t.price, t.price, t.price, t.price]
        else:
            self.ohlc[1] = max(self.ohlc[1], t.price)
            self.ohlc[2] = min(self.ohlc[2], t.price)
            self.ohlc[3] = t.price

    @property
    def bid(self) -> float:
        return sum(c[0] for c in self.levels.values())

    @property
    def ask(self) -> float:
        return sum(c[1] for c in self.levels.values())

    @property
    def delta(self) -> float:
        return self.ask - self.bid

    @property
    def volume(self) -> float:
        return self.ask + self.bid

    @property
    def poc_level(self) -> int | None:
        if not self.levels:
            return None
        return max(self.levels, key=lambda k: sum(self.levels[k]))

    def merge(self, other: "FootprintCandle") -> None:
        for lvl, (b, a) in other.levels.items():
            c = self.levels.setdefault(lvl, [0.0, 0.0])
            c[0] += b
            c[1] += a
        self.trades += other.trades
        if other.ohlc:  # callers merge in time order, so other's close is the latest
            if self.ohlc is None:
                self.ohlc = list(other.ohlc)
            else:
                self.ohlc[1] = max(self.ohlc[1], other.ohlc[1])
                self.ohlc[2] = min(self.ohlc[2], other.ohlc[2])
                self.ohlc[3] = other.ohlc[3]

    def regroup(self, factor: int) -> "FootprintCandle":
        out = FootprintCandle(self.start, trades=self.trades, ohlc=self.ohlc)
        for lvl, (b, a) in self.levels.items():
            c = out.levels.setdefault(lvl // factor, [0.0, 0.0])  # floor division keeps negatives correct
            c[0] += b
            c[1] += a
        return out


def interval_ms(interval: str) -> int:
    n, unit = int(interval[:-1]), interval[-1]
    return n * {"m": 60_000, "h": 3_600_000, "d": 86_400_000}[unit]


class FootprintStore:
    """Per-symbol 1-minute base footprint. Higher intervals are merges of base candles,
    so every interval is derived from the same executed trades (no separate approximation)."""

    BASE_MS = 60_000

    def __init__(self, tick: float, max_candles: int = 3000):
        self.tick = tick
        self.max_candles = max_candles
        self.candles: dict[int, FootprintCandle] = {}
        self.last_agg_id = 0
        self.coverage_start_ms: int | None = None  # first trade we actually hold
        self.duplicates = 0
        self.gaps = 0
        self.total_buy = 0.0
        self.total_sell = 0.0

    def add(self, t: Trade) -> bool:
        """Returns False for duplicate/out-of-order ids. Counts id gaps (missing aggTrades)."""
        if t.agg_id <= self.last_agg_id:
            self.duplicates += 1
            return False
        if self.last_agg_id and t.agg_id != self.last_agg_id + 1:
            self.gaps += 1
        self.last_agg_id = t.agg_id
        start = t.ts - t.ts % self.BASE_MS
        c = self.candles.get(start)
        if c is None:
            c = self.candles[start] = FootprintCandle(start)
            if len(self.candles) > self.max_candles:
                del self.candles[min(self.candles)]
        c.add(t, self.tick)
        if self.coverage_start_ms is None or t.ts < self.coverage_start_ms:
            self.coverage_start_ms = t.ts
        if t.is_buy:
            self.total_buy += t.qty
        else:
            self.total_sell += t.qty
        return True

    def aggregate(self, interval: str, group: int = 1, limit: int = 200) -> list[FootprintCandle]:
        ms = interval_ms(interval)
        out: dict[int, FootprintCandle] = {}
        for start in sorted(self.candles):
            b = start - start % ms
            out.setdefault(b, FootprintCandle(b)).merge(self.candles[start])
        res = [c.regroup(group) if group > 1 else c for _, c in sorted(out.items())]
        return res[-limit:]
