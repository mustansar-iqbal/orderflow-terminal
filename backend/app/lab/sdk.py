"""Script-facing Strategy API (runs inside the isolated worker; also importable for tests).

Look-ahead safety: the Ctx is built incrementally, one CLOSED candle per `on_bar` call. Future candles never exist in any object a script can reach, and
indicators are computed incrementally from closed values only, so a value can never be repainted. Orders placed in `on_bar` fill from the NEXT candle.
Attribute names starting with `_` are internal; `validate.py` rejects scripts that touch them.
"""
from __future__ import annotations

import math
from datetime import datetime, timezone

from ..backtest import indicators as I
from ..backtest.sessions import NY, broad_session
from ..backtest.strategies.base import Strategy as EngineStrategy, risk_qty
from ..backtest.types import Close, Entry, MoveStop, MoveTarget

MAX_LOGS, MAX_ACTIONS_PER_BAR, MAX_PERIOD = 500, 20, 5000
SOURCES = ("open", "high", "low", "close", "volume", "hl2", "hlc3", "ohlc4")


class ScriptError(Exception):
    """A mistake in the user's strategy (bad order, bad argument); reported with the script line, never a server error."""


class _Frozen:
    __slots__ = ()

    def __setattr__(self, k, v):
        raise AttributeError("read-only object")


class Series(_Frozen):
    """Read-only view of one column, oldest first, ending at the current closed bar. `s[-1]` = current, `s[-2]` = previous."""
    __slots__ = ("_v",)

    def __init__(self, v: list):
        object.__setattr__(self, "_v", v)

    def __len__(self):
        return len(self._v)

    def __getitem__(self, i):
        return self._v[i] if isinstance(i, int) else list(self._v[i])

    def __iter__(self):
        return iter(tuple(self._v))

    def last(self, n: int) -> list:
        return list(self._v[-n:]) if n > 0 else []


class Bar(_Frozen):
    __slots__ = ("index", "timestamp", "open", "high", "low", "close", "volume")

    def __init__(self, index, t, o, h, l, c, v):
        for k, x in zip(self.__slots__, (index, t, o, h, l, c, v)):
            object.__setattr__(self, k, x)

    @property
    def dt(self) -> datetime:
        """Candle OPEN time, timezone-aware UTC."""
        return datetime.fromtimestamp(self.timestamp / 1000, tz=timezone.utc)

    @property
    def ny_hour(self) -> float:
        """New York local hour of the candle open (DST-aware), e.g. 10.5 = 10:30."""
        d = self.dt.astimezone(NY)
        return d.hour + d.minute / 60

    @property
    def ny_date(self) -> str:
        return self.dt.astimezone(NY).date().isoformat()

    @property
    def session(self) -> str:
        return broad_session(self.timestamp)

    def __repr__(self):
        return f"Bar({self.dt.isoformat()} O={self.open} H={self.high} L={self.low} C={self.close} V={self.volume})"


class Bars(_Frozen):
    """`ctx.history`: closed bars up to and including the current one. Columns: timestamp, open, high, low, close, volume (each a Series).
    `bars[-1]` is the current Bar. (A lightweight stand-in for a DataFrame: pandas is deliberately not exposed to scripts.)"""
    __slots__ = ("_c", "timestamp", "open", "high", "low", "close", "volume")

    def __init__(self, cols: dict[str, list]):
        object.__setattr__(self, "_c", cols)
        for k in ("timestamp", "open", "high", "low", "close", "volume"):
            object.__setattr__(self, k, Series(cols[k]))

    def __len__(self):
        return len(self._c["close"])

    def __getitem__(self, i):
        c = self._c
        if isinstance(i, slice):
            return [self[j] for j in range(*i.indices(len(self)))]
        n = len(self)
        j = i + n if i < 0 else i
        if not 0 <= j < n:
            raise IndexError("bar index out of range")
        return Bar(j, c["timestamp"][j], c["open"][j], c["high"][j], c["low"][j], c["close"][j], c["volume"][j])

    def __iter__(self):
        return (self[j] for j in range(len(self)))


