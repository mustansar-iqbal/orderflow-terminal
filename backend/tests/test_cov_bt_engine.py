"""Edge paths of the strategy registry, the base/classic/ICT strategies and the execution engine (rejections, side filters, magnifier, liquidation clamp)."""
from __future__ import annotations

import pytest

from app.backtest.engine import Engine, run_backtest
from app.backtest.strategies import REGISTRY, catalog, make
from app.backtest.strategies.base import Ctx, Strategy
from app.backtest.strategies.classic import RISK, Classic
from app.backtest.types import Candle, Config, Entry, MoveStop, MoveTarget

TF = 300_000
FLAT = (100, 100.5, 99.5, 100)
CTX = Ctx(1000.0, (), 0, Config())


def bars(rows, t0=0):
    return [Candle(t0 + i * TF, *r, 1.0) for i, r in enumerate(rows)]


class Script(Strategy):
    """Emits fixed actions after the close of candle index k."""

    def __init__(self, plan):
        self.plan = plan
        super().__init__()

    def on_candle(self, bar, ctx):
        return self.plan.get(bar.t // TF, [])


def cfg(**kw) -> Config:
    base = dict(initial_capital=1000, risk_pct=1.0, commission_pct=0.05, slippage_ticks=0, tick_size=0.1, qty_step=0.001, min_notional=0, leverage=10, limit_penetration_ticks=0)
    return Config(**{**base, **kw})


def run(rows, plan, **kw):
    sub = kw.pop("sub", None)
    return run_backtest(bars(rows), Script(plan), cfg(**kw), TF, **({"sub_candles": sub, "sub_tf_ms": 60_000} if sub else {}))


# ---------------------------------------------------------------- registry + strategy plumbing
def test_registry_make_rejects_unknown_id_and_catalog_lists_all():
    with pytest.raises(ValueError, match="unknown strategy"):
        make("nope")
    assert {c["id"] for c in catalog()} == set(REGISTRY)


def test_abstract_strategy_hooks_raise():
    class Bare(Classic):
        schema = RISK

    with pytest.raises(NotImplementedError):
        Strategy().on_candle(Candle(0, 1, 1, 1, 1, 1), CTX)
    with pytest.raises(NotImplementedError):
        Bare().on_candle(Candle(0, 1, 1, 1, 1, 1), CTX)


def test_classic_levels_and_entry_guards():
    s = make("ema_cross", {"cooldown_bars": 3})
    assert s.levels("long", 100.0) is None  # ATR not warmed up: no stop distance, no order
    bar = Candle(0, 100, 101, 99, 100, 1)  # 00:00 UTC
    assert s.enter("long", bar, "t") == []  # no stop distance yet -> no entry, cooldown not consumed
    for _ in range(20):
        s.atr.update(101, 99, 100)
    s.n = 10
    assert s.enter("long", bar, "t")[0].side == "long"
    assert s.enter("long", bar, "t") == []  # cooldown after a signal
    asia_only = make("ema_cross", {"session": "ny_pm"})
    for _ in range(20):
        asia_only.atr.update(101, 99, 100)
    assert asia_only.enter("long", bar, "t") == []  # outside the allowed session


@pytest.mark.parametrize("op, left, right, expected", [(">", 101.0, 100.0, True), (">", 99.0, 100.0, False), ("<", 99.0, 100.0, True), ("<", 101.0, 100.0, False)])
def test_custom_strategy_comparison_operators(op, left, right, expected):
    s = make("custom", {"long_left": "close", "long_op": op, "long_right": str(right)})
    assert s._holds("long", {"close": left}, None) is expected


def test_ict_sweep_without_opposite_swing_and_fvg_before_data():
    s = make("ict_silver_bullet", {"swing_len": 1})
    s.hi = [[0, 105.0, False]]  # a confirmed high but no prior swing low to break
    s._sweep(5, Candle(0, 100, 106, 99, 100, 1))
    assert s.state == 0 and s.hi[0][2] is True  # swept (consumed) yet no setup
    s.bias, s.disp_i = -1, 0
    assert s._fvg(1) is None  # needs a 3-candle window


# ---------------------------------------------------------------- engine
def test_log_buffer_is_bounded():
    eng = Engine(bars([FLAT]), Script({}), cfg(), TF)
    for i in range(600):
        eng._log(str(i))
    assert len(eng.res.logs) == 500


def test_market_entry_at_or_beyond_stop_is_rejected():
    r = run([FLAT, FLAT, FLAT], {0: [Entry("long", stop=100.5)]})
    assert r.trades == [] and r.stats["rejected_orders"] == 1 and any("not beyond stop" in m for m in r.logs)


def test_size_below_minimum_notional_is_rejected():
    r = run([FLAT, FLAT, FLAT], {0: [Entry("long", stop=99)]}, min_notional=1_000_000)
    assert r.trades == [] and r.stats["rejected_orders"] == 1 and any("below minimum" in m for m in r.logs)


def test_partials_too_small_for_the_step_are_dropped():
    r = run([FLAT, FLAT, (100, 100.2, 98.5, 99), FLAT], {0: [Entry("long", stop=99, partials=((101, 0.00001),))]})
    assert len(r.trades) == 1 and r.trades[0]["exit_reason"] == "stop_loss"


def test_gapped_partial_fills_at_open_and_position_stays_open():
    r = run([FLAT, FLAT, (101.5, 101.8, 101.2, 101.6), FLAT], {0: [Entry("long", stop=99, take_profit=110, partials=((101, 0.5),))]})
    t = r.trades[0]
    assert t["exit_reason"] == "end_of_data"  # only half closed at the gap, remainder carried to the end
    assert t["exit_price"] == pytest.approx((101.5 * 5 + 100 * 5) / 10)  # 5 @ gap open 101.5, 5 @ final close 100


def test_move_stop_and_target_for_the_other_side_do_not_touch_the_position():
    r = run([FLAT, FLAT, FLAT, (100, 100.2, 98.5, 99), FLAT],
            {0: [Entry("long", stop=99, take_profit=105)], 1: [MoveStop(99.9, "short"), MoveTarget(100.1, "short")]})
    t = r.trades[0]
    assert t["exit_reason"] == "stop_loss" and t["exit_price"] == 99  # stop was never moved to 99.9


def test_move_target_replaces_take_profit_for_matching_side():
    r = run([FLAT, FLAT, FLAT, (100, 101.2, 99.9, 101), FLAT], {0: [Entry("long", stop=99, take_profit=110)], 1: [MoveTarget(101.0, "long")]})
    assert r.trades[0]["exit_reason"] == "take_profit" and r.trades[0]["exit_price"] == 101


def test_limit_fill_rejected_when_gap_opens_beyond_stop():
    r = run([FLAT, (97, 97.5, 96.5, 97), FLAT], {0: [Entry("long", limit=99.0, stop=98)]})
    assert r.trades == [] and r.stats["rejected_orders"] == 1


def test_limit_with_stop_on_wrong_side_is_rejected_at_enqueue():
    r = run([FLAT, FLAT, FLAT], {0: [Entry("long", limit=99.0, stop=100.0)]})
    assert r.trades == [] and r.stats["rejected_orders"] == 1 and any("wrong side of limit" in m for m in r.logs)


def test_magnifier_flat_subcandles_that_never_reach_the_stop_leave_position_open():
    sub = [Candle(600_000 + i * 60_000, 100, 100.2, 99.8, 100, 1.0) for i in range(5)]  # contradicts the parent bar: neither stop nor target reached
    r = run([FLAT, FLAT, (100, 103, 98.5, 101), FLAT], {0: [Entry("long", stop=99, take_profit=102)]}, sub=sub)
    t = r.trades[0]
    assert t["exit_reason"] == "end_of_data" and t["ambiguity"] == "resolved_with_1m_candles"


def test_limit_order_filled_inside_a_subcandle_then_target_hit_later_in_the_same_bar():
    path = [(100, 100.2, 99.5, 100), (100, 100, 98.9, 99.2), (99.2, 101.5, 99.1, 101.2), (101.2, 101.4, 101, 101.3), (101.3, 101.4, 101, 101.3)]
    sub = [Candle(300_000 + i * 60_000, *p, 1.0) for i, p in enumerate(path)]
    r = run([FLAT, (100, 101.5, 98.9, 101), FLAT], {0: [Entry("long", limit=99.0, stop=98, take_profit=101)]}, sub=sub)
    t = r.trades[0]
    assert t["entry_price"] == 99.0 and t["entry_t"] == 360_000 and t["exit_reason"] == "take_profit"  # fill candle's sub-bar, target only on a later sub-bar


def test_liquidation_loss_is_clamped_to_the_account_balance():
    class All(Script):
        def size_for(self, e, entry, ctx):
            return ctx.equity * ctx.cfg.leverage / entry

    rows = [FLAT, FLAT, FLAT, (100, 100, 85, 86), FLAT]
    # a heavy funding charge drives the balance below the margin that liquidation would take
    r = run_backtest(bars(rows), All({0: [Entry("long", stop=50)]}), cfg(commission_pct=0, risk_pct=1), TF, funding=[(2 * TF, 0.5)])
    t = r.trades[0]
    assert t["exit_reason"] == "liquidation" and t["balance_after"] == 0.0
