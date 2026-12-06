"""Isolated execution, resource limits, cancellation, local-data access, script storage and the HTTP API. Everything runs against a deterministic local store."""
from __future__ import annotations

import asyncio
import random
import time

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.backtest import api as bt
from app.backtest.data import Store, connect
from app.lab import api as lab
from app.lab.runner import ScriptRunError, run_script
from app.lab.scripts import ScriptError, Scripts
from app.lab.validate import validate

TF = 300_000
T0 = 1_700_000_100_000 - 1_700_000_100_000 % TF  # far in the past: every candle is closed
N = 800


def make_store(hole: range = range(0)) -> Store:
    r, p, rows = random.Random(5), 100.0, []
    for i in range(N):
        o, c = p, p + r.gauss(0, 0.6)
        if i not in hole:
            rows.append([T0 + i * TF, o, max(o, c) + 0.3, min(o, c) - 0.3, c, 10.0])
        p = c
    st = Store(connect(":memory:"))
    st.save("BTCUSDT", "5m", rows)
    return st


SPEC = {"symbol": "BTCUSDT", "interval": "5m", "start": T0, "end": T0 + N * TF, "config": {"slippage_ticks": 1, "risk_pct": 0.5}}
TRADER = """
class S(Strategy):
    def on_bar(self, ctx):
        e = ctx.ema(10)
        if e is None or ctx.position or ctx.pending_orders:
            return
        px = ctx.current_bar.close
        if px > e:
            ctx.buy(stop=px - 1.0, take_profit=px + 2.0)
        else:
            ctx.sell(stop=px + 1.0, take_profit=px - 2.0)
"""
noprog = lambda s, f: None  # noqa: E731


async def go(src, store=None, spec=None, cancelled=lambda: False, limits=None):
    return await run_script(store or make_store(), {**SPEC, **(spec or {})}, src, "t", None, noprog, cancelled, limits)


async def fails(src, **kw) -> dict:
    with pytest.raises(ScriptRunError) as e:
        await go(src, **kw)
    return e.value.info


# ---------------------------------------------------------------- end to end on local data
async def test_runs_real_local_candles_end_to_end():
    st = make_store()
    r = await go(TRADER, st)
    assert r["data"]["candles"] == N and r["data"]["coverage"]["missing"] == 0 and r["data"]["coverage"]["integrity_errors"] == []
    assert len(r["trades"]) > 20
    assert r["metrics"]["trading"]["total_trades"] == len(r["trades"])
    assert r["metrics"]["profitability"]["net_profit"] == pytest.approx(sum(t["net_pnl"] for t in r["trades"]))
    assert all(T0 <= t["entry_t"] <= t["exit_t"] < T0 + N * TF for t in r["trades"])
    assert (await go(TRADER, st))["id"] == r["id"]  # deterministic: identical inputs -> identical run id


async def test_same_dataset_different_strategies_share_data_hash():
    st = make_store()
    a, b = await go(TRADER, st), await go(TRADER.replace("10", "30"), st)
    assert a["data"]["hash"] == b["data"]["hash"] and a["id"] != b["id"]


async def test_sub_range_uses_only_that_range():
    r = await go(TRADER, spec={"start": T0 + 100 * TF, "end": T0 + 300 * TF})
    assert r["data"]["candles"] == 200 and min(t["entry_t"] for t in r["trades"]) >= T0 + 100 * TF


async def test_missing_candles_are_reported_not_fabricated():
    r = await go(TRADER, make_store(hole=range(300, 310)))
    assert r["data"]["candles"] == N - 10 and r["data"]["coverage"]["missing"] == 10
    assert r["engine"]["gaps"] == 1 and any("missing" in w for w in r["metrics"]["warnings"])


async def test_no_local_data_is_an_error_not_a_download():
    with pytest.raises(ValueError, match="no local"):
        await go(TRADER, spec={"symbol": "ETHUSDT"})  # runner has no network client at all


