"""HTTP API for the strategy tester: background jobs (run / optimise) with progress + cancel, saved runs, cached candles and coverage.
Jobs live in memory (bounded); only explicitly saved runs are persisted. Nothing here places orders or touches the live pipeline."""
from __future__ import annotations

import asyncio
import json
import time
import uuid
from typing import Callable, Literal

import structlog
from fastapi import APIRouter, HTTPException, Path
from pydantic import BaseModel, Field

from .data import Fetcher, Store
from .engine import Cancelled
from .optimize import optimize
from .service import SYMBOL_RE, RunSpec, build_config, prepare, run_all
from .strategies import REGISTRY, catalog
from .types import TF_MS

log = structlog.get_logger()
router = APIRouter(prefix="/api/bt")
MAX_RUNNING, MAX_JOBS = 2, 30
meta_of: Callable[[str], dict | None] = lambda s: None  # noqa: E731  (set by main: exchange tick/step sizes)
_store: Store | None = None
_fetcher: Fetcher | None = None
JOBS: dict[str, "Job"] = {}


def store() -> Store:
    global _store
    _store = _store or Store()
    return _store


def fetcher() -> Fetcher:
    global _fetcher
    _fetcher = _fetcher or Fetcher(store())
    return _fetcher


async def shutdown() -> None:
    for j in JOBS.values():
        j.cancel = True
    if _fetcher:
        await _fetcher.close()


class OptIn(BaseModel):
    grid: dict[str, list] = Field(min_length=1, max_length=4)
    train_frac: float = Field(0.7, ge=0.3, le=0.9)
    min_trades: int = Field(20, ge=1, le=10_000)
    dd_penalty: float = Field(1.5, ge=0, le=20)
    folds: int = Field(4, ge=2, le=8)
    top_k: int = Field(5, ge=1, le=10)


class JobIn(BaseModel):
    kind: Literal["run", "optimize"] = "run"
    run: RunSpec
    optimize: OptIn | None = None


class Job:
    def __init__(self, kind: str):
        self.id, self.kind, self.state, self.stage, self.progress = uuid.uuid4().hex[:12], kind, "queued", "queued", 0.0
        self.created, self.finished = int(time.time() * 1000), None
        self.result: dict | None = None
        self.error: str | None = None
        self.detail: dict | None = None  # structured failure info (script errors: kind, line)
        self.cancel = False
        self.task: asyncio.Task | None = None

    def report(self, stage: str, f: float) -> None:
        self.stage, self.progress = stage, max(0.0, min(1.0, f))

    def view(self, full: bool) -> dict:
        d = {"id": self.id, "kind": self.kind, "state": self.state, "stage": self.stage, "progress": self.progress, "created": self.created, "finished": self.finished, "error": self.error, "detail": self.detail}
        return {**d, "result": self.result} if full else d


async def _work(job: Job, body: JobIn) -> None:
    job.state = "running"
    try:
        if job.kind == "run":
            job.result = await run_all(body.run, store(), fetcher(), job.report, lambda: job.cancel, meta_of(body.run.symbol))
        else:
            spec = body.run
            prep = await prepare(spec, store(), fetcher(), job.report, meta_of(spec.symbol))
            o, s = body.optimize, spec.strategies[0]
            cfg, tf = build_config(spec.config, spec.symbol, prep.meta), TF_MS[spec.interval]
            job.result = {"optimization": await asyncio.to_thread(
                optimize, prep.candles, prep.funding, s.id, s.params, o.grid, cfg, tf, train_frac=o.train_frac, min_trades=o.min_trades, dd_penalty=o.dd_penalty, folds=o.folds,
                top_k=o.top_k, progress=lambda f: job.report("optimizing", 0.4 + 0.6 * f), cancel=lambda: job.cancel), "data_hash": prep.data_hash, "warnings": prep.warnings}
        job.state, job.progress = "done", 1.0
    except Cancelled:
        job.state, job.stage = "cancelled", "cancelled"
    except (ValueError, KeyError) as e:  # bad parameters / no data: the user can fix these
        job.state, job.error = "error", str(e)
    except Exception as e:  # upstream or internal failure: log the detail, show a bounded message
        log.error("bt_job_failed", job=job.id, error=repr(e))
        job.state, job.error = "error", f"{type(e).__name__}: {str(e)[:300]}"
    finally:
        job.finished = int(time.time() * 1000)


