"""Isolated worker: `python -m app.lab.worker`. Reads ONE job as JSON on stdin, runs the user strategy through the shared backtest engine, writes
`@P <fraction>` progress lines and a final `@R <json>` (result) or `@E <json>` (error) line on stdout. The parent (runner.py) loads data and computes
metrics; this process never touches the database, network or filesystem."""
from __future__ import annotations

import json
import os
import sys
import threading
import time
import traceback

from ..backtest.engine import Cancelled, run_backtest
from ..backtest.types import Candle, Config
from .sdk import ScriptError, ScriptStrategy
from .validate import load_strategy


def _lock_down(cpu_s: int, mem_mb: int) -> None:
    sys.modules["socket"] = sys.modules["_socket"] = sys.modules["subprocess"] = None  # type: ignore[assignment]  # any later import raises ImportError
    sys.setrecursionlimit(400)
    try:
        import resource
        resource.setrlimit(resource.RLIMIT_CPU, (cpu_s, cpu_s + 1))
        resource.setrlimit(resource.RLIMIT_FSIZE, (0, 0))  # no file writes
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        resource.setrlimit(resource.RLIMIT_NOFILE, (16, 16))
        if sys.platform.startswith("linux"):  # macOS does not enforce RLIMIT_AS; the parent's RSS watchdog covers it there
            resource.setrlimit(resource.RLIMIT_AS, (mem_mb * 2**20, mem_mb * 2**20))
    except (ImportError, ValueError, OSError) as e:
        sys.stderr.write(f"rlimit setup failed: {e}\n")


def _watch_memory(mem_mb: int) -> None:
    """Portable memory cap (RLIMIT_AS is not enforced on macOS): a daemon thread polls peak RSS and exits hard when it is exceeded. Scripts cannot import threading."""
    import resource
    unit = 1 if sys.platform == "darwin" else 1024  # ru_maxrss: bytes on macOS, KB on Linux

    def loop() -> None:
        while True:
            time.sleep(0.05)
            if resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * unit > mem_mb * 2**20:
                os.write(1, ("@E " + json.dumps({"kind": "limit", "message": f"memory limit of {mem_mb} MB exceeded", "line": None}) + "\n").encode())
                os._exit(3)
    threading.Thread(target=loop, daemon=True).start()


def _error(kind: str, e: BaseException) -> dict:
    line = None
    for fr in traceback.extract_tb(e.__traceback__):
        if fr.filename == "<strategy>":
            line = fr.lineno
    msg = str(e) or type(e).__name__
    return {"kind": kind, "type": type(e).__name__, "message": msg, "line": line}


def main() -> None:
    out = sys.stdout
    job = json.loads(sys.stdin.read())
    lim = job["limits"]
    _lock_down(int(lim["cpu_s"]), int(lim["mem_mb"]))
    _watch_memory(int(lim["mem_mb"]))
    try:
        logs: list[str] = []
        cls = load_strategy(job["source"], lambda m: logs.append(m) if len(logs) < 500 else None)
        strat = ScriptStrategy(cls, job.get("params"), job.get("default_stop_pct", 1.0))
        strat.logs = logs
        cfg = Config(**job["config"])
        candles = [Candle(*r) for r in job["candles"]]
        subs = [Candle(*r) for r in job["sub_candles"]] if job.get("sub_candles") else None

        def progress(i: int, n: int) -> None:
            out.write(f"@P {i / max(n, 1):.4f}\n")
            out.flush()

        res = run_backtest(candles, strat, cfg, job["tf_ms"], funding=[tuple(f) for f in job.get("funding", [])], sub_candles=subs,
                           sub_tf_ms=job.get("sub_tf_ms"), progress=progress)
        payload = {"trades": res.trades, "equity": res.equity, "stats": res.stats, "logs": strat.logs + res.logs}
        out.write("@R " + json.dumps(payload) + "\n")
    except Cancelled:
        out.write("@E " + json.dumps({"kind": "cancelled", "message": "cancelled", "line": None}) + "\n")
    except MemoryError as e:
        out.write("@E " + json.dumps({"kind": "limit", "message": "memory limit exceeded", "line": _error("", e)["line"]}) + "\n")
    except ScriptError as e:
        out.write("@E " + json.dumps(_error("script", e)) + "\n")
    except ValueError as e:  # policy violation from load_strategy, or a bad engine input
        out.write("@E " + json.dumps(_error("validation", e)) + "\n")
    except Exception as e:  # noqa: BLE001 - user code may raise anything; it is reported, never propagated
        out.write("@E " + json.dumps(_error("runtime", e)) + "\n")
    out.flush()


if __name__ == "__main__":
    main()
