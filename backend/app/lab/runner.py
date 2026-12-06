"""Runs one strategy script in an isolated worker process and turns its raw trades into the same result payload the strategy tester already renders.

Isolation (see validate.py for the in-process layer): fresh interpreter (`-E -s`), scrubbed environment, throw-away cwd, rlimits (CPU, memory on Linux, no file
writes, few fds), socket/subprocess imports blocked, wall-clock watchdog (+ in-worker memory watchdog), kill on cancel. The parent owns ALL I/O: it reads candles from the local store
(never downloads), and computes metrics from the worker's trades with the existing analytics module."""
from __future__ import annotations

import asyncio
import hashlib
import json
import sys
import tempfile
import time
from pathlib import Path
from typing import Callable

from ..backtest.data import Store, validate_candles
from ..backtest.metrics import compute, downsample
from ..backtest.service import MAX_CANDLES, SYMBOL_RE, ConfigIn, build_config, fingerprint
from ..backtest.types import TF_MS, Candle
from .validate import validate

BACKEND_DIR = str(Path(__file__).resolve().parents[2])
BOOT = "import sys; sys.path.insert(0, sys.argv[1]); from app.lab.worker import main; main()"  # -E ignores PYTHON* vars, so the path is passed explicitly
LIMITS = {"wall_s": 180, "cpu_s": 150, "mem_mb": 1536}


class ScriptRunError(Exception):
    """Failure of the script run itself; `info` = {kind, message, line} (kind: validation|script|runtime|limit|cancelled|worker)."""

    def __init__(self, info: dict):
        super().__init__(info.get("message", "script failed"))
        self.info = info


