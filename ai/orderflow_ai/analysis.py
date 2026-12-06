"""Bounded analysis workflow over ONE snapshot: 4 analysts (parallel) -> bull + bear (parallel, independent) -> debate (code) -> trader.

At most 7 model calls per run, no loops, no retries here, no recursion. Every agent receives packets built from the same `MarketSnapshot` object,
so snapshot_id / schema_version / decision_time are identical for all of them. Any failed stage stops the pipeline: later agents are `not_run`
and the result is WAIT (no proposal). Nothing in this module fetches data, sizes a position or places an order.
"""
from __future__ import annotations

import math
import time
import uuid
from collections.abc import Callable
from concurrent.futures import Future, ThreadPoolExecutor
from concurrent.futures import TimeoutError as FutureTimeout
from datetime import datetime, timezone

from orderflow_ai import evidence as ev
from orderflow_ai.agents import AgentResult, run_agent
from orderflow_ai.analysis_schemas import (AgentExecution, AgentName, AnalysisResult, DebateSynthesis, MomentumReport, OrderflowReport, StructureReport, Thesis,
                                           TraderProposal, TrendReport)
from orderflow_ai.config import Settings
from orderflow_ai.providers.base import LLMProvider
from orderflow_ai.snapshot import MarketSnapshot

ANALYSTS: tuple[AgentName, ...] = ("trend", "structure", "orderflow", "momentum")
_RANK = {"low": 0, "moderate": 1, "high": 2}


def _direction_gate(trader: object, orderflow: object) -> str | None:
    """WAIT reason when a LONG/SHORT proposal is not backed by matching orderflow bias (neutral / insufficient_data / opposite all fail); NO_TRADE always passes."""
    if not isinstance(trader, TraderProposal) or trader.decision == "NO_TRADE" or not isinstance(orderflow, OrderflowReport):
        return None
    need = "bullish" if trader.decision == "LONG" else "bearish"
    if orderflow.directional_bias == need:
        return None
    return f"trader proposed {trader.decision} but orderflow is {orderflow.directional_bias} (directional bias must be {need}): forced to WAIT, proposal withheld"


def _conflict_gate(trader: object, reports: dict[str, object]) -> str | None:
    """WAIT reason when a LONG/SHORT proposal is contradicted by the other analysts: two or more of trend / structure / momentum point the opposite way, or the
    opposing researcher's conviction is higher than the supporting one's. A failed or absent report cannot veto here (a failed analyst already forces WAIT)."""
    if not isinstance(trader, TraderProposal) or trader.decision == "NO_TRADE":
        return None
    long = trader.decision == "LONG"
    opp = "bearish" if long else "bullish"
    t, st, m = reports.get("trend"), reports.get("structure"), reports.get("momentum")
    votes = {"trend": getattr(t, "direction", None), "structure": getattr(st, "structure_bias", None), "momentum": getattr(m, "momentum", None)}
    against = sorted(n for n, v in votes.items() if v == opp)
    if len(against) >= 2:
        return f"trader proposed {trader.decision} but {' and '.join(against)} are {opp}: forced to WAIT, proposal withheld"
    sup, con = (reports.get("bull"), reports.get("bear")) if long else (reports.get("bear"), reports.get("bull"))
    if isinstance(sup, Thesis) and isinstance(con, Thesis) and _RANK[con.conviction] > _RANK[sup.conviction]:
        return f"trader proposed {trader.decision} but the opposing researcher has higher conviction ({con.conviction} > {sup.conviction}): forced to WAIT, proposal withheld"
    return None


def _failed(name: AgentName, snap: MarketSnapshot, code: str, detail: str, status: str = "failed") -> AgentResult:
    return AgentResult(AgentExecution(agent=name, status=status, snapshot_id=snap.snapshot_id, schema_version=snap.schema_version,  # type: ignore[arg-type]
                                      decision_time=snap.decision_time, error_code=code, error_detail=detail), None)


