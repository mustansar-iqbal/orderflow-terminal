"""Strategy Lab API + execution semantics, in-process. Expected numbers are hand-computed from the datasets below, not read back from the engine."""
from __future__ import annotations

import random

import pytest

from app.backtest.engine import run_backtest
from app.backtest.strategies import make
from app.backtest.types import Candle, Config
from app.lab.sdk import ScriptError, ScriptStrategy, Strategy
from app.lab.scripts import LIB_DIR, LIB_TITLES
from app.lab.validate import load_strategy, validate

TF = 300_000


def bars(rows, tf=TF):
    return [Candle(i * tf, *r, 1.0) for i, r in enumerate(rows)]


def cfg(**kw) -> Config:
    base = dict(initial_capital=1000, risk_pct=1.0, commission_pct=0.05, slippage_ticks=0, tick_size=0.1, qty_step=0.001, min_notional=0, leverage=10,
                limit_penetration_ticks=0)
    return Config(**{**base, **kw})


def run(src_or_cls, rows, params=None, **kw):
    cls = load_strategy(src_or_cls) if isinstance(src_or_cls, str) else src_or_cls
    strat = ScriptStrategy(cls, params)
    return run_backtest(bars(rows), strat, cfg(**kw), TF), strat


FLAT = (100, 101, 99, 100)


def once(call: str, at: int = 0) -> str:
    return f"class S(Strategy):\n    def on_bar(self, ctx):\n        if ctx.bar_index == {at}:\n            {call}\n"


# ---------------------------------------------------------------- order execution
def test_long_take_profit_hand_computed():
    res, _ = run(once("ctx.buy(stop=95, take_profit=110)"), [FLAT, (100, 111, 99, 105)])
    (t,) = res.trades
    assert (t["side"], t["entry_price"], t["exit_price"], t["qty"], t["exit_reason"]) == ("long", 100, 110, 2.0, "take_profit")  # risk 10 / 5 per unit
    assert t["net_pnl"] == pytest.approx(20 - 0.0005 * (200 + 220))  # 19.79
    assert t["r_multiple"] == pytest.approx(19.79 / 10)


def test_short_take_profit_hand_computed():
    res, _ = run(once("ctx.sell(stop=105, take_profit=90)"), [FLAT, (100, 101, 89, 92)])
    (t,) = res.trades
    assert (t["side"], t["exit_price"], t["qty"], t["exit_reason"]) == ("short", 90, 2.0, "take_profit")
    assert t["net_pnl"] == pytest.approx(20 - 0.0005 * (200 + 180))


def test_stop_loss_and_slippage():
    res, _ = run(once("ctx.buy(stop=95, take_profit=110)"), [FLAT, (100, 101, 94, 96)], slippage_ticks=2)
    (t,) = res.trades
    qty = int(10 / 5.2 / 0.001 + 1e-9) * 0.001  # sized from the SLIPPED fill 100.2
    assert t["entry_price"] == pytest.approx(100.2) and t["exit_price"] == pytest.approx(94.8) and t["exit_reason"] == "stop_loss"  # stop-market: adverse slippage
    assert t["qty"] == pytest.approx(qty)
    assert t["net_pnl"] == pytest.approx((94.8 - 100.2) * qty - 0.0005 * qty * (100.2 + 94.8))
    assert t["slippage"] == pytest.approx(0.2 * qty * 2)


def test_same_candle_sl_tp_is_conservative():
    res, _ = run(once("ctx.buy(stop=95, take_profit=110)"), [FLAT, (100, 111, 94, 100)])
    (t,) = res.trades
    assert t["exit_reason"] == "stop_loss" and t["ambiguous"]


@pytest.mark.parametrize("arg,qty", [("qty=0.5", 0.5), ("pct_equity=50", 5.0), ("risk_pct=2", 4.0)])
def test_position_sizing_modes(arg, qty):
    res, _ = run(once(f"ctx.buy(stop=95, take_profit=110, {arg})"), [FLAT, (100, 111, 99, 105)])
    assert res.trades[0]["qty"] == pytest.approx(qty)


