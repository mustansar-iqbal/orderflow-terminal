"""Optimiser + HTTP job API on seeded synthetic candles (no network)."""
from __future__ import annotations

import asyncio
import random

import httpx
import pytest
from fastapi import FastAPI

from app.backtest import api
from app.backtest.data import Store, connect
from app.backtest.engine import Cancelled
from app.backtest.optimize import MAX_COMBOS, combos, optimize
from app.backtest.types import Candle, Config

TF = 300_000
T0 = 1_700_000_100_000 - 1_700_000_100_000 % TF
N = 4000
GRID = {"fast": [5, 9], "slow": [21, 34]}
CFG = Config(slippage_ticks=1, min_notional=0)


def walk(n=N, seed=7) -> list[Candle]:
    rnd, p, out = random.Random(seed), 100.0, []
    for i in range(n):
        o = p
        p = max(1.0, p + rnd.gauss(0, 0.4))
        out.append(Candle(T0 + i * TF, o, max(o, p) + 0.2, min(o, p) - 0.2, p, 1.0))
    return out


def opt(**kw):
    return optimize(walk(), [], "ema_cross", {}, GRID, CFG, TF, min_trades=5, folds=3, top_k=2, **kw)


def test_deterministic_and_never_applies_params():
    a, b = opt(), opt()
    assert a == b
    assert any("NOT applied" in w for w in a["warnings"])
    assert a["combinations"] == 4 and len(a["all"]) == 4


def test_train_test_split_is_chronological_and_disjoint():
    r = opt(train_frac=0.7)
    s = r["split"]
    assert s["train"][1] < s["test"][0] and s["train"][0] == T0
    for row in r["top"]:
        assert "test" in row  # out-of-sample result exists for every shortlisted set
    for row in r["all"]:
        assert "test" not in row or row in r["top"] or row is r["best_by_net_profit_only"]


def test_walk_forward_windows_do_not_overlap():
    folds = opt()["walk_forward"]["folds"]
    assert len(folds) == 3
    for f in folds:
        assert f["train"][1] < f["test"][0]
    assert all(folds[i]["test"][1] < folds[i + 1]["test"][0] for i in range(2))


def test_min_trades_blocks_ranking():
    r = optimize(walk(), [], "ema_cross", {}, GRID, CFG, TF, min_trades=10_000, folds=2)
    assert r["best_by_score"] is None and r["top"] == []
    assert any("minimum trade count" in w or "at least 10000 trades" in w for w in r["warnings"])


def test_score_penalises_drawdown():
    from app.backtest.optimize import score
    base = {"trades": 30, "net_profit_pct": 10.0}
    assert score({**base, "max_drawdown_pct": 2.0}, 20, 1.5) > score({**base, "max_drawdown_pct": 8.0}, 20, 1.5)
    assert score({**base, "trades": 5, "max_drawdown_pct": 0.0}, 20, 1.5) is None


def test_guards():
    with pytest.raises(ValueError, match="limit"):
        combos({}, {"a": list(range(MAX_COMBOS + 1))})
    with pytest.raises(ValueError):
        optimize(walk(500), [], "ema_cross", {}, {"nope": [1, 2]}, CFG, TF)
    with pytest.raises(ValueError):
        optimize(walk(500), [], "ema_cross", {}, GRID, CFG, TF, train_frac=0.99)
    with pytest.raises(Cancelled):
        opt(cancel=lambda: True)


# ---------------------------------------------------------------- API
@pytest.fixture
def client(monkeypatch):
    st = Store(connect(":memory:"))
    st.save("BTCUSDT", "5m", [list(c) for c in walk(1500)])
    monkeypatch.setattr("app.backtest.data.closed_edge", lambda interval, now_ms=None: T0 + 1500 * TF)

    class Stub:
        async def ensure(self, symbol, interval, start, end, refresh=False, on_page=None):
            return {**st.coverage(symbol, interval, start, end), "downloaded": 0, "integrity_errors": []}

        async def ensure_funding(self, *a):
            return {"available": False}

        async def close(self):
            pass

    monkeypatch.setattr(api, "_store", st)
    monkeypatch.setattr(api, "_fetcher", Stub())
    api.JOBS.clear()
    app = FastAPI()
    app.include_router(api.router)
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t")


async def wait(c, jid, tries=200):
    for _ in range(tries):
        j = (await c.get(f"/api/bt/jobs/{jid}")).json()
        if j["state"] not in ("queued", "running"):
            return j
        await asyncio.sleep(0.05)
    raise AssertionError("job did not finish")


RUN = {"start": T0, "end": T0 + 1500 * TF, "interval": "5m", "strategies": [{"id": "ema_cross", "params": {"fast": 5, "slow": 21}}, {"id": "rsi_mr"}], "config": {"min_notional": 0}}


async def test_job_run_save_load_compare_same_data(client):
    jid = (await client.post("/api/bt/jobs", json={"kind": "run", "run": RUN})).json()["id"]
    j = await wait(client, jid)
    assert j["state"] == "done" and j["progress"] == 1.0
    a, b = j["result"]["results"]
    assert a["data"]["hash"] == b["data"]["hash"] and a["config"] == b["config"]  # identical market data + assumptions
    ids = (await client.post("/api/bt/runs", json={"job_id": jid, "name": "x"})).json()
    assert len(ids) == 2
    assert (await client.get(f"/api/bt/runs/{ids[0]}")).json()["metrics"] == a["metrics"]
    assert len((await client.get("/api/bt/runs")).json()) == 2
    assert (await client.delete(f"/api/bt/runs/{ids[0]}")).json() == {"deleted": 1}
    jid2 = (await client.post("/api/bt/jobs", json={"kind": "run", "run": RUN})).json()["id"]
    assert (await wait(client, jid2))["result"]["results"][0]["metrics"] == a["metrics"]  # reproducible


async def test_job_optimize_and_validation(client):
    body = {"kind": "optimize", "run": {**RUN, "strategies": [RUN["strategies"][0]]}, "optimize": {"grid": GRID, "min_trades": 3, "folds": 2, "top_k": 2}}
    j = await wait(client, (await client.post("/api/bt/jobs", json=body)).json()["id"])
    assert j["state"] == "done" and j["result"]["optimization"]["combinations"] == 4
    assert (await client.post("/api/bt/jobs", json={**body, "optimize": {"grid": {"bogus": [1, 2]}}})).status_code == 422
    assert (await client.post("/api/bt/jobs", json={"kind": "optimize", "run": RUN})).status_code == 422
    assert (await client.post("/api/bt/jobs", json={"kind": "run", "run": {**RUN, "symbol": "bad/sym"}})).status_code == 422
    assert (await client.get("/api/bt/jobs/nope")).status_code == 404


async def test_cancel_job(client):
    jid = (await client.post("/api/bt/jobs", json={"kind": "run", "run": RUN})).json()["id"]
    await client.delete(f"/api/bt/jobs/{jid}")
    assert (await wait(client, jid))["state"] in ("cancelled", "done")  # may finish before the flag is seen


async def test_candles_and_coverage(client):
    q = {"symbol": "BTCUSDT", "interval": "5m", "start": T0, "end": T0 + 10 * TF}
    assert len((await client.get("/api/bt/candles", params=q)).json()) == 10
    assert (await client.get("/api/bt/coverage", params=q)).json()["missing"] == 0
    assert (await client.get("/api/bt/candles", params={**q, "symbol": "x y"})).status_code == 400