@router.get("/strategies")
def strategies() -> list[dict]:
    return catalog()


@router.get("/coverage")
def coverage(symbol: str, interval: str, start: int, end: int) -> dict:
    if not SYMBOL_RE.match(symbol) or interval not in TF_MS or end <= start:
        raise HTTPException(400, "invalid symbol, interval or range")
    return store().coverage(symbol, interval, start, end)


@router.get("/candles")
def candles(symbol: str, interval: str, start: int, end: int) -> list[list]:
    if not SYMBOL_RE.match(symbol) or interval not in TF_MS or end <= start or (end - start) // TF_MS[interval] > 100_000:
        raise HTTPException(400, "invalid symbol, interval or range")
    return [list(c) for c in store().load(symbol, interval, start, end)]


@router.post("/jobs")
async def start_job(body: JobIn) -> dict:
    if body.kind == "optimize":
        if body.optimize is None or len(body.run.strategies) != 1:
            raise HTTPException(422, "optimize needs an `optimize` block and exactly one strategy")
        bad = [k for k in body.optimize.grid if k not in {p["key"] for p in REGISTRY[body.run.strategies[0].id].schema}]
        if bad:
            raise HTTPException(422, f"unknown parameter(s) in grid: {bad}")
    if sum(j.state in ("queued", "running") for j in JOBS.values()) >= MAX_RUNNING:
        raise HTTPException(429, f"at most {MAX_RUNNING} jobs run at once")
    job = Job(body.kind)
    for old in [j.id for j in sorted(JOBS.values(), key=lambda j: j.created) if j.state not in ("queued", "running")][: max(0, len(JOBS) + 1 - MAX_JOBS)]:
        del JOBS[old]
    JOBS[job.id] = job
    job.task = asyncio.create_task(_work(job, body))
    return job.view(False)


@router.get("/jobs/{jid}")
def get_job(jid: str, result: bool = True) -> dict:
    if jid not in JOBS:
        raise HTTPException(404, "unknown job")
    j = JOBS[jid]
    return j.view(result and j.state == "done")


@router.delete("/jobs/{jid}")
def cancel_job(jid: str) -> dict:
    if jid not in JOBS:
        raise HTTPException(404, "unknown job")
    JOBS[jid].cancel = True
    return JOBS[jid].view(False)


class SaveIn(BaseModel):
    job_id: str
    name: str = Field("", max_length=80)


@router.post("/runs")
def save_runs(body: SaveIn) -> list[str]:
    j = JOBS.get(body.job_id)
    if not j or j.state != "done" or "results" not in (j.result or {}):
        raise HTTPException(404, "no finished backtest job with that id")
    db, now, ids = store().db, int(time.time() * 1000), []
    with db:
        for r in j.result["results"]:
            db.execute("INSERT OR REPLACE INTO runs VALUES(?,?,?,?,?,?)", (r["id"], now, body.name or r["strategy_name"], json.dumps(r["strategy"]), json.dumps(r["config"]), json.dumps(r)))
            ids.append(r["id"])
    return ids


@router.get("/runs")
def list_runs() -> list[dict]:
    out = []
    for rid, created, name, strat, res in store().db.execute("SELECT id,created,name,strategy,result FROM runs ORDER BY created DESC LIMIT 200"):
        r = json.loads(res)
        out.append({"id": rid, "created": created, "name": name, "strategy": json.loads(strat), "symbol": r["symbol"], "interval": r["interval"], "start": r["start"], "end": r["end"],
                    "data_hash": r["data"]["hash"], "net_profit": r["metrics"]["profitability"]["net_profit"], "trades": r["metrics"]["trading"]["total_trades"]})
    return out


@router.get("/runs/{rid}")
def get_run(rid: str = Path(pattern=r"^[0-9a-f]{16}$")) -> dict:
    row = store().db.execute("SELECT result FROM runs WHERE id=?", (rid,)).fetchone()
    if not row:
        raise HTTPException(404, "unknown run")
    return json.loads(row[0])


@router.delete("/runs/{rid}")
def delete_run(rid: str = Path(pattern=r"^[0-9a-f]{16}$")) -> dict:
    with store().db:
        n = store().db.execute("DELETE FROM runs WHERE id=?", (rid,)).rowcount
    return {"deleted": n}
