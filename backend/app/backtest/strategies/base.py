"""Strategy interface. A strategy sees ONLY the candle that just closed (plus its own state) and returns actions; the engine decides fills.
Strategy code never touches fills, fees, slippage or equity accounting, so strategies are testable on a bare candle list.

Parameters are declared once in `schema` (also drives the UI form and the optimizer); defaults come from it and every value is validated."""
from __future__ import annotations

import math
from dataclasses import dataclass

from ..types import Action, Candle, Config, Side


@dataclass(slots=True)
class PositionView:
    side: Side
    entry: float
    stop: float
    qty: float
    take_profit: float | None = None


@dataclass(slots=True)
class Ctx:
    """Read-only state handed to a strategy after each closed candle."""
    equity: float
    positions: tuple[PositionView, ...]
    pending_orders: int
    cfg: Config


def risk_qty(equity: float, entry: float, stop: float, risk_pct: float) -> float:
    """Units such that hitting `stop` loses `risk_pct`% of equity (price move only; fees/slippage are separate costs). 0 if zero stop distance."""
    dist = abs(entry - stop)
    return 0.0 if dist <= 0 or equity <= 0 else equity * risk_pct / 100 / dist


def floor_step(qty: float, step: float) -> float:
    return math.floor(qty / step + 1e-9) * step


def param(key: str, label: str, kind: str, default, lo=None, hi=None, options: list | None = None) -> dict:
    return {"key": key, "label": label, "type": kind, "default": default, "min": lo, "max": hi, "options": options}


def sanitize(schema: list[dict], given: dict | None) -> dict:
    """Merge user params over defaults, coercing and range-checking each against the schema. Unknown keys are rejected."""
    out, given = {s["key"]: s["default"] for s in schema}, dict(given or {})
    for s in schema:
        if s["key"] not in given:
            continue
        v, k = given.pop(s["key"]), s["type"]
        try:
            if k == "int":
                v = int(v)
            elif k == "float":
                v = float(v)
            elif k == "bool":
                v = bool(v)
            elif k == "multi":
                v = [str(x) for x in v]
                if any(x not in s["options"] for x in v):
                    raise ValueError("not an allowed option")
            else:
                v = str(v)
                if s["options"] and v not in s["options"] and not (k == "operand" and _is_number(v)):
                    raise ValueError("not an allowed option")
        except (TypeError, ValueError) as e:
            raise ValueError(f"param {s['key']}: {e}") from e
        if k in ("int", "float") and (not math.isfinite(v) or (s["min"] is not None and v < s["min"]) or (s["max"] is not None and v > s["max"])):
            raise ValueError(f"param {s['key']}={v} outside [{s['min']}, {s['max']}]")
        out[s["key"]] = v
    if given:
        raise ValueError(f"unknown params: {sorted(given)}")
    return out


def _is_number(v: str) -> bool:
    try:
        return math.isfinite(float(v))
    except ValueError:
        return False


class Strategy:
    id = "base"
    name = "Base"
    description = ""
    schema: list[dict] = []
    defaults: dict = {}

    def __init_subclass__(cls, **kw):
        super().__init_subclass__(**kw)
        cls.defaults = {s["key"]: s["default"] for s in cls.schema}

    def __init__(self, params: dict | None = None):
        self.p = sanitize(self.schema, params)
        self.reset()

    def reset(self) -> None:
        """Drop all running state (called at start and after a data gap, where continuity can't be assumed)."""

    def on_candle(self, bar: Candle, ctx: Ctx) -> list[Action]:
        raise NotImplementedError

    def size_for(self, e, entry: float, ctx: Ctx) -> float:
        """Engine hook: size of entry order `e` filled at `entry`. Default = position_size; script strategies override it to honour per-order sizing."""
        return self.position_size(entry, e.stop, ctx)

    def on_events(self, opened: list[dict], closed: list[dict]) -> None:
        """Engine hook, called once per candle right before on_candle with fills/closed trades that happened INSIDE this candle. Default: ignore."""

    def position_size(self, entry: float, stop: float, ctx: Ctx) -> float:
        """Override for custom sizing; the engine still clamps to exposure/margin and rounds down to the lot step."""
        return risk_qty(ctx.equity, entry, stop, ctx.cfg.risk_pct)