# ---------------------------------------------------------------- script errors
async def test_runtime_error_reports_script_line():
    info = await fails("class S(Strategy):\n    def on_bar(self, ctx):\n        x = 1\n        if ctx.bar_index == 5:\n            y = 1 / 0\n")
    assert (info["kind"], info["line"], info["type"]) == ("runtime", 5, "ZeroDivisionError")


async def test_invalid_order_reports_script_error():
    info = await fails("class S(Strategy):\n    def on_bar(self, ctx):\n        ctx.buy(stop=ctx.current_bar.close + 5)\n")
    assert info["kind"] == "script" and "below" in info["message"]


async def test_policy_violation_is_rejected_before_spawning():
    info = await fails("import os\nclass S(Strategy):\n    def on_bar(self, ctx): pass\n")
    assert info["kind"] == "validation" and info["line"] == 1


async def test_print_is_captured_in_logs_not_the_protocol_channel():
    r = await go("class S(Strategy):\n    def on_bar(self, ctx):\n        if ctx.bar_index == 3:\n            print('hello', 42)\n")
    assert "hello 42" in r["logs"] and r["trades"] == []


# ---------------------------------------------------------------- limits and cancellation
async def test_infinite_loop_is_killed_by_time_limit():
    t = time.monotonic()
    info = await fails("class S(Strategy):\n    def on_bar(self, ctx):\n        while True:\n            pass\n", limits={"wall_s": 2, "cpu_s": 60})
    assert info["kind"] == "limit" and time.monotonic() - t < 10


async def test_cpu_rlimit_kills_runaway_even_without_watchdog():
    info = await fails("class S(Strategy):\n    def on_bar(self, ctx):\n        while True:\n            pass\n", limits={"wall_s": 60, "cpu_s": 1})
    assert info["kind"] == "limit"


async def test_memory_hog_is_killed():
    src = "class S(Strategy):\n    def initialize(self, ctx):\n        self.hog = []\n    def on_bar(self, ctx):\n        self.hog.append('x' * 60_000_000)\n"
    info = await fails(src, limits={"mem_mb": 400, "wall_s": 60})
    assert info["kind"] == "limit"


async def test_cancellation_kills_worker():
    t0 = time.monotonic()
    info = await fails("class S(Strategy):\n    def on_bar(self, ctx):\n        while True:\n            pass\n", cancelled=lambda: time.monotonic() - t0 > 1, limits={"wall_s": 60})
    assert info["kind"] == "cancelled" and time.monotonic() - t0 < 10


def test_restricted_builtins_hold_even_if_static_validation_is_bypassed(monkeypatch):
    import app.lab.validate as v
    monkeypatch.setattr(v, "validate", lambda src: {"ok": True, "diagnostics": [], "class_name": "S", "params": {}})
    for body in ("import os", "import socket", "import subprocess", "x = open('/etc/passwd')", "x = __import__('os')", "x = getattr(1, 'real')", "x = eval('1')", "x = type(1)"):
        with pytest.raises((ImportError, NameError)):
            v.load_strategy(f"{body}\nclass S(Strategy):\n    def on_bar(self, ctx): pass\n")


# ---------------------------------------------------------------- script storage
def test_script_versions_duplicate_delete_and_readonly_library():
    sc = Scripts(connect(":memory:"))
    assert {s["id"] for s in sc.list()} >= {"lib:ema_crossover", "lib:ict_silver_bullet"}
    a = sc.save("mine.py", "v1")
    assert sc.save("mine.py", "v1", a["id"])["version"] == 1  # unchanged source -> no new version
    b = sc.save("mine.py", "v2", a["id"])
    assert b["version"] == 2 and sc.get(a["id"], 1)["source"] == "v1" and [v["version"] for v in sc.versions(a["id"])] == [2, 1]
    d = sc.duplicate(a["id"], "copy.py")
    assert d["source"] == "v2" and d["id"] != a["id"]
    with pytest.raises(ScriptError, match="already exists"):
        sc.save("copy.py", "x")
    with pytest.raises(ScriptError, match="read-only"):
        sc.save("x.py", "x", "lib:ema_retest")
    with pytest.raises(ScriptError, match="built-in"):
        sc.delete("lib:ema_retest")
    with pytest.raises(ScriptError):
        sc.save("../evil", "x")
    assert sc.delete(a["id"]) == 1 and sc.delete(a["id"]) == 0
    with pytest.raises(KeyError):
        sc.get(a["id"])
    assert "def on_bar" in sc.get("lib:macd_strategy")["source"]


