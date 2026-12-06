"""Runs the REAL `run_analysis` (collector -> evidence -> agents -> guards -> gates -> debate -> trader) over synthetic data with the mock provider, then
serialises every stage for the dashboard. Safety: sockets are blocked, boto3 / botocore must not be importable-by-use, counters are asserted to be zero.

    PYTHONDONTWRITEBYTECODE=1 ai/.venv/bin/python ai/demo/runner.py      (from the repo root; writes ai/demo/web/data.js)
"""
from __future__ import annotations

import hashlib
import json
import socket
import sys
import time
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
sys.dont_write_bytecode = True
sys.path[:0] = [str(HERE.parent), str(HERE)]  # ai/ (orderflow_ai, tests) and ai/demo

COUNTERS = {"bedrock_calls": 0, "aws_calls": 0, "external_model_calls": 0, "live_market_requests": 0, "trading_requests": 0, "socket_attempts": 0}


def _blocked(*a: Any, **k: Any) -> None:
    COUNTERS["socket_attempts"] += 1
    raise RuntimeError("network is disabled in the offline demo")


for _n in ("connect", "connect_ex", "bind", "sendto", "sendall"):
    setattr(socket.socket, _n, _blocked)
socket.create_connection = socket.getaddrinfo = _blocked  # type: ignore[assignment]

import mock_provider as mp  # noqa: E402
import synth  # noqa: E402
from orderflow_ai import evidence as ev  # noqa: E402
from orderflow_ai.agents import ACCEPTED_STOP_REASONS, system_prompt  # noqa: E402
from orderflow_ai.analysis import ANALYSTS, _conflict_gate, _direction_gate, run_analysis  # noqa: E402
from orderflow_ai.config import Settings  # noqa: E402
from orderflow_ai.snapshot import MarketSnapshot  # noqa: E402
from tests.test_collector import collect  # noqa: E402

assert "boto3" not in sys.modules and "botocore" not in sys.modules, "AWS SDK must never be imported by the demo"

ROLE = {"trend": "Trend Analyst", "structure": "Structure Analyst", "orderflow": "Orderflow Analyst", "momentum": "Momentum Analyst", "bull": "Bull Researcher",
        "bear": "Bear Researcher", "trader": "Trader"}
VALIDATORS = ["Pydantic schema (extra=forbid, frozen)", "role_source_ids: only ids present in this agent's own packet may be cited", "metric_claim guard (no RSI/EMA/ATR/CVD claims)",
              "unsupported_number guard (typed evidence pools)", "role-specific checks (structure candles / levels, thesis side, orderflow needs verified fp or book)"]


def _agent(name: str, snap: MarketSnapshot, res: Any, log: dict[str, dict[str, Any]], sid: str) -> dict[str, Any]:
    e = next(x for x in res.executions if x.agent == name)
    rep = getattr(res, name, None)
    call = log.get(name)
    ids = ev.role_source_ids(snap, name)
    ok = e.status == "ok"
    out: dict[str, Any] = {"name": name, "title": ROLE[name], "status": e.status, "error_code": e.error_code, "error_detail": e.error_detail, "source_ids": ids,
                           "latency_ms_simulated": e.latency_ms, "model_id": e.model_id, "report": json.loads(rep.model_dump_json()) if rep is not None else None,
                           "facts": call["facts"] if call else None, "input_sha256": hashlib.sha256(call["user_text"].replace(snap.snapshot_id, sid).encode()).hexdigest()[:16] if call else None,
                           "input_chars": len(call["user_text"]) if call else None, "input_summary": _input_summary(name, call["user_text"].replace(snap.snapshot_id, sid)) if call else None,
                           "observed_concurrent_calls_at_start": call["concurrent_at_start"] if call else None}
    if name == "trader":
        out["withheld_audit_only"] = json.loads(res.withheld_trader_proposal_audit_only.model_dump_json()) if res.withheld_trader_proposal_audit_only else None
        out["report"] = json.loads(rep.model_dump_json()) if rep is not None else out["withheld_audit_only"]
    gate_failed = e.error_code == "DIRECTIONAL_GATE"  # the report itself passed every guard; the code-side gate then withheld it
    out["validation"] = [{"rule": r, "result": "passed" if ok or gate_failed else ("failed" if e.status == "failed" else "not run")} for r in VALIDATORS] if e.status != "not_run" else []
    if name == "trader" and rep is not None or gate_failed:
        prop = rep or res.withheld_trader_proposal_audit_only
        reps = {n: getattr(res, n) for n in ("trend", "structure", "momentum", "bull", "bear")}
        for label, g in (("direction gate: orderflow bias must match the proposal", _direction_gate(prop, res.orderflow)), ("conflict gate: other analysts / opposing researcher must not contradict", _conflict_gate(prop, reps))):
            out["validation"].append({"rule": label, "result": "passed" if g is None else "BLOCKED", "detail": g})
    return out


