"""EMA crossover, EMA retest, RSI mean reversion and a rule-based custom strategy. All decide on the CLOSE of a candle; orders fill from the next open."""
from __future__ import annotations

from ..indicators import ATR, EMA, RSI
from ..sessions import session_allowed
from ..types import Candle, Close, Entry
from .base import Ctx, Strategy, param

SESSIONS = ["all", "asia", "london", "ny_am", "ny_pm"]
# shared stop-loss / take-profit / filter parameters
RISK = [
    param("sl_mode", "Stop-loss mode", "choice", "atr", options=["atr", "pct"]),
    param("atr_len", "ATR length", "int", 14, 2, 100),
    param("sl_atr_mult", "SL = ATR x", "float", 1.5, 0.2, 10),
    param("sl_pct", "SL % (pct mode)", "float", 0.5, 0.05, 10),
    param("tp_mode", "Take-profit mode", "choice", "rr", options=["rr", "pct", "none"]),
    param("rr", "Risk/reward", "float", 2.0, 0.5, 10),
    param("tp_pct", "TP % (pct mode)", "float", 1.0, 0.05, 20),
    param("session", "Session filter", "choice", "all", options=SESSIONS),
    param("cooldown_bars", "Cooldown bars after a signal", "int", 3, 0, 500),
]


class Classic(Strategy):
    """Shared plumbing: ATR tracking, stop/target construction, session filter and cooldown."""

    def reset(self) -> None:
        self.atr, self.n, self.last_signal = ATR(self.p["atr_len"]), 0, -10**9
        self.setup()

    def setup(self) -> None: ...

    def levels(self, side: str, ref: float) -> tuple[float, float | None] | None:
        p, a = self.p, self.atr.value
        dist = a * p["sl_atr_mult"] if p["sl_mode"] == "atr" and a else ref * p["sl_pct"] / 100 if p["sl_mode"] == "pct" else None
        if not dist or dist <= 0:
            return None
        d = 1 if side == "long" else -1
        tp = ref + d * dist * p["rr"] if p["tp_mode"] == "rr" else ref * (1 + d * p["tp_pct"] / 100) if p["tp_mode"] == "pct" else None
        return ref - d * dist, tp

    def enter(self, side: str, bar: Candle, tag: str, meta: dict | None = None) -> list:
        if not session_allowed(bar.t, self.p["session"]) or self.n - self.last_signal <= self.p["cooldown_bars"]:
            return []
        lv = self.levels(side, bar.c)
        if lv is None:
            return []
        self.last_signal = self.n
        return [Entry(side, stop=lv[0], take_profit=lv[1], tag=tag, meta=meta or {})]  # type: ignore[arg-type]

    def on_candle(self, bar: Candle, ctx: Ctx) -> list:
        self.n += 1
        self.atr.update(bar.h, bar.l, bar.c)
        return self.step(bar, ctx)

    def step(self, bar: Candle, ctx: Ctx) -> list:
        raise NotImplementedError


class EmaCross(Classic):
    id, name = "ema_cross", "EMA Crossover"
    description = "Long when the fast EMA crosses above the slow EMA, short on the opposite cross. A cross against an open position closes it at the next open."
    schema = [param("fast", "Fast EMA", "int", 9, 2, 200), param("slow", "Slow EMA", "int", 21, 3, 400), *RISK]

    def setup(self) -> None:
        self.f, self.s, self.prev = EMA(self.p["fast"]), EMA(self.p["slow"]), None

    def step(self, bar, ctx):
        f, s = self.f.update(bar.c), self.s.update(bar.c)
        if f is None or s is None:
            return []
        prev, self.prev = self.prev, f - s
        if prev is None or prev == 0:
            return []
        out: list = []
        if prev < 0 < self.prev:
            out = [Close("ema_cross", "short"), *self.enter("long", bar, "ema_cross_up")]
        elif prev > 0 > self.prev:
            out = [Close("ema_cross", "long"), *self.enter("short", bar, "ema_cross_down")]
        return out