def _stage(pool: ThreadPoolExecutor, workers: int, timeout: float, factory: Callable[[], LLMProvider], snap: MarketSnapshot,
           jobs: dict[AgentName, str]) -> dict[AgentName, AgentResult]:
    """Run the jobs concurrently (bounded by the pool) and collect them. A job past the deadline is marked failed; it is never re-run or replaced."""
    deadline = time.monotonic() + timeout * math.ceil(len(jobs) / workers)
    # The same absolute deadline goes to the provider: it starts no attempt (first or retry) after the stage has given up. An attempt already in
    # flight cannot be cancelled (see providers/bedrock.py), so it may still finish and be billed; it just can never be followed by another.
    futs: dict[AgentName, Future[AgentResult]] = {n: pool.submit(run_agent, factory, n, snap, text, deadline) for n, text in jobs.items()}
    out: dict[AgentName, AgentResult] = {}
    for n, f in futs.items():
        try:
            out[n] = f.result(timeout=max(0.0, deadline - time.monotonic()))
        except FutureTimeout:
            f.cancel()  # not started -> never runs; already running -> cannot be aborted, but the deadline above forbids any further attempt
            out[n] = _failed(n, snap, "TIMEOUT", "agent exceeded the workflow deadline")
        except Exception:  # noqa: BLE001 - run_agent already sanitises; this is a last-resort guard
            out[n] = _failed(n, snap, "UNEXPECTED", "unexpected agent failure")
    return out


# Orderflow claims the code has labelled incomplete/unverified stay in the stored report (audit) but are never handed to later agents as trusted input.
# reasoning_summary of the orderflow report is also kept out: free text could paraphrase an unverified / incomplete claim, and only the structured
# reliable_evidence (source-checked) may reach later agents.
_UNTRUSTED_FIELDS = {"incomplete_evidence", "unverified_evidence"}
_UNTRUSTED_BY_AGENT = {"orderflow": _UNTRUSTED_FIELDS | {"reasoning_summary"}}


def synthesize_debate(bull: Thesis, bear: Thesis) -> DebateSynthesis:
    """Deterministic comparison of the two finished theses (no model call)."""
    diff = _RANK[bull.conviction] - _RANK[bear.conviction]
    shared = tuple(dict.fromkeys((*bull.missing_or_unreliable_data, *bear.missing_or_unreliable_data)))[:8]
    return DebateSynthesis(bull_conviction=bull.conviction, bear_conviction=bear.conviction, stronger_side="bull" if diff > 0 else "bear" if diff < 0 else "balanced",
                           disagreements=(f"bull: {bull.thesis}"[:400], f"bear: {bear.thesis}"[:400]), shared_limitations=shared)


