"""Downloader retry/pagination edge cases (httpx MockTransport, no network) and the job/run HTTP API error paths."""
from __future__ import annotations

import asyncio

import httpx
import pytest
from fastapi import FastAPI

from app.backtest import api
from app.backtest import data as data_mod
from app.backtest.data import Fetcher, Store, connect
from app.backtest.engine import Cancelled

TF = 300_000
T0 = 1_700_000_100_000 - 1_700_000_100_000 % TF


def kline(i: int) -> list:
    t = T0 + i * TF
    return [t, "100", "101", "99", "100", "10", t + TF - 1, "1000", 5, "4", "400", "0"]


def fetcher_for(responses, store=None) -> tuple[Fetcher, list[httpx.Request]]:
    """A Fetcher whose transport replays `responses` (Response or Exception) in order, then repeats the last one."""
    seen: list[httpx.Request] = []
    queue = list(responses)

    def handler(req: httpx.Request) -> httpx.Response:
        seen.append(req)
        item = queue.pop(0) if len(queue) > 1 else queue[0]
        if isinstance(item, Exception):
            raise item
        return item

    return Fetcher(store or Store(connect(":memory:")), httpx.AsyncClient(base_url="https://x", transport=httpx.MockTransport(handler))), seen


@pytest.fixture
def sleeps(monkeypatch) -> list[float]:
    slept: list[float] = []

    async def fake_sleep(s):
        slept.append(s)

    monkeypatch.setattr(data_mod.asyncio, "sleep", fake_sleep)
    return slept


# ---------------------------------------------------------------- Store
def test_connect_creates_missing_parent_directory(tmp_path):
    db = connect(tmp_path / "nested" / "bt.db")
    assert (tmp_path / "nested" / "bt.db").exists()
    db.close()


def test_validate_candles_flags_each_defect_kind():
    from app.backtest.types import Candle
    bad = data_mod.validate_candles([Candle(TF + 1, 100, 99, 98, 100, 1)], TF)
    assert any("not aligned" in b for b in bad) and any("invalid OHLCV" in b for b in bad)


def test_fetched_ranges_merge_and_to_fetch_gaps():
    st = Store(connect(":memory:"))
    st.db.executemany("INSERT INTO fetched VALUES(?,?,?,?,?,?,?)", [("X", "5m", a, b, 0, 0, 0) for a, b in ((0, 100), (50, 200), (300, 400), (500, 600))])
    assert st.fetched_ranges("X", "5m") == [(0, 200), (300, 400), (500, 600)]
    assert st.to_fetch("X", "5m", 150, 450, False) == [(200, 300), (400, 450)]  # (500, 600) starts past `end`
    assert st.to_fetch("X", "5m", 250, 450, False) == [(250, 300), (400, 450)]  # (0, 200) is entirely behind the cursor
    assert st.to_fetch("X", "5m", 0, 200, False) == []
    assert st.to_fetch("X", "5m", 0, 200, True) == [(0, 200)] and st.to_fetch("X", "5m", 5, 5, True) == []


# ---------------------------------------------------------------- Fetcher._get
async def test_get_waits_for_the_minimum_request_gap(sleeps):
    f, _ = fetcher_for([httpx.Response(200, json=[])])
    await f._get("/a")
    await f._get("/a")
    assert sleeps and 0 < sleeps[0] <= data_mod.MIN_REQUEST_GAP_S
    await f.close()


async def test_get_retries_after_rate_limit_using_retry_after_capped(sleeps, monkeypatch):
    monkeypatch.setattr(data_mod, "MIN_REQUEST_GAP_S", 0)
    f, seen = fetcher_for([httpx.Response(429, headers={"Retry-After": "999"}), httpx.Response(418), httpx.Response(200, json=[1])])
    assert await f._get("/a") == [1]
    assert len(seen) == 3 and sleeps == [60, 5]  # header capped at 60s; missing header -> 5s