# ---------------------------------------------------------------- HTTP
@pytest.fixture
def client(monkeypatch):
    st = make_store()
    monkeypatch.setattr(bt, "_store", st)
    monkeypatch.setattr(lab, "_scripts", None)
    bt.JOBS.clear()
    app = FastAPI()
    app.include_router(bt.router)
    app.include_router(lab.router)
    with TestClient(app) as c:
        yield c


def wait(c, jid):
    for _ in range(200):
        j = c.get(f"/api/bt/jobs/{jid}").json()
        if j["state"] not in ("queued", "running"):
            return j
        time.sleep(0.1)
    raise AssertionError("job did not finish")


def test_http_inventory_data_validate_format(client):
    inv = client.get("/api/lab/inventory").json()
    assert inv == [{"symbol": "BTCUSDT", "interval": "5m", "first": T0, "last": T0 + (N - 1) * TF, "candles": N, "expected": N, "missing": 0}]
    d = client.get("/api/lab/data", params={"symbol": "BTCUSDT", "interval": "5m", "start": T0, "end": T0 + N * TF}).json()
    assert d["present"] == N and d["missing"] == 0 and d["integrity"] == "ok"
    assert client.post("/api/lab/validate", json={"source": "import os"}).json()["ok"] is False
    assert client.post("/api/lab/format", json={"source": "x = 1   \n\n\n\n\n\ty = 2"}).json()["source"] == "x = 1\n\n\n    y = 2\n"
    assert client.get("/api/lab/data", params={"symbol": "bad!", "interval": "5m", "start": 0, "end": 1}).status_code == 400


def test_http_save_run_cancel_flow(client):
    s = client.post("/api/lab/scripts", json={"name": "t.py", "source": TRADER}).json()
    assert client.post("/api/lab/scripts", json={"name": "t.py", "source": "x"}).status_code == 409
    body = {"script_id": s["id"], "name": "t.py", "symbol": "BTCUSDT", "interval": "5m", "start": T0, "end": T0 + N * TF}
    j = wait(client, client.post("/api/lab/run", json=body).json()["id"])
    assert j["state"] == "done" and j["result"]["results"][0]["metrics"]["trading"]["total_trades"] > 20
    assert client.post("/api/bt/runs", json={"job_id": j["id"], "name": "x"}).status_code == 200  # reuses the existing saved-run store
    bad = wait(client, client.post("/api/lab/run", json={**body, "script_id": None, "source": "class S(Strategy):\n    def on_bar(self, ctx):\n        1/0\n"}).json()["id"])
    assert bad["state"] == "error" and bad["detail"]["kind"] == "runtime" and bad["detail"]["line"] == 3
    assert client.post("/api/lab/run", json={**body, "source": "x"}).status_code == 422  # both script_id and source
    nodata = wait(client, client.post("/api/lab/run", json={**body, "symbol": "ETHUSDT"}).json()["id"])
    assert nodata["state"] == "error" and "no local" in nodata["error"]
    hang = client.post("/api/lab/run", json={**body, "script_id": None, "source": "class S(Strategy):\n    def on_bar(self, ctx):\n        while True:\n            pass\n"}).json()["id"]
    time.sleep(1.0)
    client.delete(f"/api/bt/jobs/{hang}")
    assert wait(client, hang)["state"] == "cancelled"