class Rec(_Frozen):
    """Read-only record (fill / closed trade): attribute or key access."""
    __slots__ = ("_d",)

    def __init__(self, d: dict):
        object.__setattr__(self, "_d", dict(d))

    def __getattr__(self, k):
        try:
            return self._d[k]
        except KeyError:
            raise AttributeError(k) from None

    __getitem__ = lambda self, k: self._d[k]  # noqa: E731

    def to_dict(self) -> dict:
        return dict(self._d)

    def __repr__(self):
        return f"Rec({self._d})"


class Position(_Frozen):
    """Net open position. Flat -> falsy, size 0, side None."""
    __slots__ = ("side", "qty", "entry_price", "stop", "take_profit", "unrealized_pnl")

    def __init__(self, side=None, qty=0.0, entry_price=None, stop=None, take_profit=None, unrealized_pnl=0.0):
        for k, x in zip(self.__slots__, (side, qty, entry_price, stop, take_profit, unrealized_pnl)):
            object.__setattr__(self, k, x)

    size = property(lambda s: s.qty if s.side == "long" else -s.qty)  # signed: >0 long, <0 short
    is_long = property(lambda s: s.side == "long")
    is_short = property(lambda s: s.side == "short")
    is_flat = property(lambda s: s.side is None)

    def __bool__(self):
        return self.side is not None

    def __repr__(self):
        return f"Position({self.side}, qty={self.qty}, entry={self.entry_price}, stop={self.stop}, tp={self.take_profit})"


def _num(name: str, x, positive: bool = True) -> float:
    if isinstance(x, bool) or not isinstance(x, (int, float)) or not math.isfinite(x) or (positive and x <= 0):
        raise ScriptError(f"{name} must be a finite {'positive ' if positive else ''}number, got {x!r}")
    return float(x)


def _period(p) -> int:
    if isinstance(p, bool) or not isinstance(p, int) or not 1 <= p <= MAX_PERIOD:
        raise ScriptError(f"period must be an integer 1..{MAX_PERIOD}, got {p!r}")
    return p