async def test_get_gives_up_after_repeated_rate_limits(sleeps, monkeypatch):
    monkeypatch.setattr(data_mod, "MIN_REQUEST_GAP_S", 0)
    f, seen = fetcher_for([httpx.Response(429, headers={"Retry-After": "1"})])
    with pytest.raises(RuntimeError, match="gave up"):
        await f._get("/a")
    assert len(seen) == 5


async def test_get_retries_transport_errors_then_reports_unreachable(sleeps, monkeypatch):
    monkeypatch.setattr(data_mod, "MIN_REQUEST_GAP_S", 0)
    f, seen = fetcher_for([httpx.ConnectError("boom"), httpx.Response(200, json=["ok"])])
    assert await f._get("/a") == ["ok"] and sleeps == [1]
    dead, seen = fetcher_for([httpx.ConnectError("boom")])
    with pytest.raises(RuntimeError, match="Binance unreachable: ConnectError"):
        await dead._get("/a")
    assert len(seen) == 5


async def test_get_does_not_retry_client_errors(monkeypatch):
    monkeypatch.setattr(data_mod, "MIN_REQUEST_GAP_S", 0)
    f, seen = fetcher_for([httpx.Response(451, json={"msg": "restricted"})])
    with pytest.raises(RuntimeError):
        await f._get("/a")
    assert len(seen) == 1


# ---------------------------------------------------------------- klines / ensure / funding
async def test_klines_stops_on_empty_page_and_reports_progress(monkeypatch):
    monkeypatch.setattr(data_mod, "MIN_REQUEST_GAP_S", 0)
    pages: list[int] = []
    f, _ = fetcher_for([httpx.Response(200, json=[kline(0), kline(1)])])
    rows, rejected = await f.klines("BTCUSDT", "5m", T0, T0 + 10 * TF, pages.append)
    assert len(rows) == 2 and rejected == 0 and pages == [T0 + 2 * TF]
    empty, _ = fetcher_for([httpx.Response(200, json=[])])
    assert await empty.klines("BTCUSDT", "5m", T0, T0 + 10 * TF) == ([], 0)
    assert await empty.klines("BTCUSDT", "5m", T0, T0) == ([], 0)  # empty window: no request at all


async def test_klines_counts_rejected_rows(monkeypatch):
    monkeypatch.setattr(data_mod, "MIN_REQUEST_GAP_S", 0)
    broken = kline(1)
    broken[2] = "0"  # high below the open: parse_klines drops it
    f, _ = fetcher_for([httpx.Response(200, json=[kline(0), broken])])
    rows, rejected = await f.klines("BTCUSDT", "5m", T0, T0 + 10 * TF)
    assert len(rows) == 1 and rejected == 1


async def test_ensure_rejects_unsupported_interval():
    f, _ = fetcher_for([httpx.Response(200, json=[])])
    with pytest.raises(ValueError, match="unsupported interval"):
        await f.ensure("BTCUSDT", "7m", T0, T0 + TF)


async def test_funding_paginates_stops_on_empty_and_skips_empty_window(monkeypatch):
    monkeypatch.setattr(data_mod, "MIN_REQUEST_GAP_S", 0)
    monkeypatch.setattr(data_mod, "FUNDING_LIMIT", 2)
    row = lambda k: {"fundingTime": T0 + k * 1000, "fundingRate": "0.0001"}  # noqa: E731
    f, seen = fetcher_for([httpx.Response(200, json=[row(1), row(2)]), httpx.Response(200, json=[row(3)])])
    out = await f.ensure_funding("BTCUSDT", T0, T0 + 10_000)
    assert out == {"events": 3, "downloaded": 3, "available": True} and len(seen) == 2
    none, _ = fetcher_for([httpx.Response(200, json=[])])
    assert (await none.ensure_funding("ETHUSDT", T0, T0 + 10_000))["available"] is False
    skipped, seen = fetcher_for([httpx.Response(200, json=[])])
    await skipped.ensure_funding("ETHUSDT", T0 + 10_000, T0)  # empty window: nothing to request
    assert seen == []


