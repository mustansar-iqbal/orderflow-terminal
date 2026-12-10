"""Strategy Lab gaps: script storage errors, HTTP API edge paths, runner protocol/limit paths (stub worker processes), local-data guards and the worker's
in-process entry point (rlimits, memory watchdog and error reporting, with the dangerous process-wide calls replaced by fakes)."""
from __future__ import annotations

import asyncio
import io
import json
import runpy
import sys
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.backtest import api as bt
from app.backtest.data import Store, connect
from app.backtest.engine import Cancelled
from app.backtest.service import ConfigIn, build_config
from app.backtest.types import TF_MS, Candle
from app.lab import api as lab
from app.lab import runner, scripts, worker
from app.lab.runner import ScriptRunError, local_data, run_script, run_worker
from app.lab.scripts import MAX_SOURCE, ScriptError, Scripts

from .test_lab_runner import N, SPEC, T0, TF, TRADER, make_store, wait

# ---------------------------------------------------------------- scripts.py
def test_script_library_and_version_lookup_errors():
    sc = Scripts(connect(":memory:"))
    with pytest.raises(KeyError):
        scripts._lib_source("lib:nope")
    with pytest.raises(KeyError):
        sc.get("lib:nope")
    mine = sc.save("mine.py", "v1")
    with pytest.raises(KeyError, match="v99"):
        sc.get(mine["id"], 99)
    with pytest.raises(ScriptError, match="200 kB"):
        sc.save("big.py", "x" * (MAX_SOURCE + 1))


# ---------------------------------------------------------------- api.py
@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(bt, "_store", make_store())
    monkeypatch.setattr(lab, "_scripts", None)
    bt.JOBS.clear()
    app = FastAPI()
    app.include_router(bt.router)
    app.include_router(lab.router)
    with TestClient(app) as c:
        yield c
    bt.JOBS.clear()


def test_http_script_crud_maps_domain_errors_to_status_codes(client):
    assert any(s["id"] == "lib:ema_crossover" for s in client.get("/api/lab/scripts").json())
    s = client.post("/api/lab/scripts", json={"name": "a.py", "source": "v1"}).json()
    client.post("/api/lab/scripts", json={"name": "a.py", "source": "v2", "id": s["id"]})
    assert client.get(f"/api/lab/scripts/{s['id']}", params={"version": 1}).json()["source"] == "v1"
    assert [v["version"] for v in client.get(f"/api/lab/scripts/{s['id']}/versions").json()] == [2, 1]
    assert client.post(f"/api/lab/scripts/{s['id']}/duplicate", json={"name": "b.py"}).json()["name"] == "b.py"
    assert client.post(f"/api/lab/scripts/{s['id']}/duplicate", json={"name": "b.py"}).status_code == 409
    assert client.post("/api/lab/scripts", json={"name": "../x", "source": "v"}).status_code == 422
    assert client.delete(f"/api/lab/scripts/{s['id']}").json() == {"deleted": 1}
    assert client.delete("/api/lab/scripts/lib:ema_retest").status_code == 422
    for call in (lambda: client.get("/api/lab/scripts/nope"), lambda: client.get("/api/lab/scripts/nope/versions"),
                 lambda: client.post("/api/lab/scripts/nope/duplicate", json={"name": "c.py"})):
        assert call().status_code == 404


def test_http_inventory_ignores_unknown_intervals(client):
    bt.store().save("BTCUSDT", "7x", [[T0, 1, 1, 1, 1, 1]])
    assert [i["interval"] for i in client.get("/api/lab/inventory").json()] == ["5m"]


def test_http_run_rejects_bad_input_and_missing_script(client):
    base = {"symbol": "BTCUSDT", "interval": "5m", "start": T0, "end": T0 + N * TF}
    assert client.post("/api/lab/run", json={**base, "source": "x", "symbol": "bad!"}).status_code == 422
    assert client.post("/api/lab/run", json={**base, "source": "x", "end": T0}).status_code == 422
    assert client.post("/api/lab/run", json={**base, "script_id": "nope"}).status_code == 404


