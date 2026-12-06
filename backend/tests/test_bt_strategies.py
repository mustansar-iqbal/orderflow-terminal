"""Strategy behaviour on hand-built candles + look-ahead (causality) guarantees on seeded random data."""
from __future__ import annotations

import random
from datetime import datetime, timezone

import pytest

from app.backtest.engine import run_backtest
from app.backtest.strategies import REGISTRY, make
from app.backtest.strategies.base import Ctx
from app.backtest.types import Candle, Config

TF = 300_000
# 2026-01-12 14:05 UTC: candle index 11 opens 15:00 UTC = 10:00 New York (EST) = start of the NY AM Silver Bullet window
T0 = int(datetime(2026, 1, 12, 14, 5, tzinfo=timezone.utc).timestamp() * 1000)
CHOP = (102.3, 102.5, 101.9, 102.3)
SB = dict(swing_len=1, atr_len=3, disp_atr_mult=0.8, fvg_min_atr=0.1, sessions=["ny_am"], liq_lookback=20)
SHORT_SETUP = [  # idx: 0-2 warmup, 5 swing high 103, 7 swing low 101.2, 9 sweeps 103, 10 MSS+displacement, 11 completes the FVG
    (100, 100.5, 99.5, 100), (100, 100.5, 99.5, 100), (100, 100.5, 99.5, 100), (100, 101.0, 99.8, 100.8), (100.8, 102.0, 100.6, 101.8),
    (101.8, 103.0, 101.5, 102.5), (102.5, 102.8, 101.8, 102.0), (102.0, 102.6, 101.2, 101.5), (101.5, 102.2, 101.4, 102.0),
    (102.0, 103.5, 101.9, 102.3), (102.3, 102.5, 100.0, 100.2), (100.2, 100.8, 99.6, 100.0),
]
FILL_AND_TP = [(100.0, 101.5, 99.9, 101.0), (101.0, 101.2, 96.0, 97.0), (97, 97.5, 96.5, 97)]


def mk(rows, t0=T0):
    return [Candle(t0 + i * TF, *r, 1.0) for i, r in enumerate(rows)]


def cfg(**kw):
    return Config(**{**dict(slippage_ticks=0, min_notional=0, limit_penetration_ticks=1), **kw})


def test_ict_sequence_produces_exact_short_setup():
    r = run_backtest(mk(SHORT_SETUP + FILL_AND_TP), make("ict_silver_bullet", SB), cfg(), TF)
    assert len(r.trades) == 1
    t = r.trades[0]
    assert t["side"] == "short" and t["tag"] == "sb_ny_am" and t["session"] == "ny_am"
    assert t["entry_price"] == pytest.approx(101.35)  # 50% of FVG [100.8, 101.9]
    assert t["meta"]["sweep_extreme"] == 103.5 and (t["meta"]["fvg_low"], t["meta"]["fvg_high"]) == (100.8, 101.9)
    assert 103.5 < t["stop"] < 104  # liquidity based: beyond the sweep extreme plus ATR buffer
    assert 101.35 - t["take_profit"] == pytest.approx(2 * (t["stop"] - 101.35))  # rr = 2
    assert t["exit_reason"] == "take_profit" and t["exit_price"] == pytest.approx(t["take_profit"])


def test_ict_stages_need_not_share_a_candle_but_obey_validity_windows():
    spread = SHORT_SETUP[:10] + [CHOP, CHOP] + SHORT_SETUP[10:]  # MSS+displacement 3 candles after the sweep
    assert len(run_backtest(mk(spread + FILL_AND_TP), make("ict_silver_bullet", {**SB, "mss_valid_bars": 6}), cfg(), TF).trades) == 1
    assert run_backtest(mk(spread + FILL_AND_TP), make("ict_silver_bullet", {**SB, "mss_valid_bars": 1}), cfg(), TF).trades == []


def test_ict_needs_window_and_min_fvg():
    shifted = mk(SHORT_SETUP + FILL_AND_TP, T0 - 6 * 3_600_000)  # same shape, outside every window
    assert run_backtest(shifted, make("ict_silver_bullet", SB), cfg(), TF).trades == []
    assert run_backtest(mk(SHORT_SETUP + FILL_AND_TP), make("ict_silver_bullet", {**SB, "fvg_min_atr": 3.0}), cfg(), TF).trades == []


def test_ict_long_mirror_is_symmetric():
    m = lambda r: (200 - r[0], 200 - r[2], 200 - r[1], 200 - r[3])  # noqa: E731  mirror prices around 100
    r = run_backtest(mk([m(x) for x in SHORT_SETUP + FILL_AND_TP]), make("ict_silver_bullet", SB), cfg(), TF)
    t = r.trades[0]
    assert t["side"] == "long" and t["entry_price"] == pytest.approx(200 - 101.35) and t["exit_reason"] == "take_profit"


def test_param_validation_rejects_bad_input():
    for bad in ({"swing_len": 0}, {"rr": -1}, {"nope": 1}, {"sessions": ["tokyo"]}, {"rr": float("nan")}):
        with pytest.raises(ValueError):
            make("ict_silver_bullet", bad)
    with pytest.raises(ValueError):
        make("ema_cross", {"sl_mode": "magic"})
    with pytest.raises(ValueError):
        make("custom", {"long_right": "banana"})
    assert make("custom", {"long_right": "30"}).p["long_right"] == "30"


def walk(n=2500, seed=7, t0=T0):
    rnd, p, out = random.Random(seed), 100.0, []
    for i in range(n):
        o = p
        c = o * (1 + rnd.gauss(0, 0.002))
        h, l = max(o, c) * (1 + abs(rnd.gauss(0, 0.001))), min(o, c) * (1 - abs(rnd.gauss(0, 0.001)))
        out.append(Candle(t0 + i * TF, o, h, l, c, 1.0))
        p = c
    return out


LOOSE = {"ict_silver_bullet": dict(swing_len=2, disp_atr_mult=0.5, disp_body_ratio=0.4, fvg_min_atr=0.0, liq_lookback=60, mss_valid_bars=20,
                                   disp_valid_bars=5, fvg_valid_bars=10, entry_valid_bars=20, max_risk_atr=20, one_trade_per_window=False)}


@pytest.mark.parametrize("sid", sorted(REGISTRY))
def test_strategies_trade_and_never_look_ahead(sid):
    data = walk()
    mkstrat = lambda: make(sid, LOOSE.get(sid, {}))  # noqa: E731
    full = run_backtest(data, mkstrat(), cfg(), TF)
    assert len(full.trades) > 0, f"{sid} produced no trades on 2500 random candles"
    # (1) prefix invariance: the actions decided at candle i must not depend on candles after i
    k = 1200
    a, b = mkstrat(), mkstrat()
    ctx = Ctx(1000.0, (), 0, cfg())
    for i, c in enumerate(data):
        ra = a.on_candle(c, ctx)
        if i < k:
            assert ra == b.on_candle(c, ctx)
    # (2) engine level: rewrite the future after candle K -> everything decided/closed before K is unchanged
    tampered = data[:k] + [Candle(c.t, c.o * 3, c.h * 3.1, c.l * 2.9, c.c * 3, 1.0) for c in data[k:]]
    alt = run_backtest(tampered, mkstrat(), cfg(), TF)
    t_k = data[k].t
    assert [t for t in full.trades if t["exit_t"] < t_k] == [t for t in alt.trades if t["exit_t"] < t_k]
    assert full.equity[:k] == alt.equity[:k]
    assert run_backtest(data, mkstrat(), cfg(), TF).trades == full.trades  # deterministic