# ---------------------------------------------------------------- HTTP API
@pytest.fixture
def env(monkeypatch):
    st = Store(connect(":memory:"))
    monkeypatch.setattr(api, "_store", st)
    monkeypatch.setattr(api, "_fetcher", None)
    api.JOBS.clear()
    yield st
    api.JOBS.clear()


@pytest.fixture
def client(env):
    app = FastAPI()
    app.include_router(api.router)
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t")


RUN = {"start": T0, "end": T0 + 100 * TF, "interval": "5m", "strategies": [{"id": "ema_cross"}]}


def job_in(**kw) -> api.JobIn:
    return api.JobIn(**{"kind": "run", "run": RUN, **kw})


async def test_shutdown_cancels_jobs_and_closes_fetcher(env, monkeypatch):
    closed = []

    class F:
        async def close(self):
            closed.append(True)

    j = api.Job("run")
    api.JOBS[j.id] = j
    monkeypatch.setattr(api, "_fetcher", F())
    await api.shutdown()
    assert j.cancel is True and closed == [True]
    monkeypatch.setattr(api, "_fetcher", None)
    await api.shutdown()  # nothing to close when no download ever happened


def test_fetcher_is_created_once_on_the_shared_store(env):
    f = api.fetcher()
    assert f is api.fetcher() and f.store is env


@pytest.mark.parametrize("exc, state, shown", [
    (Cancelled(), "cancelled", None),
    (ValueError("no candles"), "error", "no candles"),
    (KeyError("k"), "error", "'k'"),
    (RuntimeError("x" * 500), "error", "RuntimeError: " + "x" * 300),
])
async def test_work_maps_failures_to_job_state(env, monkeypatch, exc, state, shown):
    async def boom(*a, **k):
        raise exc

    monkeypatch.setattr(api, "run_all", boom)
    monkeypatch.setattr(api, "fetcher", lambda: None)
    job = api.Job("run")
    await api._work(job, job_in())
    assert job.state == state and job.error == shown and job.finished is not None


async def test_strategies_and_bad_coverage_requests(client):
    assert {s["id"] for s in (await client.get("/api/bt/strategies")).json()} >= {"ema_cross", "custom"}
    q = {"symbol": "BTCUSDT", "interval": "5m", "start": T0, "end": T0}
    assert (await client.get("/api/bt/coverage", params=q)).status_code == 400  # end <= start


async def test_job_limits_prune_and_unknown_ids(client, monkeypatch):
    async def idle(job, body):
        await asyncio.sleep(0)

    monkeypatch.setattr(api, "_work", idle)
    monkeypatch.setattr(api, "MAX_JOBS", 2)
    for state in ("done", "error"):  # finished jobs are the ones pruned to stay within MAX_JOBS
        j = api.Job("run")
        j.state = state
        api.JOBS[j.id] = j
    assert (await client.post("/api/bt/jobs", json={"kind": "run", "run": RUN})).status_code == 200
    assert len(api.JOBS) == 2
    for _ in range(api.MAX_RUNNING):  # two live jobs fill the concurrency limit
        j = api.Job("run")
        j.state = "running"
        api.JOBS[j.id] = j
    assert (await client.post("/api/bt/jobs", json={"kind": "run", "run": RUN})).status_code == 429
    assert (await client.delete("/api/bt/jobs/missing")).status_code == 404


async def test_saving_and_reading_runs_require_real_ids(client):
    assert (await client.post("/api/bt/runs", json={"job_id": "missing"})).status_code == 404
    unfinished = api.Job("run")
    api.JOBS[unfinished.id] = unfinished
    assert (await client.post("/api/bt/runs", json={"job_id": unfinished.id})).status_code == 404
    assert (await client.get("/api/bt/runs/" + "0" * 16)).status_code == 404
    assert (await client.get("/api/bt/runs/not-an-id")).status_code == 422
    assert (await client.delete("/api/bt/runs/" + "0" * 16)).json() == {"deleted": 0}