class EmaRetest(Classic):
    id, name = "ema_retest", "EMA Retest"
    description = "With the trend EMA sloping in the trade direction, price pulls back to the pullback EMA, trades through it, and closes back on the trend side: enter at the next open."
    schema = [param("ema", "Pullback EMA", "int", 21, 3, 200), param("trend_ema", "Trend EMA", "int", 100, 10, 400), *RISK]

    def setup(self) -> None:
        self.e, self.t, self.t_prev = EMA(self.p["ema"]), EMA(self.p["trend_ema"]), None

    def step(self, bar, ctx):
        e, t = self.e.update(bar.c), self.t.update(bar.c)
        t_prev, self.t_prev = self.t_prev, t
        if e is None or t is None or t_prev is None:
            return []
        if e > t and t > t_prev and bar.l <= e < bar.c:
            return self.enter("long", bar, "ema_retest_long", {"ema": e})
        if e < t and t < t_prev and bar.h >= e > bar.c:
            return self.enter("short", bar, "ema_retest_short", {"ema": e})
        return []


class RsiMeanReversion(Classic):
    id, name = "rsi_mr", "RSI Mean Reversion"
    description = "Long when RSI closes below the oversold level, short above overbought. Exits early at the next open when RSI returns to the exit level."
    schema = [param("rsi_len", "RSI length", "int", 14, 2, 100), param("oversold", "Oversold", "float", 30, 5, 50), param("overbought", "Overbought", "float", 70, 50, 95),
              param("exit_level", "Exit RSI", "float", 50, 30, 70), *RISK]

    def setup(self) -> None:
        self.r = RSI(self.p["rsi_len"])

    def step(self, bar, ctx):
        r = self.r.update(bar.c)
        if r is None:
            return []
        out: list = []
        for pos in ctx.positions:
            if (pos.side == "long" and r >= self.p["exit_level"]) or (pos.side == "short" and r <= self.p["exit_level"]):
                out.append(Close("rsi_exit", pos.side))
        if not ctx.positions and not ctx.pending_orders:
            if r < self.p["oversold"]:
                out += self.enter("long", bar, "rsi_oversold", {"rsi": r})
            elif r > self.p["overbought"]:
                out += self.enter("short", bar, "rsi_overbought", {"rsi": r})
        return out


OPERANDS = ["close", "ema_fast", "ema_slow", "rsi", "atr"]
OPS = [">", "<", "crosses_above", "crosses_below"]


class Custom(Classic):
    id, name = "custom", "Custom (rule builder)"
    description = "Declarative rules, no code: each side fires when `left <op> right` is true on a closed candle. `right` is another series or a number."
    schema = [param("fast", "Fast EMA", "int", 9, 2, 200), param("slow", "Slow EMA", "int", 21, 3, 400), param("rsi_len", "RSI length", "int", 14, 2, 100),
              param("long_left", "Long: left", "choice", "ema_fast", options=OPERANDS), param("long_op", "Long: operator", "choice", "crosses_above", options=OPS),
              param("long_right", "Long: right", "operand", "ema_slow", options=OPERANDS),
              param("short_left", "Short: left", "choice", "ema_fast", options=OPERANDS), param("short_op", "Short: operator", "choice", "crosses_below", options=OPS),
              param("short_right", "Short: right", "operand", "ema_slow", options=OPERANDS), *RISK]

    def setup(self) -> None:
        self.f, self.s, self.r, self.prev = EMA(self.p["fast"]), EMA(self.p["slow"]), RSI(self.p["rsi_len"]), None

    def _holds(self, side: str, now: dict, prev: dict | None) -> bool:
        l, op, r = self.p[f"{side}_left"], self.p[f"{side}_op"], self.p[f"{side}_right"]
        val = lambda src: src[r] if r in src else float(r)  # noqa: E731  (operand = series name or a number)
        a, b = now[l], val(now)
        if op in (">", "<"):
            return a > b if op == ">" else a < b
        if prev is None or any(v is None for v in prev.values()):
            return False
        pa, pb = prev[l], val(prev)
        return (pa <= pb and a > b) if op == "crosses_above" else (pa >= pb and a < b)

    def step(self, bar, ctx):
        now = {"close": bar.c, "ema_fast": self.f.update(bar.c), "ema_slow": self.s.update(bar.c), "rsi": self.r.update(bar.c), "atr": self.atr.value}
        prev, self.prev = self.prev, now
        if any(v is None for v in now.values()):
            return []
        if self._holds("long", now, prev):
            return self.enter("long", bar, "custom_long")
        return self.enter("short", bar, "custom_short") if self._holds("short", now, prev) else []