def test_limit_fills_at_limit_and_expires():
    res, _ = run(once("ctx.buy(limit=90, stop=85, take_profit=120, expire_bars=3)"), [FLAT, (100, 101, 91, 95), (95, 96, 89, 95), (95, 130, 94, 125)])
    (t,) = res.trades
    assert t["entry_price"] == 90 and t["entry_t"] == 2 * TF and t["exit_reason"] == "take_profit"
    res, _ = run(once("ctx.buy(limit=90, stop=85, expire_bars=2)"), [FLAT, (100, 101, 91, 95), (95, 96, 92, 95), (95, 96, 80, 95)])
    assert not res.trades and res.stats["expired_orders"] == 1  # never touched within 2 bars -> cancelled, even though bar 3 would have filled it


def test_close_position_and_move_stop():
    src = ("class S(Strategy):\n    def on_bar(self, ctx):\n        i = ctx.bar_index\n        if i == 0: ctx.buy(stop=95)\n"
           "        if i == 2: ctx.stop_loss(98)\n        if i == 5: ctx.close_position(reason='manual')\n")
    res, _ = run(src, [FLAT, FLAT, FLAT, (100, 100, 97.5, 99)])
    (t,) = res.trades
    assert t["exit_reason"] == "stop_loss_moved" and t["exit_price"] == 98  # stop moved at the close of bar 2, live from bar 3
    res, _ = run(src, [FLAT] * 5 + [(101, 102, 100, 101), (103, 104, 102, 103)])
    assert res.trades[0]["exit_reason"] == "manual" and res.trades[0]["exit_price"] == 103  # close decided at bar 5's close -> next open


def test_take_profit_moved_on_open_position():
    src = "class S(Strategy):\n    def on_bar(self, ctx):\n        if ctx.bar_index == 0: ctx.buy(stop=95, take_profit=150)\n        if ctx.bar_index == 1: ctx.take_profit(105)\n"
    res, _ = run(src, [FLAT, FLAT, (100, 106, 99, 104)])
    assert res.trades[0]["exit_reason"] == "take_profit" and res.trades[0]["exit_price"] == 105


def test_stop_loss_before_entry_applies_to_it_and_default_stop_is_logged():
    res, _ = run("class S(Strategy):\n    def on_bar(self, ctx):\n        if ctx.bar_index == 0:\n            ctx.stop_loss(95)\n            ctx.buy()\n", [FLAT, (100, 101, 94, 96)])
    assert res.trades[0]["stop"] == 95
    res, st = run(once("ctx.buy()"), [FLAT, (100, 101, 98, 100)])
    assert res.trades[0]["stop"] == pytest.approx(99.0) and any("default" in m for m in st.logs)  # 1% below the close, never silent


def test_callbacks_fire_in_order_with_fill_and_trade():
    src = ("class S(Strategy):\n    def on_bar(self, ctx):\n        if ctx.bar_index == 0: ctx.buy(stop=95, take_profit=110)\n"
           "    def on_order_filled(self, ctx, order):\n        ctx.log('fill', order.side, order.price, order.qty)\n"
           "    def on_position_closed(self, ctx, trade):\n        ctx.log('closed', trade.exit_reason, round(trade.net_pnl, 2))\n")
    _, st = run(src, [FLAT, (100, 111, 99, 105), FLAT])
    assert [m for m in st.logs if m.startswith(("fill", "closed"))] == ["fill long 100.0 2.0", "closed take_profit 19.79"]


@pytest.mark.parametrize("call,msg", [("ctx.buy(stop=101)", "must be below"), ("ctx.sell(stop=99)", "must be above"), ("ctx.buy(stop=95, take_profit=99)", "above"),
                                      ("ctx.buy(stop=float('nan'))", "finite"), ("ctx.buy(stop=95, qty=1, risk_pct=1)", "at most one"), ("ctx.buy(stop=95, expire_bars=0)", "expire_bars")])
def test_bad_orders_raise_script_errors(call, msg):
    with pytest.raises(ScriptError, match=msg):
        run(once(call.replace("float('nan')", "1e999 - 1e999") if "nan" in call else call), [FLAT, FLAT])


# ---------------------------------------------------------------- indicators (hand-computed)
def sample_run(fn, rows):
    class R(Strategy):
        out: list = []

        def on_bar(self, ctx):
            R.out.append(fn(ctx))
    run(R, rows)
    return R.out


def rows_from_closes(cs):
    return [(c, c + 1, c - 1, c) for c in cs]


def test_sma_ema():
    out = sample_run(lambda c: (c.sma(3), c.ema(3), c.sma(3, shift=1)), rows_from_closes([10, 20, 30, 40, 50]))
    assert [o[0] for o in out] == [None, None, 20, 30, 40]
    assert [o[1] for o in out][:4] == [None, None, 20, 30]  # SMA seed then k=0.5
    assert [o[2] for o in out] == [None, None, None, 20, 30]