def test_http_run_caps_concurrent_jobs(client, monkeypatch):
    monkeypatch.setattr(bt, "MAX_RUNNING", 0)
    r = client.post("/api/lab/run", json={"symbol": "BTCUSDT", "interval": "5m", "start": T0, "end": T0 + TF, "source": "x"})
    assert r.status_code == 429


def test_http_run_evicts_oldest_finished_job_and_reports_internal_failure(client, monkeypatch):
    async def boom(*a, **k):
        raise RuntimeError("boom " + "x" * 400)

    monkeypatch.setattr(lab, "run_script", boom)
    monkeypatch.setattr(bt, "MAX_JOBS", 1)
    old = bt.Job("run")
    old.state = "done"
    bt.JOBS[old.id] = old
    body = {"symbol": "BTCUSDT", "interval": "5m", "start": T0, "end": T0 + TF, "source": "x"}
    jid = client.post("/api/lab/run", json=body).json()["id"]
    assert old.id not in bt.JOBS
    j = wait(client, jid)
    assert j["state"] == "error" and j["error"].startswith("RuntimeError: boom") and len(j["error"]) < 330


# ---------------------------------------------------------------- runner.py: protocol / lifecycle with stub worker processes
@pytest.fixture
def stub(monkeypatch):
    def use(code: str) -> None:
        monkeypatch.setattr(runner, "BOOT", code)

    return use


async def test_worker_ignores_unprefixed_stdout_lines_and_forwards_progress(stub):
    stub("import sys; sys.stdin.read(); print('noise'); print('@P 0.5'); print('@R {\"trades\": []}')")
    seen: list[float] = []
    assert await run_worker({}, seen.append, lambda: False) == {"trades": []} and seen == [0.5]


async def test_worker_exiting_early_is_reported_with_stderr_tail_and_capped_buffer(stub):
    stub("import sys; sys.stderr.write('first\\n' + 'filler\\n' * 2000 + 'last words\\n')")
    with pytest.raises(ScriptRunError) as e:  # stdin is never read: the oversized job also exercises the broken-pipe path
        await run_worker({"pad": "x" * 5_000_000}, lambda f: None, lambda: False)
    assert e.value.info["kind"] == "worker" and "worker exited without a result" in e.value.info["message"]


async def test_broken_stdin_pipe_is_swallowed_and_exit_status_reported(stub, monkeypatch):
    # Deterministic version of the broken-pipe path: whether the OS reports EPIPE for a dying worker depends on timing (it did not on CI).
    stub("pass")
    real = asyncio.create_subprocess_exec

    class DeadStdin:
        def write(self, data):
            pass

        async def drain(self):
            raise BrokenPipeError

    class Proc:
        def __init__(self, p):
            self.p, self.stdin = p, DeadStdin()

        def __getattr__(self, name):
            return getattr(self.p, name)

    async def spawn(*a, **k):
        return Proc(await real(*a, **k))

    monkeypatch.setattr(asyncio, "create_subprocess_exec", spawn)
    with pytest.raises(ScriptRunError) as e:
        await run_worker({}, lambda f: None, lambda: False)
    assert e.value.info["kind"] == "worker"


async def test_worker_without_output_or_stderr_has_bare_message(stub):
    stub("import sys; sys.stdin.read()")
    with pytest.raises(ScriptRunError) as e:
        await run_worker({}, lambda f: None, lambda: False)
    assert e.value.info == {"kind": "worker", "line": None, "message": "worker exited without a result"}


async def test_worker_killed_by_signal_is_reported_as_limit(stub):
    stub("import os, signal; os.kill(os.getpid(), signal.SIGKILL)")
    with pytest.raises(ScriptRunError) as e:
        await run_worker({}, lambda f: None, lambda: False)
    assert e.value.info["kind"] == "limit" and "signal 9" in e.value.info["message"]