class Ctx:
    """Everything a strategy can see or do. Read-only; use `ctx.state` (dict) for your own data between bars."""

    def __init__(self, cfg, params: dict, log, default_stop_pct: float):
        s = object.__setattr__
        s(self, "_cfg", cfg)
        s(self, "_log", log)
        s(self, "_dsp", default_stop_pct)
        s(self, "_cols", {k: [] for k in ("timestamp", "open", "high", "low", "close", "volume", "hl2", "hlc3", "ohlc4")})
        s(self, "_series", {k: Series(v) for k, v in self._cols.items()})
        s(self, "_inds", {})
        s(self, "_acts", [])
        s(self, "_entries", [])
        s(self, "_pend", {})
        s(self, "_e", None)
        s(self, "params", dict(params))
        s(self, "state", {})
        s(self, "history", Bars(self._cols))

    def __setattr__(self, k, v):
        if k.startswith("_"):
            object.__setattr__(self, k, v)
        else:
            raise AttributeError("ctx is read-only; keep your own data in ctx.state")

    # ---- engine plumbing (trusted) ----
    def _begin(self, bar, ectx) -> None:
        c = self._cols
        n = len(c["close"])
        for k, x in zip(("timestamp", "open", "high", "low", "close", "volume"), (bar.t, bar.o, bar.h, bar.l, bar.c, bar.v)):
            c[k].append(x)
        c["hl2"].append((bar.h + bar.l) / 2)
        c["hlc3"].append((bar.h + bar.l + bar.c) / 3)
        c["ohlc4"].append((bar.o + bar.h + bar.l + bar.c) / 4)
        self._e, self._acts, self._entries, self._pend = ectx, [], [], {}
        object.__setattr__(self, "_idx", n)

    def _end(self) -> list:
        px, out = self._cols["close"][-1], []
        for e in self._entries:
            if e.stop is None:
                e.stop = self._pend.get("stop")
            if e.stop is None:
                e.stop = px * (1 - self._dsp / 100) if e.side == "long" else px * (1 + self._dsp / 100)
                self._log(f"no stop for {e.side} {e.tag or ''}: using default {self._dsp}% from close")
            if e.take_profit is None:
                e.take_profit = self._pend.get("tp")
            ref, up = (e.limit if e.limit is not None else px), e.side == "long"
            if (up and e.stop >= ref) or (not up and e.stop <= ref):
                raise ScriptError(f"{e.side} stop {e.stop} must be {'below' if up else 'above'} the entry reference {ref}")
            if e.take_profit is not None and ((up and e.take_profit <= ref) or (not up and e.take_profit >= ref)):
                raise ScriptError(f"{e.side} take_profit {e.take_profit} must be {'above' if up else 'below'} the entry reference {ref}")
        out = self._acts
        object.__setattr__(self, "_acts", [])
        return out

    def _add(self, a) -> None:
        if not self._cols["close"]:
            raise ScriptError("orders cannot be placed in initialize(); place them in on_bar()")
        if len(self._acts) >= MAX_ACTIONS_PER_BAR:
            raise ScriptError(f"more than {MAX_ACTIONS_PER_BAR} order actions in one bar")
        self._acts.append(a)

    # ---- market data ----
    current_bar = property(lambda s: s.history[-1] if len(s.history) else None)
    bar_index = property(lambda s: len(s.history) - 1)
    open = property(lambda s: s._series["open"])
    high = property(lambda s: s._series["high"])
    low = property(lambda s: s._series["low"])
    close = property(lambda s: s._series["close"])
    volume = property(lambda s: s._series["volume"])
    timestamp = property(lambda s: s._series["timestamp"])

    @property
    def costs(self) -> Rec:
        c = self._cfg
        return Rec({k: getattr(c, k) for k in ("commission_pct", "slippage_ticks", "tick_size", "qty_step", "min_notional", "leverage", "risk_pct",
                                              "initial_capital", "maint_margin_pct", "max_concurrent")})

    def log(self, *args) -> None:
        self._log(" ".join(str(a) for a in args))

    # ---- account ----
    @property
    def positions(self) -> list[Position]:
        px = self._cols["close"][-1] if self._cols["close"] else 0.0
        return [Position(v.side, v.qty, v.entry, v.stop, v.take_profit, (px - v.entry) * v.qty * (1 if v.side == "long" else -1)) for v in self._e.positions] if self._e else []

    @property
    def position(self) -> Position:
        ps = self.positions
        if not ps:
            return Position()
        if len(ps) == 1:
            return ps[0]
        long_ = sum(p.qty for p in ps if p.side == "long") - sum(p.qty for p in ps if p.side == "short")
        q = sum(p.qty for p in ps)
        return Position("long" if long_ >= 0 else "short", abs(long_), sum(p.entry_price * p.qty for p in ps) / q, None, None, sum(p.unrealized_pnl for p in ps))

    balance = property(lambda s: s._e.equity if s._e else s._cfg.initial_capital)  # realized cash after fees/funding
    equity = property(lambda s: s.balance + sum(p.unrealized_pnl for p in s.positions))
    pending_orders = property(lambda s: s._e.pending_orders if s._e else 0)

    @property
    def available_capital(self) -> float:
        used = sum(p.qty * p.entry_price for p in self.positions) / self._cfg.leverage
        return max(0.0, self.balance - used)

    # ---- indicators (closed bars only; None until warmed up; `shift=1` = previous bar's value) ----
    def _src(self, source: str) -> list:
        if source not in SOURCES:
            raise ScriptError(f"unknown source {source!r}; use one of {SOURCES}")
        return self._cols[source]

    def _ind(self, key, make, feed, shift):
        if isinstance(shift, bool) or not isinstance(shift, int) or shift < 0:
            raise ScriptError("shift must be an integer >= 0")
        n = len(self._cols["close"])
        ent = self._inds.get(key)
        if ent is None:
            ent = self._inds[key] = [make(), [], 0]  # [indicator, value per bar, bars consumed]; catches up lazily, never reads past `n`
        obj, vals, fed = ent
        while fed < n:
            vals.append(feed(obj, fed))
            fed += 1
        ent[2] = fed
        j = len(vals) - 1 - shift
        return vals[j] if j >= 0 else None

    def sma(self, period, source="close", shift=0):
        p, s = _period(period), self._src(source)
        return self._ind(("sma", p, source), lambda: I.SMA(p), lambda o, i: o.update(s[i]), shift)

    def ema(self, period, source="close", shift=0):
        p, s = _period(period), self._src(source)
        return self._ind(("ema", p, source), lambda: I.EMA(p), lambda o, i: o.update(s[i]), shift)

    def rsi(self, period=14, source="close", shift=0):
        p, s = _period(period), self._src(source)
        return self._ind(("rsi", p, source), lambda: I.RSI(p), lambda o, i: o.update(s[i]), shift)

    def atr(self, period=14, shift=0):
        p, c = _period(period), self._cols
        return self._ind(("atr", p), lambda: I.ATR(p), lambda o, i: o.update(c["high"][i], c["low"][i], c["close"][i]), shift)

    def macd(self, fast=12, slow=26, signal=9, source="close", shift=0):
        """-> (macd, signal, histogram) or None while warming up."""
        f, sl, sg, s = _period(fast), _period(slow), _period(signal), self._src(source)
        return self._ind(("macd", f, sl, sg, source), lambda: I.MACD(f, sl, sg), lambda o, i: o.update(s[i]), shift)

    def bollinger_bands(self, period=20, mult=2.0, source="close", shift=0):
        """-> (middle, upper, lower) or None while warming up (population stdev)."""
        p, m, s = _period(period), _num("mult", mult), self._src(source)
        return self._ind(("bb", p, m, source), lambda: I.Bollinger(p, m), lambda o, i: o.update(s[i]), shift)

    def _window(self, period, source, shift):
        p, s = _period(period), self._src(source)
        end = len(s) - shift
        return s[end - p:end] if shift >= 0 and end - p >= 0 else None

    def highest(self, period, source="high", shift=0):
        w = self._window(period, source, shift)
        return max(w) if w else None

    def lowest(self, period, source="low", shift=0):
        w = self._window(period, source, shift)
        return min(w) if w else None

    # ---- orders (they take effect from the NEXT candle) ----
    def _entry(self, side, stop, take_profit, limit, qty, risk_pct, pct_equity, expire_bars, tag, partials) -> None:
        if limit is not None:
            limit = _num("limit", limit)
        if stop is not None:
            stop = _num("stop", stop)
        if take_profit is not None:
            take_profit = _num("take_profit", take_profit)
        if isinstance(expire_bars, bool) or not isinstance(expire_bars, int) or expire_bars < 1:
            raise ScriptError("expire_bars must be an integer >= 1")
        sizing = {k: _num(k, v) for k, v in (("qty", qty), ("risk_pct", risk_pct), ("pct_equity", pct_equity)) if v is not None}
        if len(sizing) > 1:
            raise ScriptError("give at most one of qty, risk_pct, pct_equity")
        parts = tuple((_num("partial price", p), _num("partial fraction", f)) for p, f in (partials or ()))
        e = Entry(side, stop, take_profit, limit, expire_bars, parts, str(tag)[:40], {"sizing": sizing})
        self._add(e)
        self._entries.append(e)

    def buy(self, stop=None, take_profit=None, limit=None, qty=None, risk_pct=None, pct_equity=None, expire_bars=10, tag="", partials=None):
        """Open a LONG. Market order at the next open, or a resting `limit` that expires after `expire_bars`. Without `qty`/`risk_pct`/`pct_equity`
        the size is `risk_pct` of the account (config) risked between the fill and `stop`. partials = [(price, fraction), ...]."""
        self._entry("long", stop, take_profit, limit, qty, risk_pct, pct_equity, expire_bars, tag, partials)

    def sell(self, stop=None, take_profit=None, limit=None, qty=None, risk_pct=None, pct_equity=None, expire_bars=10, tag="", partials=None):
        """Open a SHORT (same arguments as buy)."""
        self._entry("short", stop, take_profit, limit, qty, risk_pct, pct_equity, expire_bars, tag, partials)

    def close_position(self, reason="signal", side=None):
        """Exit open positions (optionally only 'long' / 'short') at the next open."""
        if side not in (None, "long", "short"):
            raise ScriptError("side must be None, 'long' or 'short'")
        self._add(Close(str(reason)[:40], side))

    def stop_loss(self, price):
        """With an open position (and no entry placed yet this bar): move its stop. Otherwise: stop for this bar's entries that have no `stop=`."""
        price = _num("stop_loss price", price)
        if self.position and not self._entries:
            self._add(MoveStop(price))
        else:
            self._pend["stop"] = price

    def take_profit(self, price):
        """Same rule as stop_loss, for the take-profit."""
        price = _num("take_profit price", price)
        if self.position and not self._entries:
            self._add(MoveTarget(price))
        else:
            self._pend["tp"] = price