def test_rsi_atr_wilder():
    assert sample_run(lambda c: c.rsi(2), rows_from_closes([10, 12, 11, 13]))[2:] == [pytest.approx(200 / 3), pytest.approx(100 - 100 / 7)]
    out = sample_run(lambda c: c.atr(2), [(10, 12, 9, 11), (11, 13, 10, 12), (12, 16, 11, 15)])
    assert out == [None, pytest.approx(3), pytest.approx(4)]  # TR 3, 3, 5; seed mean(3,3), then (3*1+5)/2


def test_highest_lowest_macd_bollinger():
    out = sample_run(lambda c: (c.highest(2), c.lowest(2), c.highest(2, shift=1)), [(10, 12, 9, 11), (11, 13, 10, 12), (12, 16, 11, 15)])
    assert out[2] == (16, 10, 13) and out[0] == (None, None, None)
    cs = [1, 2, 3, 5, 4, 6, 8, 7]
    out = sample_run(lambda c: (c.macd(2, 3, 2), c.ema(2), c.ema(3)), rows_from_closes(cs))
    m, e2, e3 = out[-1]
    assert m[0] == pytest.approx(e2 - e3) and m[2] == pytest.approx(m[0] - m[1])
    bb = sample_run(lambda c: c.bollinger_bands(3, 2.0), rows_from_closes([1, 2, 3]))[-1]
    assert bb == pytest.approx((2, 2 + 2 * (2 / 3) ** 0.5, 2 - 2 * (2 / 3) ** 0.5))


# ---------------------------------------------------------------- look-ahead / repainting
def test_history_never_contains_future_bars():
    seen = []

    class L(Strategy):
        def on_bar(self, ctx):
            seen.append((len(ctx.history), ctx.bar_index, ctx.current_bar.close, ctx.close[-1], len(ctx.close)))
            with pytest.raises(IndexError):
                ctx.close[ctx.bar_index + 1]
            with pytest.raises(IndexError):
                ctx.history[len(ctx.history)]
    run(L, rows_from_closes([5, 6, 7, 8]))
    assert seen == [(i + 1, i, 5 + i, 5 + i, i + 1) for i in range(4)]


def test_indicators_do_not_repaint_when_future_changes():
    def trace(tail):
        class T(Strategy):
            out = []

            def on_bar(self, ctx):
                T.out.append((ctx.ema(5), ctx.rsi(5), ctx.atr(5), ctx.macd(3, 6, 3), ctx.bollinger_bands(5), ctx.highest(4), ctx.lowest(4)))
        base = [100 + (i * 7 % 13) for i in range(40)]
        run(T, rows_from_closes(base + tail))
        return T.out[:40]
    assert trace([100] * 20) == trace([500, 1, 9999] * 6)


def test_orders_fill_next_candle_not_signal_candle():
    # signal at the close of bar 0; bar 0 itself dips to the stop but must not affect the position, which opens at bar 1's open
    res, _ = run(once("ctx.buy(stop=95, take_profit=110)"), [(100, 101, 90, 100), (100, 101, 99, 100), (100, 111, 99, 100)])
    assert res.trades[0]["entry_t"] == TF and res.trades[0]["exit_reason"] == "take_profit"


def test_account_properties():
    seen = []

    class A(Strategy):
        def on_bar(self, ctx):
            p = ctx.position
            seen.append((ctx.balance, round(ctx.equity, 4), p.side, p.size, round(p.unrealized_pnl, 4), bool(p), round(ctx.available_capital, 3)))
            if ctx.bar_index == 0:
                ctx.buy(stop=95, take_profit=130)
    run(A, [FLAT, (100, 106, 99, 105), (105, 106, 104, 105)])
    fee = 0.0005 * 200
    assert seen[0] == (1000, 1000, None, 0, 0, False, 1000)
    assert seen[1] == (pytest.approx(1000 - fee), pytest.approx(1000 - fee + 10), "long", 2.0, 10, True, pytest.approx(1000 - fee - 20))  # 5*2 unrealized, 200/10 margin


# ---------------------------------------------------------------- parity with the built-in engine strategy
def walk(n, seed):
    r, p, rows = random.Random(seed), 100.0, []
    for _ in range(n):
        o, c = p, p + r.gauss(0, 0.6)
        rows.append((round(o, 2), round(max(o, c) + abs(r.gauss(0, 0.3)), 2), round(min(o, c) - abs(r.gauss(0, 0.3)), 2), round(c, 2)))
        p = c
    return rows