async def test_worker_error_line_becomes_script_run_error(stub):
    stub("import sys; sys.stdin.read(); print('@E {\"kind\": \"script\", \"message\": \"bad\", \"line\": 3}')")
    with pytest.raises(ScriptRunError) as e:
        await run_worker({}, lambda f: None, lambda: False)
    assert e.value.info["line"] == 3 and str(e.value) == "bad"
    assert str(ScriptRunError({})) == "script failed"


async def test_watchdog_stops_polling_once_worker_has_exited(stub):
    # The launcher exits at once but a grandchild keeps stderr open ~1s, so the watchdog wakes after the process is gone.
    stub("import subprocess, sys; subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(1)'], stdout=subprocess.DEVNULL)")
    with pytest.raises(ScriptRunError) as e:
        await run_worker({}, lambda f: None, lambda: False)
    assert e.value.info["kind"] == "worker"


async def test_cancelling_the_task_kills_the_worker(stub):
    stub("import time; time.sleep(60)")
    task = asyncio.create_task(run_worker({}, lambda f: None, lambda: False))
    await asyncio.sleep(0.5)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task


async def test_unexpected_failure_while_reading_still_kills_the_worker(stub):
    stub("import time; print('@P not-a-number', flush=True); time.sleep(60)")
    with pytest.raises(ValueError):
        await run_worker({}, lambda f: None, lambda: False)


# ---------------------------------------------------------------- runner.py: local data and run_script
def test_local_data_rejects_bad_requests_and_flags_integrity_errors():
    st = make_store()
    with pytest.raises(ValueError, match="invalid symbol"):
        local_data(st, "bad!", "5m", T0, T0 + TF)
    with pytest.raises(ValueError, match="invalid symbol"):
        local_data(st, "BTCUSDT", "7x", T0, T0 + TF)
    with pytest.raises(ValueError, match="end must be after"):
        local_data(st, "BTCUSDT", "5m", T0, T0)
    with pytest.raises(ValueError, match="range too large"):
        local_data(st, "BTCUSDT", "1m", 0, 10**13)
    st.db.execute("UPDATE candles SET h=l-1 WHERE symbol='BTCUSDT' AND t=?", (T0 + 5 * TF,))
    _, cov, warnings = local_data(st, "BTCUSDT", "5m", T0, T0 + 10 * TF)
    assert len(cov["integrity_errors"]) == 1 and any("integrity errors" in w for w in warnings)


def _candles_1m(st: Store, n_bars: int) -> None:
    rows = []
    for c in st.load("BTCUSDT", "5m", T0, T0 + n_bars * TF):
        for k in range(5):
            rows.append([c.t + k * 60_000, c.o, c.h, c.l, c.c, c.v / 5])
    st.save("BTCUSDT", "1m", rows)


async def test_run_script_uses_local_funding_and_magnifier_candles():
    st = make_store()
    st.db.executemany("INSERT INTO funding VALUES('BTCUSDT',?,?)", [(T0 + i * 8 * 3_600_000, 0.0001) for i in range(2)])
    _candles_1m(st, 100)
    spec = {**SPEC, "end": T0 + 100 * TF, "magnifier": True}
    r = await run_script(st, spec, TRADER, "t", None, lambda s, f: None, lambda: False)
    assert r["data"]["magnifier"] is True and r["data"]["funding_events"] == 2
    assert not any("no local funding" in w for w in r["metrics"]["warnings"])


async def test_run_script_warns_when_magnifier_has_no_1m_candles():
    r = await run_script(make_store(), {**SPEC, "end": T0 + 50 * TF, "magnifier": True}, TRADER, "t", None, lambda s, f: None, lambda: False)
    assert r["data"]["magnifier"] is False and any("no local 1m candles" in w for w in r["metrics"]["warnings"])