class Strategy:
    """Base class for scripts. Override any of the four hooks; set `params = {...}` for tunable inputs (available as self.params / ctx.params)."""
    params: dict = {}

    def initialize(self, ctx): ...
    def on_bar(self, ctx): ...
    def on_order_filled(self, ctx, order): ...
    def on_position_closed(self, ctx, trade): ...


class ScriptStrategy(EngineStrategy):
    """Adapter: drives a user `Strategy` from the existing backtest engine (no second engine)."""
    id, name, schema = "script", "Script", []

    def __init__(self, user_cls, params: dict | None = None, default_stop_pct: float = 1.0):
        self.user_cls, self.uparams, self.dsp = user_cls, dict(params or {}), default_stop_pct
        self.logs: list[str] = []
        super().__init__({})

    def reset(self) -> None:
        self.ctx = self.user = None
        self._opened: list[dict] = []
        self._closed: list[dict] = []

    def _log(self, msg: str) -> None:
        if len(self.logs) < MAX_LOGS:
            self.logs.append(msg)

    def on_events(self, opened, closed) -> None:
        self._opened, self._closed = list(opened), list(closed)

    def size_for(self, e, entry, ctx) -> float:
        z = e.meta.get("sizing") or {}
        if "qty" in z:
            return z["qty"]
        if "pct_equity" in z:
            return ctx.equity * z["pct_equity"] / 100 / entry
        return risk_qty(ctx.equity, entry, e.stop, z.get("risk_pct", ctx.cfg.risk_pct))

    def on_candle(self, bar, ectx) -> list:
        if self.ctx is None:
            unknown = set(self.uparams) - set(self.user_cls.params)
            if unknown:
                raise ScriptError(f"unknown param(s) {sorted(unknown)}; declared: {sorted(self.user_cls.params)}")
            self.ctx = Ctx(ectx.cfg, {**self.user_cls.params, **self.uparams}, self._log, self.dsp)
            self.ctx._e = ectx
            self.user = self.user_cls()
            self.user.params = self.ctx.params
            self.user.initialize(self.ctx)
        c, u = self.ctx, self.user
        c._begin(bar, ectx)
        for o in self._opened:
            u.on_order_filled(c, Rec(o))
        for t in self._closed:
            u.on_position_closed(c, Rec(t))
        self._opened, self._closed = [], []
        u.on_bar(c)
        return c._end()