EMA_CROSS = """
class P(Strategy):
    def initialize(self, ctx):
        ctx.state['last'] = -10**9
    def on_bar(self, ctx):
        f, s, f1, s1, atr = ctx.ema(9), ctx.ema(21), ctx.ema(9, shift=1), ctx.ema(21, shift=1), ctx.atr(14)
        if None in (f, s, f1, s1, atr):
            return
        px, risk, i = ctx.current_bar.close, atr * 1.5, ctx.bar_index
        d, d1 = f - s, f1 - s1
        if d1 == 0:
            return
        free = i - ctx.state['last'] > 3
        if d1 < 0 < d:
            ctx.close_position('ema_cross', 'short')
            if free:
                ctx.state['last'] = i
                ctx.buy(stop=px - risk, take_profit=px + 2 * risk)
        elif d1 > 0 > d:
            ctx.close_position('ema_cross', 'long')
            if free:
                ctx.state['last'] = i
                ctx.sell(stop=px + risk, take_profit=px - 2 * risk)
"""


def test_script_matches_builtin_ema_cross_trade_for_trade():
    rows, c = walk(4000, 7), cfg(slippage_ticks=2, risk_pct=0.5)
    mine = run_backtest(bars(rows), ScriptStrategy(load_strategy(EMA_CROSS)), c, TF)
    ref = run_backtest(bars(rows), make("ema_cross"), c, TF)
    keys = ("side", "entry_t", "exit_t", "entry_price", "exit_price", "qty", "net_pnl", "exit_reason")
    assert len(ref.trades) > 50
    assert [tuple(t[k] for k in keys) for t in mine.trades] == [tuple(t[k] for k in keys) for t in ref.trades]


def test_runs_are_deterministic():
    rows = walk(1500, 3)
    a, b = (run(EMA_CROSS, rows)[0] for _ in range(2))
    assert a.trades == b.trades and a.equity == b.equity


# ---------------------------------------------------------------- policy
@pytest.mark.parametrize("snippet", ["import os", "import subprocess", "from os import path", "import math.foo", "from math import *", "x = ().__class__", "eval('1')",
                                     "open('/etc/passwd')", "x = getattr(1, 'real')", "y = (lambda: 0).__globals__", "import socket", "x = __import__('os')",
                                     "def f():\n    yield 1\nx = f().gi_frame"])
def test_validation_rejects_escapes(snippet):
    v = validate(snippet + "\nclass S(Strategy):\n    def on_bar(self, ctx): pass\n")
    assert not v["ok"] and v["diagnostics"][0]["line"] == snippet.count("\n") + 1
    with pytest.raises(ValueError):
        load_strategy(snippet + "\nclass S(Strategy):\n    def on_bar(self, ctx): pass\n")


def test_validation_diagnostics_and_params():
    assert not validate("class S(Strategy)\n    pass")["ok"]  # syntax error carries a line
    assert validate("class S(Strategy):\n    pass")["diagnostics"][0]["severity"] == "warning"  # no on_bar
    assert not validate("x = 1")["ok"]
    v = validate("import math\nclass S(Strategy):\n    params = {'a': 1, 'b': 2.5}\n    def on_bar(self, ctx): pass\n")
    assert v["ok"] and v["params"] == {"a": 1, "b": 2.5} and v["class_name"] == "S"


def test_unknown_param_override_is_rejected():
    with pytest.raises(ScriptError, match="unknown param"):
        run_backtest(bars([FLAT, FLAT]), ScriptStrategy(load_strategy("class S(Strategy):\n    params = {'a': 1}\n    def on_bar(self, ctx): pass\n"), {"zzz": 1}), cfg(), TF)


def test_ctx_is_read_only():
    class W(Strategy):
        def on_bar(self, ctx):
            with pytest.raises(AttributeError):
                ctx.equity = 1
            with pytest.raises(AttributeError):
                ctx.history.close = []
    run(W, [FLAT, FLAT])


@pytest.mark.parametrize("key", sorted(LIB_TITLES))
def test_every_library_script_validates_and_runs(key):
    src = (LIB_DIR / f"{key}.py").read_text()
    v = validate(src)
    assert v["ok"] and not v["diagnostics"], v
    res, _ = run(src, walk(3000, 11), slippage_ticks=1)
    assert res.stats["candles"] == 3000
