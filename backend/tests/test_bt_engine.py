"""Deterministic execution tests: every expected number below is hand-computed from the dataset, not read back from the engine."""
from __future__ import annotations

import pytest

from app.backtest.engine import Cancelled, run_backtest
from app.backtest.strategies.base import Ctx, Strategy, risk_qty
from app.backtest.types import Candle, Close, Config, Entry, MoveStop

TF = 300_000


def bars(rows, t0=0, tf=TF):
    """rows of (o,h,l,c); consecutive timestamps."""
    return [Candle(t0 + i * tf, *r, 1.0) for i, r in enumerate(rows)]


class Script(Strategy):
    """Emits fixed actions after the close of candle index k."""
    def __init__(self, plan):
        self.plan = plan
        super().__init__()

    def on_candle(self, bar, ctx: Ctx):
        return self.plan.get(bar.t // TF, [])


def cfg(**kw) -> Config:
    base = dict(initial_capital=1000, risk_pct=1.0, commission_pct=0.05, slippage_ticks=0, tick_size=0.1, qty_step=0.001, min_notional=0,
                leverage=10, limit_penetration_ticks=0)
    base.update(kw)
    return Config(**base)


def run(rows, plan, **kw):
    sub = kw.pop("sub", None)
    c = cfg(**kw)
    return run_backtest(bars(rows), Script(plan), c, TF, **({"sub_candles": sub, "sub_tf_ms": 60_000} if sub else {}))


FLAT = (100, 100.5, 99.5, 100)


def test_position_sizing_risk_based():
    assert risk_qty(1000, 100, 99, 1.0) == pytest.approx(10.0)
    assert risk_qty(1000, 100, 100, 1.0) == 0.0  # zero stop distance
    r = run([FLAT, FLAT, (100, 102.5, 99.9, 102), FLAT], {0: [Entry("long", stop=99, take_profit=102)]})
    t = r.trades[0]
    assert t["qty"] == pytest.approx(10.0)  # 1% of 1000 = 10 risk / 1.0 stop distance


def test_long_take_profit_with_commission():
    r = run([FLAT, FLAT, (100, 102.5, 99.9, 102), FLAT], {0: [Entry("long", stop=99, take_profit=102)]})
    t = r.trades[0]
    assert (t["entry_price"], t["exit_price"], t["exit_reason"]) == (100, 102, "take_profit")
    assert t["fees"] == pytest.approx(100 * 10 * 0.0005 + 102 * 10 * 0.0005)  # 0.5 + 0.51
    assert t["gross_pnl"] == pytest.approx(20.0)
    assert t["net_pnl"] == pytest.approx(20 - 1.01)
    assert t["r_multiple"] == pytest.approx((20 - 1.01) / 10)
    assert r.equity[-1][1] == pytest.approx(1000 + 18.99)


def test_short_take_profit_and_stop():
    r = run([FLAT, FLAT, (100, 100.2, 97.9, 98), FLAT], {0: [Entry("short", stop=101, take_profit=98)]})
    t = r.trades[0]
    assert (t["side"], t["exit_price"], t["exit_reason"]) == ("short", 98, "take_profit")
    assert t["gross_pnl"] == pytest.approx(20.0)
    r = run([FLAT, FLAT, (100, 101.5, 99.9, 101), FLAT], {0: [Entry("short", stop=101, take_profit=98)]})
    t = r.trades[0]
    assert (t["exit_price"], t["exit_reason"]) == (101, "stop_loss")
    assert t["gross_pnl"] == pytest.approx(-10.0)
    assert t["r_multiple"] == pytest.approx((-10 - (100 + 101) * 10 * 0.0005) / 10)


def test_slippage_is_adverse_and_accounted():
    # 2 ticks = 0.2. Long market fill 100.2, stop 99 -> dist 1.2 -> qty floor(10/1.2, 0.001)=8.333. Stop gets slippage too.
    r = run([FLAT, FLAT, (100, 100.5, 98.5, 99), FLAT], {0: [Entry("long", stop=99)]}, slippage_ticks=2)
    t = r.trades[0]
    q = 8.333
    assert t["entry_price"] == pytest.approx(100.2) and t["qty"] == pytest.approx(q)
    assert t["exit_price"] == pytest.approx(98.8)  # stop 99 - 0.2
    assert t["slippage"] == pytest.approx(0.2 * q + 0.2 * q)
    assert t["net_pnl"] == pytest.approx((98.8 - 100.2) * q - (100.2 + 98.8) * q * 0.0005)
    assert t["gross_pnl"] == pytest.approx(t["net_pnl"] + t["fees"] + t["slippage"])  # identity: gross - slip - fees - funding = net


def test_gap_through_stop_fills_at_open():
    r = run([FLAT, FLAT, (97, 98, 96, 97.5), FLAT], {0: [Entry("long", stop=99, take_profit=105)]})
    assert r.trades[0]["exit_price"] == 97  # worse than the stop: gap risk is not hidden


def test_same_candle_sl_tp_is_ambiguous_stop_first():
    r = run([FLAT, FLAT, (100, 103, 98.5, 101), FLAT], {0: [Entry("long", stop=99, take_profit=102)]})
    t = r.trades[0]
    assert t["exit_reason"] == "stop_loss" and t["ambiguous"] and t["ambiguity"] == "assumed_stop_first"


def test_same_candle_sl_tp_resolved_with_lower_timeframe():
    # 5m candle index 2 spans 600000..900000; 1m path goes UP to the target first, then down through the stop.
    path = [(100, 101, 100, 101), (101, 102.5, 101, 102.2), (102.2, 102.3, 100, 100.5), (100.5, 100.6, 98.5, 99), (99, 99.5, 98.8, 99)]
    sub = [Candle(600_000 + i * 60_000, *p, 1.0) for i, p in enumerate(path)]
    r = run([FLAT, FLAT, (100, 103, 98.5, 101), FLAT], {0: [Entry("long", stop=99, take_profit=102)]}, sub=sub)
    t = r.trades[0]
    assert t["exit_reason"] == "take_profit" and t["ambiguity"] == "resolved_with_1m_candles"


def test_incomplete_lower_timeframe_set_is_not_used():
    sub = [Candle(600_000, 100, 102.5, 100, 102.2, 1.0)]  # 1 of 5 sub-candles
    r = run([FLAT, FLAT, (100, 103, 98.5, 101), FLAT], {0: [Entry("long", stop=99, take_profit=102)]}, sub=sub)
    assert r.trades[0]["ambiguity"] == "assumed_stop_first"


def test_limit_order_fill_and_penetration_rule():
    plan = {0: [Entry("long", limit=99.0, stop=98, take_profit=101)]}
    # touch only (low == limit) with 1 tick penetration required -> no fill
    r = run([FLAT, (100, 100.2, 99.0, 100), FLAT, FLAT], plan, limit_penetration_ticks=1, risk_pct=1)
    assert r.trades == []
    # trades through -> fills AT the limit, no slippage, then target on later candle
    r = run([FLAT, (100, 100.2, 98.9, 99.5), (99.5, 101.2, 99.4, 101), FLAT], plan, limit_penetration_ticks=1, slippage_ticks=2)
    t = r.trades[0]
    assert t["entry_price"] == 99.0 and t["exit_price"] == 101 and t["exit_reason"] == "take_profit"


def test_limit_fill_candle_ignores_target_but_honours_stop():
    plan = {0: [Entry("long", limit=99.0, stop=98, take_profit=101)]}
    # candle 1 dips to the limit AND spikes to the target: the spike may have come first -> not counted
    r = run([FLAT, (100, 101.5, 98.9, 100), FLAT, FLAT], plan)
    assert r.trades[0]["exit_reason"] == "end_of_data"
    # candle 1 fills the limit and then reaches the stop: stop counts
    r = run([FLAT, (100, 100.2, 97.5, 98), FLAT], plan)
    assert r.trades[0]["exit_reason"] == "stop_loss" and r.trades[0]["entry_price"] == 99.0


def test_limit_gap_fills_at_open_when_better():
    r = run([FLAT, (98.5, 99.5, 98.2, 99), FLAT], {0: [Entry("long", limit=99.0, stop=97, take_profit=120)]})
    assert r.trades[0]["entry_price"] == 98.5


def test_limit_order_expires():
    plan = {0: [Entry("long", limit=90.0, stop=89, expire_bars=2)]}
    r = run([FLAT, FLAT, FLAT, (90, 90.5, 85, 88), FLAT], plan)
    assert r.trades == [] and r.stats["expired_orders"] == 1  # candles 1,2 tried; candle 3 would have filled but order is gone


def test_partial_exit_then_stop():
    r = run([FLAT, FLAT, (100, 101.2, 99.8, 101), (101, 101.1, 98.5, 99)],
            {0: [Entry("long", stop=99, take_profit=104, partials=((101, 0.5),))]})
    t = r.trades[0]
    # 5 @101 (+5) then 5 stopped @99 (-5): vwap exit 100
    assert t["exit_price"] == pytest.approx(100.0) and t["gross_pnl"] == pytest.approx(0.0) and t["exit_reason"] == "stop_loss"


def test_liquidation_before_distant_stop():
    # leverage 10, maint 0.4% -> liq = 100*(1-0.1+0.004)=90.4 ; stop at 80 is beyond liquidation
    r = run([FLAT, FLAT, (100, 100, 85, 86), FLAT], {0: [Entry("long", stop=80)]}, risk_pct=0.5, max_exposure_pct=100)
    t = r.trades[0]
    assert t["exit_reason"] == "liquidation" and t["exit_price"] == pytest.approx(90.4)


def test_exposure_cap_limits_quantity():
    # risk sizing wants 1000 units (stop 0.01 away); cap = equity*leverage/(1+leverage*fee)/price so the entry fee also fits in margin
    r = run([FLAT, FLAT, FLAT], {0: [Entry("long", stop=99.99)]})
    assert r.trades[0]["qty"] == pytest.approx(1000 * 10 / (1 + 10 * 0.0005) / 100, abs=0.001)


def test_funding_paid_by_longs_received_by_shorts():
    rows = [FLAT] * 6
    f = [(2 * TF, 0.0001)]
    for side, sign in (("long", 1), ("short", -1)):
        stop = 90 if side == "long" else 110
        r = run_backtest(bars(rows), Script({0: [Entry(side, stop=stop)]}), cfg(risk_pct=1.0), TF, funding=f)
        t = r.trades[0]
        assert t["funding"] == pytest.approx(sign * t["qty"] * 100 * 0.0001)
        assert t["net_pnl"] == pytest.approx(t["gross_pnl"] - t["fees"] - t["funding"] - t["slippage"])


def test_funding_not_charged_to_position_opened_on_that_candle():
    r = run_backtest(bars([FLAT] * 4), Script({0: [Entry("long", stop=90)]}), cfg(), TF, funding=[(1 * TF, 0.01)])
    assert r.trades[0]["funding"] == 0  # entered at the open of candle 1 == funding instant


def test_missing_candles_are_never_filled():
    rows = bars([FLAT] * 5)
    del rows[2]  # hole
    r = run_backtest(rows, Script({0: [Entry("long", limit=50, stop=49, expire_bars=50)], 1: []}), cfg(), TF)
    assert r.stats["gaps"] == 1 and len(r.equity) == 4  # no synthetic candle in the curve; pending order dropped at the hole


def test_unsorted_or_duplicate_candles_rejected():
    rows = bars([FLAT] * 3)
    with pytest.raises(ValueError):
        run_backtest([rows[0], rows[0], rows[1]], Script({}), cfg(), TF)


def test_close_signal_exits_at_next_open_and_move_stop():
    r = run([FLAT, FLAT, (101, 101.5, 100.8, 101), FLAT], {0: [Entry("long", stop=99)], 1: [Close("reverse")]})
    t = r.trades[0]
    assert t["exit_price"] == 101 and t["exit_reason"] == "reverse"  # decided at close of candle 1, filled at open of candle 2
    r = run([FLAT, FLAT, FLAT, (100, 100.2, 99.4, 99.5), FLAT], {0: [Entry("long", stop=95)], 1: [MoveStop(99.5)]})
    assert r.trades[0]["exit_reason"] == "stop_loss_moved" and r.trades[0]["exit_price"] == 99.5


def test_max_concurrent_blocks_second_position():
    r = run([FLAT] * 5, {0: [Entry("long", stop=90)], 1: [Entry("long", stop=90)]})
    assert r.stats["skipped_signals"] == 1 and len(r.trades) == 1
    r = run([FLAT] * 5, {0: [Entry("long", stop=90)], 1: [Entry("long", stop=90)]}, max_concurrent=2, risk_pct=0.5)
    assert len(r.trades) == 2


def test_determinism_and_cancel():
    plan = {0: [Entry("long", stop=99, take_profit=102)]}
    rows = [FLAT, FLAT, (100, 102.5, 99.9, 102), FLAT]
    assert run(rows, plan).trades == run(rows, plan).trades
    with pytest.raises(Cancelled):
        run_backtest(bars([FLAT] * 3), Script({}), cfg(), TF, should_cancel=lambda: True)


def test_liquidation_loses_exactly_the_margin_and_blowup_stops_or_reloads():
    # 100% allocation at 10x: one liquidation wipes the account (margin = balance). Margin lost = notional/leverage.
    class All(Script):
        def size_for(self, e, entry, ctx):
            return ctx.equity * ctx.cfg.leverage / entry
    rows = [FLAT, FLAT, (100, 100, 85, 86), FLAT, FLAT, FLAT]
    plan = {0: [Entry("long", stop=50)], 3: [Entry("long", stop=50)]}
    for reload, blowups, trades in ((0.0, 1, 1), (500.0, 1, 2)):
        r = run_backtest(bars(rows), All(plan), cfg(commission_pct=0, reload_capital=reload, min_notional=10), TF)
        assert r.trades[0]["exit_reason"] == "liquidation" and r.trades[0]["net_pnl"] == pytest.approx(-1000, abs=1e-6)
        assert r.stats["blowups"] == blowups and len(r.trades) == trades
        assert r.stats["topups_total"] == reload