def _input_summary(name: str, text: str) -> list[str]:
    head = text.split("SNAPSHOT_DIGEST:\n", 1)[-1].split("\n", 1)[0]
    p = json.loads(head)
    s = [f"{len(text):,} chars of JSON; snapshot_id {p['snapshot_id'][:13]}...; decision_time {p['decision_time']}"]
    if "closed_candles" in p:
        s.append("closed candles: " + ", ".join(f"{tf}x{len(v)}" for tf, v in p["closed_candles"].items()))
    if "footprint" in p:
        s.append("footprint coverage: " + ", ".join(f"{tf} v{x['verified']}/i{x['incomplete']}/u{x['unverified']}" for tf, x in p["footprint"].items() if tf in ev.FOOTPRINT_TFS))
    if name in ("bull", "bear", "trader"):
        s.append("+ the four analyst reports (orderflow: only source-checked reliable_evidence)" + ("; + both theses and the code-built debate" if name == "trader" else ""))
    return s


def run_scenario(key: str) -> dict[str, Any]:
    sc = synth.SCENARIOS[key]
    term = synth.demo_terminal(sc)
    snap = collect(term)
    prov = mp.MockProvider(trader_overreach=sc.overreaching_trader)
    res = run_analysis(snap, lambda: prov, Settings(), agent_timeout=30)
    log = {c["role"]: c for c in prov.log}
    paths = sorted({p for p, _ in term.calls})
    assert all(p.startswith("/api/") for p in paths)  # fake terminal only; nothing left the process
    agents = {n: _agent(n, snap, res, log, f"snap_demo_{key}") for n in mp.LATENCY_MS}
    parallel = {"analysts_max_observed_concurrency": max((c["concurrent_at_start"] for c in prov.log if c["role"] in ANALYSTS), default=0),
                "researchers_max_observed_concurrency": max((c["concurrent_at_start"] for c in prov.log if c["role"] in ("bull", "bear")), default=0),
                "bull_bear_input_identical": len({c["input_sha256"] for c in prov.log if c["role"] in ("bull", "bear")}) == 1 if {"bull", "bear"} <= set(log) else None}
    quality = json.loads(res.data_quality.model_dump_json())
    prompts_hash = {n: system_prompt(n)[:60] for n in mp.LATENCY_MS}
    return {"key": key, "title": sc.title, "overview": synth.display_overview(sc), "snapshot_id": f"snap_demo_{key}", "decision_time": snap.decision_time.isoformat(),
            "status": res.status, "wait_reasons": list(res.wait_reasons), "model_calls_counted_by_pipeline": res.model_calls, "agents": agents,
            "debate": json.loads(res.debate.model_dump_json()) if res.debate else None, "data_quality": quality, "limitations": list(res.limitations),
            "preflight": list(ev.preflight(snap)), "parallel": parallel, "terminal_paths_hit_on_fake_transport": paths, "fake_terminal_requests": len(term.calls),
            "snapshot_errors": list(snap.errors), "trader_decision": res.trader.decision if res.trader else "NO_TRADE" if res.status == "COMPLETE" else None,
            "final": "WAIT" if res.trader is None or res.trader.decision == "NO_TRADE" else res.trader.decision, "system_prompts_head": prompts_hash,
            "overreach_mock": sc.overreaching_trader}


def main() -> None:
    t0 = time.time()
    data = {"scenarios": {k: run_scenario(k) for k in synth.SCENARIOS}, "counters": COUNTERS, "accepted_stop_reasons": sorted(ACCEPTED_STOP_REASONS), "analysts": list(ANALYSTS),
            "safety_constants": {"execution_mode": Settings().execution_mode, "bedrock_enabled": Settings().bedrock_enabled, "symbol": Settings().symbol}}
    assert "boto3" not in sys.modules and "botocore" not in sys.modules, "AWS SDK got imported during the run"
    assert not any(COUNTERS.values()), COUNTERS
    out = HERE / "web"
    out.mkdir(exist_ok=True)
    (out / "data.js").write_text("window.DEMO_DATA = " + json.dumps(data, indent=1) + ";\n")
    for k, s in data["scenarios"].items():
        print(f"{k} {s['title']:<24} pipeline={s['status']:<8} final={s['final']:<5} calls={s['model_calls_counted_by_pipeline']} par={s['parallel']['analysts_max_observed_concurrency']}/{s['parallel']['researchers_max_observed_concurrency']} {s['wait_reasons'][:1]}")
    print(f"counters {COUNTERS}  ({time.time() - t0:.1f}s)")


if __name__ == "__main__":
    main()
