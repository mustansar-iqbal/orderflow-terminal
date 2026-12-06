"""Shared value types for the strategy tester. Pure data: no I/O, no strategy or execution logic."""
from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Literal, NamedTuple

Side = Literal["long", "short"]
TF_MS = {"1m": 60_000, "3m": 180_000, "5m": 300_000, "15m": 900_000, "30m": 1_800_000, "1h": 3_600_000, "4h": 14_400_000, "1d": 86_400_000}


class Candle(NamedTuple):
    t: int  # open time, ms
    o: float
    h: float
    l: float
    c: float
    v: float


@dataclass(slots=True)
class Config:
    """Execution assumptions shared by every strategy in a run/comparison. Percent fields are in percent (0.05 = 0.05%)."""
    initial_capital: float = 1000.0
    risk_pct: float = 0.5  # of current equity, risked between entry and stop
    commission_pct: float = 0.05  # per side, on notional
    slippage_ticks: float = 2.0  # adverse, applied to market entries and stop/liquidation exits
    tick_size: float = 0.1
    qty_step: float = 0.001
    min_notional: float = 100.0
    leverage: float = 10.0
    max_exposure_pct: float = 100.0  # open notional cap, % of equity * leverage
    maint_margin_pct: float = 0.4  # liquidation threshold (isolated), % of notional
    reload_capital: float = 0.0  # after a blow-up (balance too small for a minimum position): 0 = stop trading, >0 = deposit this amount and continue
    max_concurrent: int = 1
    limit_penetration_ticks: float = 1.0  # a limit fills only if price trades this many ticks THROUGH it (no queue model)
    allow_long: bool = True
    allow_short: bool = True

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass(slots=True)
class Entry:
    """Strategy -> engine: open a position. Prices are absolute. `limit` None = market order filled at the next candle's open."""
    side: Side
    stop: float
    take_profit: float | None = None
    limit: float | None = None
    expire_bars: int = 10  # limit orders only: cancelled after this many candles without a fill
    partials: tuple[tuple[float, float], ...] = ()  # (price, fraction of initial qty) exits before take_profit
    tag: str = ""
    meta: dict = field(default_factory=dict)  # strategy context stored on the trade (e.g. sweep level, FVG bounds)


@dataclass(slots=True)
class Close:
    """Strategy -> engine: exit all open positions at the next candle's open (market, with slippage)."""
    reason: str = "signal"
    side: Side | None = None  # None = both sides


@dataclass(slots=True)
class MoveStop:
    """Strategy -> engine: move the stop of open positions (takes effect from the next candle)."""
    price: float
    side: Side | None = None


@dataclass(slots=True)
class MoveTarget:
    """Strategy -> engine: replace the take-profit of open positions (takes effect from the next candle)."""
    price: float
    side: Side | None = None


Action = Entry | Close | MoveStop | MoveTarget
