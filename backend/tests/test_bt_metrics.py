"""Metric formulas against hand-computed values, plus the cross-metric consistency invariants."""
from __future__ import annotations

import pytest

from app.backtest.engine import run_backtest
from app.backtest.metrics import compute, daily_returns, downsample, drawdown_series, max_drawdown, risk_of_ruin, sharpe_sortino
from app.backtest.types import Config

from .test_bt_strategies import TF, mk, walk
from app.backtest.strategies import make


def test_drawdown_and_equity_curve():
    eq = [100, 120, 90, 110, 60, 130]
    assert drawdown_series(eq) == pytest.approx([0, 0, -0.25, -10 / 120, -0.5, 0])
    assert max_drawdown(eq) == (60, 0.5)  # peak 120 -> trough 60
    assert max_drawdown([100, 101, 102]) == (0, 0)


def T(net, side="long", r=None, sess="ny_am", t=0, hold=300_000):
    return {"net_pnl": net, "side": side, "r_multiple": net / 10 if r is None else r, "session": sess, "entry_t": t, "exit_t": t + hold, "fees": 1.0,
            "slippage": 0.5, "funding": 0.0, "gross_pnl": net + 1.5, "ambiguous": False, "ambiguity": ""}


def test_trade_statistics_hand_computed():
    trades = [T(30), T(-10, "short"), T(-10), T(20, "short"), T(-10), T(-10)]
    cfg = Config(initial_capital=1000)
    curve = [[i * 86_400_000, e] for i, e in enumerate([1000, 1030, 1020, 1010, 1030, 1020, 1010])]
    m = compute(trades, curve, cfg, TF)
    pr, tr, rk = m["profitability"], m["trading"], m["risk"]
    assert pr["net_profit"] == 10 and pr["gross_profit"] == 50 and pr["gross_loss"] == -40 and pr["profit_factor"] == pytest.approx(1.25)
    assert pr["final_equity"] == 1010 and pr["net_profit_pct"] == pytest.approx(1.0)
    assert (tr["total_trades"], tr["winning_trades"], tr["losing_trades"]) == (6, 2, 4)
    assert tr["win_rate"] == pytest.approx(1 / 3) and tr["avg_win"] == 25 and tr["avg_loss"] == -10 and tr["expectancy"] == pytest.approx(10 / 6)
    assert tr["avg_rr_realized"] == pytest.approx(2.5) and tr["largest_win"] == 30 and tr["largest_loss"] == -10 and tr["avg_holding_minutes"] == 5
    assert rk["max_consecutive_losses"] == 2 and rk["max_consecutive_wins"] == 1
    assert rk["max_drawdown"] == 20 and rk["max_drawdown_pct"] == pytest.approx(20 / 1030 * 100)
    assert rk["recovery_factor"] == pytest.approx(10 / 20)
    assert m["costs"]["commissions"] == 6 and m["costs"]["slippage"] == 3
    assert m["by_side"]["short"]["trades"] == 2 and m["by_side"]["short"]["net_pnl"] == 10


def test_sharpe_sortino_formula():
    r = [0.01, -0.01, 0.02, 0.0]
    m = sum(r) / 4
    sd = (sum((x - m) ** 2 for x in r) / 3) ** 0.5
    dd = (sum(min(x, 0) ** 2 for x in r) / 4) ** 0.5
    s, so = sharpe_sortino(r)
    assert s == pytest.approx(m / sd * 365 ** 0.5) and so == pytest.approx(m / dd * 365 ** 0.5)
    assert sharpe_sortino([0.01, 0.02]) == (None, None)  # too little data is reported as unknown, not zero


def test_daily_returns_uses_last_equity_of_each_utc_day():
    d = 86_400_000
    assert daily_returns([[0, 100], [d // 2, 110], [d, 121], [2 * d, 121]]) == pytest.approx([0.1, 0.0])


def test_risk_of_ruin_deterministic_and_sane():
    wins_only = [1.0] * 40
    assert risk_of_ruin(wins_only, 1.0) == 0.0
    ruin = risk_of_ruin([-1.0] * 40, 5.0)
    assert ruin == 1.0
    mix = [1, -1] * 20
    assert risk_of_ruin(mix, 2.0) == risk_of_ruin(mix, 2.0)
    assert risk_of_ruin([1.0] * 5, 1.0) is None  # <30 trades: no claim


def test_monthly_histogram_and_downsample_keep_worst_drawdown():
    m = compute([T(10, t=1_700_000_000_000), T(-5, t=1_700_000_000_000 + 40 * 86_400_000)], [[0, 1000], [1, 1010]], Config(), TF)
    assert [x["month"] for x in m["monthly"]] == ["2023-11", "2023-12"]
    assert sum(b["count"] for b in m["r_histogram"]) == 2
    curve = [[i, 1000.0] for i in range(5000)]
    curve[2500][1] = 800.0
    ds = downsample(curve, 100)
    assert len(ds["t"]) <= 100 and min(ds["drawdown_pct"]) == pytest.approx(-20.0)


def test_end_to_end_consistency_on_simulated_run():
    data, cfg = walk(4000, seed=3), Config(slippage_ticks=2, min_notional=0)
    res = run_backtest(data, make("ema_cross", {"fast": 5, "slow": 20}), cfg, TF)
    m = compute(res.trades, res.equity, cfg, TF)
    assert len(res.trades) > 5
    assert m["profitability"]["final_equity"] == pytest.approx(cfg.initial_capital + sum(t["net_pnl"] for t in res.trades))  # one P&L definition everywhere
    for t in res.trades:
        assert t["gross_pnl"] - t["slippage"] - t["fees"] - t["funding"] == pytest.approx(t["net_pnl"])
        assert t["entry_t"] <= t["exit_t"] and t["qty"] > 0 and t["stop"] and t["exit_reason"]
    assert m["costs"]["gross_pnl_before_costs"] - m["costs"]["slippage"] - m["costs"]["commissions"] - m["costs"]["funding"] == pytest.approx(m["costs"]["net_pnl_after_costs"])