def run_analysis(snap: MarketSnapshot, factory: Callable[[], LLMProvider], s: Settings, *, agent_timeout: float | None = None) -> AnalysisResult:
    if snap.schema_version != "2":  # SnapshotModel already pins this; refuse anything that bypassed validation
        raise ValueError("MarketSnapshot schema_version 2 is required")
    t0 = time.monotonic()
    timeout = agent_timeout if agent_timeout is not None else s.bedrock_timeout_seconds * (1 + s.bedrock_max_retries) + 10
    workers = s.analysis_max_concurrency
    results: dict[AgentName, AgentResult] = {}
    wait: list[str] = list(ev.preflight(snap))
    quality = ev.snapshot_quality(snap)

    if not wait:
        pool = ThreadPoolExecutor(max_workers=workers, thread_name_prefix="agent")
        try:
            results |= _stage(pool, workers, timeout, factory, snap, {
                "trend": ev.analyst_packet(snap, ev.TREND_TFS), "structure": ev.analyst_packet(snap, ev.STRUCTURE_TFS),
                "orderflow": ev.orderflow_packet(snap), "momentum": ev.analyst_packet(snap, ev.MOMENTUM_TFS, live=True)})
            if all(results[a].report is not None for a in ANALYSTS):
                digest = ev.digest_packet(snap)
                reports = "ANALYST_REPORTS:\n" + "\n".join(f'{a}: {results[a].report.model_dump_json(exclude=_UNTRUSTED_BY_AGENT.get(a, set()) | _UNTRUSTED_FIELDS)}' for a in ANALYSTS)  # type: ignore[union-attr]
                shared = f"SNAPSHOT_DIGEST:\n{digest}\n{reports}"  # byte-identical for both researchers; neither sees the other's thesis
                results |= _stage(pool, workers, timeout, factory, snap, {"bull": shared, "bear": shared})
                bull, bear = results["bull"].report, results["bear"].report
                if isinstance(bull, Thesis) and isinstance(bear, Thesis):
                    debate = synthesize_debate(bull, bear)
                    trader_in = f"{shared}\nBULL_THESIS: {bull.model_dump_json()}\nBEAR_THESIS: {bear.model_dump_json()}\nDEBATE: {debate.model_dump_json()}"
                    results |= _stage(pool, workers, timeout, factory, snap, {"trader": trader_in})
        finally:
            pool.shutdown(wait=False, cancel_futures=True)

    order: tuple[AgentName, ...] = (*ANALYSTS, "bull", "bear", "trader")
    execs = tuple(results[n].execution if n in results else _failed(n, snap, "NOT_RUN", "an earlier stage did not complete", "not_run").execution for n in order)
    for e in execs:
        if e.status == "failed":
            wait.append(f"{e.agent} agent failed: {e.error_code}")
    rep = {n: results[n].report if n in results else None for n in order}
    bull, bear, trader = rep["bull"], rep["bear"], rep["trader"]
    orderflow = rep["orderflow"]
    withheld: TraderProposal | None = None
    if (gate := _direction_gate(trader, orderflow) or _conflict_gate(trader, rep)) is not None:
        # SAFETY GATE (code, not prompt): a directional proposal is only actionable when orderflow bias agrees with it and the other analysts do not contradict it
        wait.append(gate)
        withheld = trader  # type: ignore[assignment]  # audit-only copy, never actionable
        execs = tuple(e.model_copy(update={"status": "failed", "error_code": "DIRECTIONAL_GATE", "error_detail": "proposal withheld by a code-side gate (see wait_reasons): orderflow bias or other analysts do not support its direction"})
                      if e.agent == "trader" else e for e in execs)
    complete = not wait and isinstance(trader, TraderProposal)
    called = [e for e in execs if e.status != "not_run"]
    sums = lambda xs: sum(xs) if xs else None  # noqa: E731
    return AnalysisResult(
        analysis_run_id=uuid.uuid4().hex, snapshot_id=snap.snapshot_id, schema_version=snap.schema_version, decision_time=snap.decision_time,
        created_at=datetime.now(timezone.utc), status="COMPLETE" if complete else "WAIT", wait_reasons=() if complete else tuple(wait or ["no trader proposal produced"]),
        data_quality=quality, trend=rep["trend"] if isinstance(rep["trend"], TrendReport) else None,  # type: ignore[arg-type]
        structure=rep["structure"] if isinstance(rep["structure"], StructureReport) else None, orderflow=rep["orderflow"] if isinstance(rep["orderflow"], OrderflowReport) else None,
        momentum=rep["momentum"] if isinstance(rep["momentum"], MomentumReport) else None, bull=bull if isinstance(bull, Thesis) else None,  # type: ignore[arg-type]
        bear=bear if isinstance(bear, Thesis) else None, debate=synthesize_debate(bull, bear) if isinstance(bull, Thesis) and isinstance(bear, Thesis) else None,
        trader=trader if complete else None, withheld_trader_proposal_audit_only=withheld, executions=execs, model_id=next((e.model_id for e in execs if e.model_id), None), model_calls=len(called),
        total_input_tokens=sums([e.input_tokens for e in execs if e.input_tokens is not None]), total_output_tokens=sums([e.output_tokens for e in execs if e.output_tokens is not None]),
        total_latency_ms=int((time.monotonic() - t0) * 1000),
        limitations=(*quality.notes, f"{sum(r.footprint_unverified for r in quality.timeframes)} unverified and {sum(r.footprint_incomplete for r in quality.timeframes)} incomplete footprint candles "
                     "were withheld from or labelled in directional evidence", "outputs are opinions on one snapshot, not trade approvals"))
