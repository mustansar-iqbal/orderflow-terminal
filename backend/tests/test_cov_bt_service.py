"""Optimiser verdict warnings (with a stubbed evaluator so each branch is deterministic) and service-layer validation / warnings."""
from __future__ import annotations

import pytest

from app.backtest import optimize as opt_mod
from app.backtest import service
from app.backtest.data import Store, connect
from app.backtest.optimize import combos, optimize
from app.backtest.service import Prepared, RunSpec, StrategyRef, execute, prepare
from app.backtest.types import Candle, Config

TF = 300_000
T0 = 1_700_000_100_000 - 1_700_000_100_000 % TF


def candles(n: int) -> list[Candle]:
    return [Candle(T0 + i * TF, 100, 101, 99, 100, 1.0) for i in range(n)]


def summary(trades=30, net=10.0, score=1.0) -> dict:
    return {"trades": trades, "net_profit_pct": net, "max_drawdown_pct": 1.0, "profit_factor": 1.0, "win_rate": 0.5, "expectancy": 0.0, "sharpe": 0.0, "score": score}


def stub_evaluate(monkeypatch, test: dict):
    """1000 candles, train_frac 0.7, 2 folds: train window = 700, test window = 300, walk-forward windows = 333/334."""
    def fake(cs, funding, sid, params, cfg, tf, min_trades, dd_penalty):
        if len(cs) == 300:
            return dict(test)
        return summary(net=10.0, score=float(params["fast"]))  # best in-sample = highest `fast` = grid edge
    monkeypatch.setattr(opt_mod, "evaluate", fake)
    return optimize(candles(1000), [], "ema_cross", {}, {"fast": [5, 9, 13]}, Config(), TF, min_trades=20, folds=2, top_k=1)


def test_empty_grid_is_rejected():
    with pytest.raises(ValueError, match="grid is empty"):
        combos({}, {})


def test_verdict_warns_when_out_of_sample_has_too_few_trades(monkeypatch):
    r = stub_evaluate(monkeypatch, summary(trades=3, net=1.0, score=1.0))
    assert any("only 3 trades" in w for w in r["warnings"])
    assert any("grid edge" in w for w in r["warnings"])


def test_verdict_flags_likely_overfit_when_oos_loses(monkeypatch):
    r = stub_evaluate(monkeypatch, summary(net=-1.0, score=-1.0))
    assert any("OVERFITTING LIKELY" in w for w in r["warnings"])


def test_verdict_flags_possible_overfit_when_oos_score_collapses(monkeypatch):
    r = stub_evaluate(monkeypatch, summary(net=1.0, score=0.5))  # best train score is 13.0 -> 0.5 < half of it
    assert any("OVERFITTING POSSIBLE" in w for w in r["warnings"]) and not any("LIKELY" in w for w in r["warnings"])


# ---------------------------------------------------------------- service validation
BASE = {"start": T0, "end": T0 + 100 * TF, "interval": "5m", "strategies": [{"id": "ema_cross"}]}


@pytest.mark.parametrize("patch, msg", [
    ({"symbol": "bad/sym"}, "invalid symbol"),
    ({"interval": "7m"}, "interval must be one of"),
    ({"end": T0}, "end must be after start"),
    ({"end": T0 + 1_000_001 * TF}, "range too large"),
    ({"interval": "1d", "end": T0 + 999_999 * 86_400_000, "magnifier": True}, "bar magnifier"),
    ({"strategies": [{"id": "nope"}]}, "unknown strategy"),
])
def test_run_spec_rejects_invalid_input(patch, msg):
    with pytest.raises(ValueError, match=msg):
        RunSpec(**{**BASE, **patch})