async def run_worker(job: dict, progress: Callable[[float], None], cancelled: Callable[[], bool], limits: dict | None = None) -> dict:
    """Spawn the worker, feed it `job`, return its payload. Raises ScriptRunError."""
    lim = {**LIMITS, **(limits or {})}
    job = {**job, "limits": lim}
    env = {"PYTHONHASHSEED": "0", "PYTHONDONTWRITEBYTECODE": "1", "PATH": "/usr/bin:/bin"}
    with tempfile.TemporaryDirectory(prefix="lab_") as cwd:
        proc = await asyncio.create_subprocess_exec(sys.executable, "-E", "-s", "-c", BOOT, BACKEND_DIR, cwd=cwd, env=env, limit=2**30,
                                                    stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
        result: dict | None = None
        error: dict | None = None
        stop: dict | None = None

        async def feed() -> None:
            try:
                proc.stdin.write(json.dumps(job).encode())
                await proc.stdin.drain()
                proc.stdin.close()
            except (BrokenPipeError, ConnectionResetError):
                pass  # worker died early; its exit status is reported below

        async def read() -> None:
            nonlocal result, error
            async for raw in proc.stdout:
                line = raw.decode("utf-8", "replace")
                if line.startswith("@P "):
                    progress(float(line[3:]))
                elif line.startswith("@R "):
                    result = json.loads(line[3:])
                elif line.startswith("@E "):
                    error = json.loads(line[3:])

        async def watch() -> None:
            nonlocal stop
            t0 = time.monotonic()
            while proc.returncode is None:
                await asyncio.sleep(0.4)
                if cancelled():
                    stop = {"kind": "cancelled", "message": "cancelled by user", "line": None}
                elif time.monotonic() - t0 > lim["wall_s"]:
                    stop = {"kind": "limit", "message": f"time limit of {lim['wall_s']}s exceeded", "line": None}
                if stop:
                    proc.kill()
                    return

        errbuf: list[bytes] = []

        async def drain_err() -> None:
            async for raw in proc.stderr:
                if sum(map(len, errbuf)) < 4000:
                    errbuf.append(raw)

        w = asyncio.create_task(watch())
        try:
            await asyncio.gather(feed(), read(), drain_err(), proc.wait())
        except asyncio.CancelledError:
            proc.kill()
            raise
        finally:
            w.cancel()
            if proc.returncode is None:
                proc.kill()
    if stop:
        raise ScriptRunError(stop)
    if error:
        raise ScriptRunError(error)
    if result is None:
        why = b"".join(errbuf).decode("utf-8", "replace").strip().splitlines()
        sig = f" (signal {-proc.returncode})" if proc.returncode and proc.returncode < 0 else ""
        raise ScriptRunError({"kind": "limit" if proc.returncode and proc.returncode < 0 else "worker", "line": None,
                              "message": f"worker exited without a result{sig}" + (f": {why[-1][:300]}" if why else "")})
    return result


def local_data(store: Store, symbol: str, interval: str, start: int, end: int) -> tuple[list[Candle], dict, list[str]]:
    """Candles from the local store ONLY (no network). -> (candles, coverage, warnings)."""
    if not SYMBOL_RE.match(symbol) or interval not in TF_MS:
        raise ValueError("invalid symbol or interval")
    if end <= start:
        raise ValueError("end must be after start")
    if (end - start) // TF_MS[interval] > MAX_CANDLES:
        raise ValueError(f"range too large (> {MAX_CANDLES} candles)")
    cov = store.coverage(symbol, interval, start, end)
    candles = store.load(symbol, interval, cov["start"], cov["end"])
    if not candles:
        raise ValueError(f"no local {symbol} {interval} candles in this range; download them in Backtesting first")
    warnings = []
    if cov["missing"]:
        warnings.append(f"{cov['missing']} candle(s) missing in {cov['missing_ranges_total']} range(s): not fabricated; pending orders and strategy state reset at each hole")
    bad = validate_candles(candles, TF_MS[interval])
    cov["integrity_errors"] = bad[:20]
    if bad:
        warnings.append(f"OHLCV integrity errors: {bad[:3]}")
    return candles, cov, warnings


async def run_script(store: Store, spec: dict, source: str, name: str, meta: dict | None, progress: Callable[[str, float], None],
                     cancelled: Callable[[], bool], limits: dict | None = None) -> dict:
    """spec: symbol, interval, start, end, config(dict), params(dict), magnifier(bool), default_stop_pct. -> result payload (same shape as backtest `execute`)."""
    v = validate(source)
    if not v["ok"]:
        d = next(d for d in v["diagnostics"] if d["severity"] == "error")
        raise ScriptRunError({"kind": "validation", "message": d["message"], "line": d["line"]})
    sym, itv = spec["symbol"], spec["interval"]
    progress("loading local data", 0.02)
    candles, cov, warnings = await asyncio.to_thread(local_data, store, sym, itv, spec["start"], spec["end"])
    cfg = build_config(ConfigIn(**spec.get("config", {})), sym, meta)
    funding = store.load_funding(sym, cov["start"], cov["end"])
    if not funding:
        warnings.append("no local funding history: funding cost = 0 (not estimated)")
    subs, sub_tf = [], None
    if spec.get("magnifier") and TF_MS[itv] > TF_MS["1m"]:
        subs = store.load(sym, "1m", cov["start"], cov["end"])
        sub_tf = TF_MS["1m"]
        if not subs:
            warnings.append("magnifier requested but no local 1m candles: ambiguous SL/TP candles use the conservative stop-first rule")
    job = {"source": source, "params": spec.get("params") or {}, "default_stop_pct": spec.get("default_stop_pct", 1.0), "config": cfg.to_dict(), "tf_ms": TF_MS[itv],
           "candles": [list(c) for c in candles], "funding": funding, "sub_candles": [list(c) for c in subs] or None, "sub_tf_ms": sub_tf}
    out = await run_worker(job, lambda f: progress("simulating", 0.1 + 0.85 * f), cancelled, limits)
    progress("computing metrics", 0.97)
    tf = TF_MS[itv]
    m = compute(out["trades"], out["equity"], cfg, tf, warnings)
    if out["stats"].get("gaps"):
        m["warnings"] = [*m["warnings"], f"{out['stats']['gaps']} data gap(s) encountered during simulation"]
    data_hash = fingerprint(candles)
    rid = hashlib.sha256(json.dumps([source, spec.get("params"), cfg.to_dict(), data_hash, itv, sym, bool(subs)], sort_keys=True, default=str).encode()).hexdigest()[:16]
    return {"id": rid, "strategy": {"id": "script", "params": spec.get("params") or {}}, "strategy_name": name, "config": cfg.to_dict(), "symbol": sym, "interval": itv,
            "start": cov["start"], "end": cov["end"], "market": "usdm", "exchange": "binance",
            "data": {"hash": data_hash, "candles": len(candles), "coverage": cov, "funding_events": len(funding), "magnifier": bool(subs)},
            "metrics": m, "trades": out["trades"], "curve": downsample(out["equity"]), "engine": out["stats"], "logs": out["logs"]}