# ---------------------------------------------------------------- worker.py
def fake_resource(**kw):
    calls: list[tuple] = []
    return SimpleNamespace(RLIMIT_CPU=0, RLIMIT_FSIZE=1, RLIMIT_CORE=2, RLIMIT_NOFILE=3, RLIMIT_AS=4, RUSAGE_SELF=0,
                           setrlimit=lambda which, lim: calls.append((which, lim)), **kw), calls


@pytest.fixture
def sandboxed_process(monkeypatch):
    """Everything _lock_down touches process-wide is restored afterwards."""
    for name in ("socket", "_socket", "subprocess"):
        monkeypatch.setitem(sys.modules, name, sys.modules.get(name))
    monkeypatch.setattr(sys, "setrecursionlimit", lambda n: None)


def test_lock_down_blocks_modules_and_applies_rlimits(monkeypatch, sandboxed_process):
    res, calls = fake_resource()
    monkeypatch.setitem(sys.modules, "resource", res)
    monkeypatch.setattr(sys, "platform", "darwin")
    worker._lock_down(10, 64)
    assert sys.modules["socket"] is None and sys.modules["subprocess"] is None
    assert [c[0] for c in calls] == [0, 1, 2, 3] and calls[0][1] == (10, 11)
    calls.clear()
    monkeypatch.setattr(sys, "platform", "linux")
    worker._lock_down(10, 64)
    assert calls[-1] == (4, (64 * 2**20, 64 * 2**20))


@pytest.mark.parametrize("breakage", ["import", "value"])
def test_lock_down_reports_rlimit_failure_without_aborting(monkeypatch, capsys, sandboxed_process, breakage):
    if breakage == "import":
        monkeypatch.setitem(sys.modules, "resource", None)
    else:
        res, _ = fake_resource()
        res.setrlimit = lambda *a: (_ for _ in ()).throw(ValueError("nope"))
        monkeypatch.setitem(sys.modules, "resource", res)
    worker._lock_down(10, 64)
    assert "rlimit setup failed" in capsys.readouterr().err


