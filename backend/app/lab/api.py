"""HTTP API for Strategy Lab: script library/CRUD/versions, static validation, local-data inventory, and script runs.
Runs are ordinary jobs in the backtest job table, so progress/cancel/save-run reuse /api/bt/jobs/{id} and /api/bt/runs unchanged."""
from __future__ import annotations

import asyncio
import re
import time

import structlog
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field, model_validator

from ..backtest import api as bt
from ..backtest.data import validate_candles
from ..backtest.service import SYMBOL_RE, ConfigIn
from ..backtest.types import TF_MS
from .runner import ScriptRunError, run_script
from .scripts import MAX_SOURCE, ScriptError, Scripts
from .validate import validate

log = structlog.get_logger()
router = APIRouter(prefix="/api/lab")
_scripts: Scripts | None = None


def scripts() -> Scripts:
    global _scripts
    _scripts = _scripts or Scripts(bt.store().db)
    return _scripts


def _lookup(fn, *a, **k):
    try:
        return fn(*a, **k)
    except KeyError:
        raise HTTPException(404, "unknown script") from None
    except ScriptError as e:
        raise HTTPException(409 if "already exists" in str(e) else 422, str(e)) from None


class SaveIn(BaseModel):
    name: str
    source: str = Field(max_length=MAX_SOURCE)
    id: str | None = None
    note: str = Field("", max_length=200)


class DupIn(BaseModel):
    name: str


class SourceIn(BaseModel):
    source: str = Field(max_length=MAX_SOURCE)


@router.get("/scripts")
def list_scripts() -> list[dict]:
    return scripts().list()


@router.get("/scripts/{sid}")
def get_script(sid: str, version: int | None = None) -> dict:
    return _lookup(scripts().get, sid, version)


@router.get("/scripts/{sid}/versions")
def script_versions(sid: str) -> list[dict]:
    return _lookup(scripts().versions, sid)


@router.post("/scripts")
def save_script(body: SaveIn) -> dict:
    return _lookup(scripts().save, body.name, body.source, body.id, body.note)


@router.post("/scripts/{sid}/duplicate")
def duplicate_script(sid: str, body: DupIn) -> dict:
    return _lookup(scripts().duplicate, sid, body.name)


@router.delete("/scripts/{sid}")
def delete_script(sid: str) -> dict:
    return {"deleted": _lookup(scripts().delete, sid)}


@router.post("/validate")
def validate_script(body: SourceIn) -> dict:
    return validate(body.source)


def format_source(src: str) -> str:
    """Whitespace-only normaliser (tabs -> 4 spaces, trailing blanks stripped, <=2 consecutive blank lines, final newline). Never changes tokens."""
    out = re.sub(r"\n{4,}", "\n\n\n", "\n".join(l.expandtabs(4).rstrip() for l in src.replace("\r\n", "\n").split("\n")))
    return out.strip("\n") + "\n"


@router.post("/format")
def format_script(body: SourceIn) -> dict:
    return {"source": format_source(body.source)}


@router.get("/inventory")
def inventory() -> list[dict]:
    """Locally stored candle sets (what a run can use without any download)."""
    out = []
    for sym, itv, a, b, n in bt.store().db.execute("SELECT symbol, interval, MIN(t), MAX(t), COUNT(*) FROM candles GROUP BY symbol, interval ORDER BY symbol, interval"):
        if itv in TF_MS:
            exp = (b - a) // TF_MS[itv] + 1
            out.append({"symbol": sym, "interval": itv, "first": a, "last": b, "candles": n, "expected": exp, "missing": exp - n})
    return out


@router.get("/data")
def data_status(symbol: str, interval: str, start: int, end: int) -> dict:
    """Coverage + OHLCV integrity of the LOCAL store for one selection. Never downloads."""
    if not SYMBOL_RE.match(symbol) or interval not in TF_MS or end <= start:
        raise HTTPException(400, "invalid symbol, interval or range")
    cov = bt.store().coverage(symbol, interval, start, end)
    bad = validate_candles(bt.store().load(symbol, interval, cov["start"], cov["end"]), TF_MS[interval])
    return {**cov, "integrity_errors": bad[:20], "integrity": "ok" if not bad else "errors", "funding_events": len(bt.store().load_funding(symbol, cov["start"], cov["end"]))}


class RunIn(BaseModel):
    script_id: str | None = None
    source: str | None = Field(None, max_length=MAX_SOURCE)
    name: str = Field("script", max_length=60)
    symbol: str = "BTCUSDT"
    interval: str = "5m"
    start: int
    end: int
    config: ConfigIn = Field(default_factory=ConfigIn)
    params: dict = Field(default_factory=dict)
    magnifier: bool = False
    default_stop_pct: float = Field(1.0, gt=0, le=50)

    @model_validator(mode="after")
    def _check(self) -> "RunIn":
        if (self.script_id is None) == (self.source is None):
            raise ValueError("give exactly one of script_id or source")
        if not SYMBOL_RE.match(self.symbol) or self.interval not in TF_MS or self.end <= self.start:
            raise ValueError("invalid symbol, interval or range")
        return self


async def _work(job: bt.Job, body: RunIn, source: str) -> None:
    job.state = "running"
    try:
        r = await run_script(bt.store(), body.model_dump(include={"symbol", "interval", "start", "end", "params", "magnifier", "default_stop_pct"}) | {"config": body.config.model_dump()},
                             source, body.name, bt.meta_of(body.symbol), job.report, lambda: job.cancel)
        job.result, job.state, job.progress = {"results": [r], "data_hash": r["data"]["hash"]}, "done", 1.0
    except ScriptRunError as e:
        job.detail = e.info
        job.state, job.error = ("cancelled", None) if e.info["kind"] == "cancelled" else ("error", e.info["message"])
    except ValueError as e:  # no local data / bad range
        job.state, job.error, job.detail = "error", str(e), {"kind": "data", "message": str(e), "line": None}
    except Exception as e:  # internal failure: log detail, show a bounded message
        log.error("lab_job_failed", job=job.id, error=repr(e))
        job.state, job.error = "error", f"{type(e).__name__}: {str(e)[:300]}"
    finally:
        job.finished = int(time.time() * 1000)


@router.post("/run")
async def run(body: RunIn) -> dict:
    source = body.source if body.source is not None else _lookup(scripts().get, body.script_id)["source"]
    if sum(j.state in ("queued", "running") for j in bt.JOBS.values()) >= bt.MAX_RUNNING:
        raise HTTPException(429, f"at most {bt.MAX_RUNNING} jobs run at once")
    job = bt.Job("run")
    for old in [j.id for j in sorted(bt.JOBS.values(), key=lambda j: j.created) if j.state not in ("queued", "running")][: max(0, len(bt.JOBS) + 1 - bt.MAX_JOBS)]:
        del bt.JOBS[old]
    bt.JOBS[job.id] = job
    job.task = asyncio.create_task(_work(job, body, source))
    return job.view(False)