# ---------------------------------------------------------------- prepare() warnings
class FakeFetcher:
    """Serves coverage straight from the local store; `override` patches the main-interval report, `funding` the funding report."""

    def __init__(self, store: Store, override: dict | None = None, funding: bool = True):
        self.store, self.override, self.funding, self.calls = store, override or {}, funding, []

    async def ensure(self, symbol, interval, start, end, refresh=False, on_page=None):
        self.calls.append(interval)
        cov = {**self.store.coverage(symbol, interval, start, end), "downloaded": 0, "integrity_errors": []}
        return {**cov, **self.override} if interval == "5m" else cov

    async def ensure_funding(self, symbol, start, end):
        return {"available": self.funding}


def seeded_store(n=20, hole: range = range(0), sub_n=0) -> Store:
    st = Store(connect(":memory:"))
    st.save("BTCUSDT", "5m", [[T0 + i * TF, 100, 101, 99, 100, 1] for i in range(n) if i not in hole])
    st.save("BTCUSDT", "1m", [[T0 + i * 60_000, 100, 101, 99, 100, 1] for i in range(sub_n)])
    return st


def spec(n=20, **kw) -> RunSpec:
    return RunSpec(**{**BASE, "end": T0 + n * TF, **kw})


async def test_prepare_with_no_candles_raises():
    with pytest.raises(ValueError, match="no candles"):
        await prepare(spec(), Store(connect(":memory:")), FakeFetcher(Store(connect(":memory:"))), lambda s, f: None)


async def test_prepare_reports_holes_integrity_errors_and_missing_funding():
    st = seeded_store(hole=range(5, 8))
    prep = await prepare(spec(), st, FakeFetcher(st, {"integrity_errors": ["x: invalid OHLCV"]}, funding=False), lambda s, f: None)
    w = " ".join(prep.warnings)
    assert "3 candle(s) missing" in w and "integrity errors" in w and "already requested earlier" in w and "no funding history" in w
    assert prep.meta == {} and prep.sub_tf is None


async def test_prepare_does_not_blame_cache_when_data_was_just_downloaded():
    st = seeded_store(hole=range(5, 8))
    prep = await prepare(spec(), st, FakeFetcher(st, {"downloaded": 17}), lambda s, f: None)
    assert any("candle(s) missing" in w for w in prep.warnings) and not any("already requested" in w for w in prep.warnings)


async def test_prepare_loads_one_minute_candles_for_magnifier_and_reports_their_holes():
    st = seeded_store(sub_n=50)  # 100 expected 1m candles, half present
    fx = FakeFetcher(st)
    prep = await prepare(spec(magnifier=True), st, fx, lambda s, f: None)
    assert fx.calls == ["5m", "1m"] and prep.sub_tf == 60_000 and len(prep.subs) == 50
    assert any("magnifier: 50 1m candles missing" in w for w in prep.warnings)
    complete = seeded_store(sub_n=100)
    assert not any("magnifier" in w for w in (await prepare(spec(magnifier=True), complete, FakeFetcher(complete), lambda s, f: None)).warnings)


# ---------------------------------------------------------------- execute() warnings
def test_execute_adds_gap_and_blowup_warnings(monkeypatch):
    st = seeded_store()
    cs = st.load("BTCUSDT", "5m", T0, T0 + 20 * TF)
    prep = Prepared(cs, [], [], None, {"start": T0, "end": T0 + 20 * TF}, [], {})
    real = service.run_backtest

    def tampered(*a, **k):
        r = real(*a, **k)
        r.stats.update(gaps=2, blowups=1, topups_total=0.0)
        return r

    monkeypatch.setattr(service, "run_backtest", tampered)
    out = execute(prep, spec(), StrategyRef(id="ema_cross"), lambda: False)
    assert "2 data gap(s) encountered during simulation" in out["metrics"]["warnings"]
    assert "account blown 1x, trading stopped" in out["metrics"]["warnings"]

    def reloaded(*a, **k):
        r = real(*a, **k)
        r.stats.update(gaps=0, blowups=3, topups_total=250.0)
        return r

    monkeypatch.setattr(service, "run_backtest", reloaded)
    out = execute(prep, spec(), StrategyRef(id="ema_cross"), lambda: False, lambda stage, f: None)
    assert "account blown 3x, 250.00 re-deposited" in out["metrics"]["warnings"]