@pytest.mark.parametrize("platform,unit", [("darwin", 1), ("linux", 1024)])
def test_memory_watchdog_exits_hard_once_peak_rss_exceeds_limit(monkeypatch, platform, unit):
    class Exited(Exception):
        pass

    readings = iter([1, 200 * 2**20 // unit])  # first poll under the 100 MB cap, second over it
    res, _ = fake_resource(getrusage=lambda who: SimpleNamespace(ru_maxrss=next(readings)))
    written: list[tuple[int, bytes]] = []

    def hard_exit(code):
        raise Exited(code)

    class InlineThread:
        def __init__(self, target, daemon):
            self.target = target

        def start(self):
            self.target()

    monkeypatch.setitem(sys.modules, "resource", res)
    monkeypatch.setattr(sys, "platform", platform)
    monkeypatch.setattr(worker, "time", SimpleNamespace(sleep=lambda s: None))
    monkeypatch.setattr(worker, "threading", SimpleNamespace(Thread=InlineThread))
    monkeypatch.setattr(worker, "os", SimpleNamespace(write=lambda fd, b: written.append((fd, b)), _exit=hard_exit))
    with pytest.raises(Exited) as e:
        worker._watch_memory(100)
    assert e.value.args == (3,) and json.loads(written[0][1].decode()[3:])["kind"] == "limit"


def job_for(source: str, **extra) -> dict:
    st = make_store()
    cfg = build_config(ConfigIn(slippage_ticks=1), "BTCUSDT", None).to_dict()
    return {"source": source, "params": {}, "config": cfg, "tf_ms": TF, "candles": [list(c) for c in st.load("BTCUSDT", "5m", T0, T0 + 150 * TF)],
            "limits": {"cpu_s": 5, "mem_mb": 512}, **extra}


@pytest.fixture
def run_main(monkeypatch, capsys):
    """Runs worker.main() on a job without the process-wide lockdown; returns the protocol lines written to stdout."""
    locked: list[tuple] = []
    monkeypatch.setattr(worker, "_lock_down", lambda cpu, mem: locked.append(("lock", cpu, mem)))
    monkeypatch.setattr(worker, "_watch_memory", lambda mem: locked.append(("watch", mem)))

    def go(job: dict) -> list[str]:
        monkeypatch.setattr(sys, "stdin", io.StringIO(json.dumps(job)))
        worker.main()
        assert locked[-2:] == [("lock", job["limits"]["cpu_s"], job["limits"]["mem_mb"]), ("watch", job["limits"]["mem_mb"])]
        return capsys.readouterr().out.splitlines()

    return go


def test_main_streams_progress_and_result_with_funding_and_sub_candles(run_main):
    j = job_for(TRADER)
    j["funding"] = [[T0 + 8 * TF, 0.0001]]
    j["sub_candles"] = [[c[0] + k * 60_000, *c[1:5], c[5] / 5] for c in j["candles"] for k in range(5)]
    j["sub_tf_ms"] = 60_000
    out = run_main(j)
    assert any(l.startswith("@P ") for l in out)
    result = json.loads(out[-1][3:])
    assert out[-1].startswith("@R ") and {"trades", "equity", "stats", "logs"} <= result.keys()


def test_main_caps_captured_script_output(run_main):
    src = "class S(Strategy):\n    def on_bar(self, ctx):\n        if ctx.bar_index == 3:\n            for i in range(600):\n                print(i)\n"
    result = json.loads(run_main(job_for(src))[-1][3:])
    assert len(result["logs"]) == 500


@pytest.mark.parametrize("src,kind,line", [
    ("class S(Strategy):\n    def on_bar(self, ctx):\n        ctx.buy(stop=ctx.current_bar.close + 5)\n", "script", None),
    ("class S(Strategy):\n    def on_bar(self, ctx):\n        1 / 0\n", "runtime", 3),
    ("import os\nclass S(Strategy):\n    def on_bar(self, ctx): pass\n", "validation", None),
])
def test_main_reports_script_runtime_and_policy_errors(run_main, src, kind, line):
    err = json.loads(run_main(job_for(src))[-1][3:])
    assert (err["kind"], err["line"]) == (kind, line)


@pytest.mark.parametrize("exc,kind,message", [(Cancelled(), "cancelled", "cancelled"), (MemoryError(), "limit", "memory limit exceeded"), (ValueError("bad input"), "validation", "bad input")])
def test_main_maps_engine_exceptions_to_error_payloads(run_main, monkeypatch, exc, kind, message):
    def raiser(*a, **k):
        raise exc

    monkeypatch.setattr(worker, "run_backtest", raiser)
    err = json.loads(run_main(job_for(TRADER))[-1][3:])
    assert (err["kind"], err["message"]) == (kind, message)


def test_error_payload_falls_back_to_exception_type_when_message_is_empty():
    assert worker._error("runtime", RuntimeError()) == {"kind": "runtime", "type": "RuntimeError", "message": "RuntimeError", "line": None}


@pytest.mark.filterwarnings("ignore::RuntimeWarning")
def test_module_entry_point_runs_main(monkeypatch, capsys):
    res, _ = fake_resource()
    for name in ("socket", "_socket", "subprocess"):
        monkeypatch.setitem(sys.modules, name, sys.modules.get(name))
    monkeypatch.setitem(sys.modules, "resource", res)
    monkeypatch.setattr(sys, "setrecursionlimit", lambda n: None)
    monkeypatch.setattr("threading.Thread", lambda target, daemon: SimpleNamespace(start=lambda: None))
    monkeypatch.setattr(sys, "stdin", io.StringIO(json.dumps({**job_for("not python ("), "limits": {"cpu_s": 5, "mem_mb": 512}})))
    runpy.run_module("app.lab.worker", run_name="__main__")
    assert capsys.readouterr().out.startswith("@E ")
