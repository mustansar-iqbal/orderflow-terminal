import pytest
from app.backtest.engine import run_backtest
from app.backtest.strategies import make
from app.backtest.types import Candle, Config

TF = 300_000


def zigzag(n=400):
    """Deterministic saw-tooth so Supertrend flips often."""
    out, px = [], 100.0
    for i in range(n):
        px += 1.5 if (i // 20) % 2 == 0 else -1.5
        out.append(Candle(i * TF, px - 0.3, px + 1, px - 1, px, 1.0))
    return out


def test_reverse_is_exact_mirror_of_original():
    cfg = Config(slippage_ticks=0, min_notional=0)
    o = run_backtest(zigzag(), make("supertrend_rev", {"reverse": False}), cfg, TF).trades
    r = run_backtest(zigzag(), make("supertrend_rev", {"reverse": True}), cfg, TF).trades
    assert o and r
    assert {t["tag"] for t in o} <= {"st_buy_flip", "st_sell_flip"}
    assert all(t["side"] == ("long" if t["tag"] == "st_buy_flip" else "short") for t in o)
    assert all(t["side"] == ("short" if t["tag"] == "st_buy_flip" else "long") for t in r)


def test_balance_chain_matches_net_pnl():
    t = run_backtest(zigzag(), make("supertrend_rev"), Config(slippage_ticks=1, min_notional=0), TF).trades
    assert len(t) > 2 and t[0]["balance_before"] == 1000
    for a, b in zip(t, t[1:]):
        assert b["balance_before"] == a["balance_after"]
    assert all(x["balance_after"] - x["balance_before"] == pytest.approx(x["net_pnl"]) for x in t)
