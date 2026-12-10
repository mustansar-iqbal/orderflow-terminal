"""Strategy Lab SDK / policy edge paths: read-only views, argument validation, multi-position aggregation, log cap and validator diagnostics."""
from __future__ import annotations

import pytest

from app.backtest.engine import run_backtest
from app.backtest.types import Candle, Config
from app.lab.sdk import Bar, Bars, Position, Rec, ScriptError, ScriptStrategy, Series, Strategy
from app.lab.validate import load_strategy, validate

TF = 300_000
FLAT = (100, 101, 99, 100)


def bars(rows):
    return [Candle(i * TF, *r, 1.0) for i, r in enumerate(rows)]


def cfg(**kw) -> Config:
    base = dict(initial_capital=1000, risk_pct=1.0, commission_pct=0.05, slippage_ticks=0, tick_size=0.1, qty_step=0.001, min_notional=0, leverage=10, limit_penetration_ticks=0)
    return Config(**{**base, **kw})


def run(cls, rows, **kw):
    strat = ScriptStrategy(cls)
    return run_backtest(bars(rows), strat, cfg(**kw), TF), strat


def probe(fn, rows=(FLAT, FLAT, FLAT), **kw):
    """Run `fn(ctx)` on every bar and collect what it returns."""
    out: list = []

    class P(Strategy):
        def on_bar(self, ctx):
            out.append(fn(ctx))
    run(P, list(rows), **kw)
    return out


# ---------------------------------------------------------------- value objects
def test_series_iteration_and_last():
    s = Series([1, 2, 3])
    assert list(s) == [1, 2, 3] and s.last(2) == [2, 3] and s.last(0) == [] and s[0:2] == [1, 2]


def test_bar_session_and_repr():
    b = Bar(0, 0, 1, 2, 0.5, 1.5, 3)  # epoch = 00:00 UTC
    assert b.session == "off_hours" and "Bar(1970-01-01T00:00:00+00:00" in repr(b)


def test_bars_slice_and_iteration():
    cols = {k: [1.0, 2.0, 3.0] for k in ("timestamp", "open", "high", "low", "close", "volume")}
    b = Bars(cols)
    assert [x.close for x in b[1:]] == [2.0, 3.0] and [x.index for x in b] == [0, 1, 2]


def test_rec_attribute_key_dict_and_repr():
    r = Rec({"a": 1})
    assert r.a == 1 and r["a"] == 1 and r.to_dict() == {"a": 1} and "Rec(" in repr(r)
    with pytest.raises(AttributeError):
        r.missing


def test_position_repr_and_flat_state():
    assert "Position(long, qty=1" in repr(Position("long", 1, 100, 99, 101)) and not Position() and Position().is_flat


# ---------------------------------------------------------------- ctx behaviour
def test_costs_exposes_execution_assumptions():
    (c, *_) = probe(lambda ctx: ctx.costs)
    assert c.commission_pct == 0.05 and c.leverage == 10 and c.max_concurrent == 1


def test_indicator_argument_validation():
    for fn, msg in ((lambda c: c.sma(0), "period"), (lambda c: c.sma(True), "period"), (lambda c: c.sma(3, source="vwap"), "unknown source"),
                    (lambda c: c.sma(3, shift=-1), "shift"), (lambda c: c.sma(3, shift=1.5), "shift")):
        with pytest.raises(ScriptError, match=msg):
            probe(fn)


def test_order_placement_rules():
    with pytest.raises(ScriptError, match="cannot be placed in initialize"):
        class I(Strategy):
            def initialize(self, ctx):
                ctx.buy(stop=95)
        run(I, [FLAT])
    with pytest.raises(ScriptError, match="more than 20 order actions"):
        probe(lambda c: [c.close_position() for _ in range(21)])
    with pytest.raises(ScriptError, match="side must be"):
        probe(lambda c: c.close_position(side="both"))


def test_take_profit_before_entry_applies_to_the_entry():
    class T(Strategy):
        def on_bar(self, ctx):
            if ctx.bar_index == 0:
                ctx.take_profit(110)
                ctx.buy(stop=95)
    res, _ = run(T, [FLAT, (100, 111, 99, 105)])
    assert res.trades[0]["exit_reason"] == "take_profit" and res.trades[0]["exit_price"] == 110


def test_multiple_open_positions_are_netted():
    seen = []

    class M(Strategy):
        def on_bar(self, ctx):
            if ctx.bar_index == 0:
                ctx.buy(stop=95, qty=2)
            if ctx.bar_index == 1:
                ctx.sell(stop=105, qty=1)
            if ctx.bar_index == 3:
                p = ctx.position
                seen.append((len(ctx.positions), p.side, p.qty, p.entry_price, p.stop))
    run(M, [FLAT] * 5, max_concurrent=2, risk_pct=5)
    assert seen == [(2, "long", 1.0, 100.0, None)]  # 2 long - 1 short = 1 long; weighted entry; no single stop/target


def test_script_log_buffer_is_bounded():
    class L(Strategy):
        def on_bar(self, ctx):
            for i in range(300):
                ctx.log(i)
    _, st = run(L, [FLAT, FLAT, FLAT])
    assert len(st.logs) == 500


# ---------------------------------------------------------------- validator
def test_validate_rejects_oversized_source():
    v = validate("x" * 200_001)
    assert not v["ok"] and "200 kB" in v["diagnostics"][0]["message"]


def test_validate_import_forms_and_class_count():
    ok = validate("from math import floor\nclass S(Strategy):\n    def on_bar(self, ctx): pass\n")
    assert ok["ok"] and ok["diagnostics"] == []
    two = validate("class A(Strategy):\n    def on_bar(self, ctx): pass\nclass B(Strategy):\n    def on_bar(self, ctx): pass\n")
    assert not two["ok"] and "only one Strategy subclass" in two["diagnostics"][0]["message"]


@pytest.mark.parametrize("value", ["foo()", "[1, 2]"])
def test_validate_requires_literal_dict_params(value):
    v = validate(f"class S(Strategy):\n    params = {value}\n    def on_bar(self, ctx): pass\n")
    assert not v["ok"] and "literal dict" in v["diagnostics"][0]["message"] and v["params"] == {}


def test_allowed_import_resolves_inside_the_sandbox():
    cls = load_strategy("import math\nclass S(Strategy):\n    k = math.floor(2.7)\n    def on_bar(self, ctx): pass\n")
    assert cls.k == 2


def test_load_strategy_requires_exactly_one_subclass():
    with pytest.raises(ValueError, match="exactly one class"):
        load_strategy("class A(Strategy):\n    def on_bar(self, ctx): pass\nclass B(A):\n    def on_bar(self, ctx): pass\n")
