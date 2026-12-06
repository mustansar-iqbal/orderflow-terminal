"""AI service entry point: GET /health plus the manual snapshot and analysis endpoints. No providers are imported at module level, so importing this module never loads an AWS SDK.
Run (loopback only; there is no authentication): .venv/bin/uvicorn orderflow_ai.main:app --host 127.0.0.1 --port 8100"""
from __future__ import annotations

import threading
import time
from collections import OrderedDict

from fastapi import FastAPI, HTTPException

from orderflow_ai.analysis import run_analysis
from orderflow_ai.analysis_schemas import AnalysisResult
from orderflow_ai.collector import collect_snapshot
from orderflow_ai.config import Settings, settings
from orderflow_ai.providers.base import LLMProvider
from orderflow_ai.schemas import Health, ProviderStatus
from orderflow_ai.snapshot import MarketSnapshot
from orderflow_ai.terminal_client import TerminalClient


def provider_status(s: Settings) -> ProviderStatus:
    """Static status from settings only: no AWS call, no credential read, no provider import. Never reveals profile/region/model."""
    if not s.bedrock_enabled:
        return ProviderStatus(provider="bedrock", state="disabled", detail="Bedrock is disabled (default). No model calls are made.")
    if not (s.aws_profile and s.aws_region and s.bedrock_model_id):
        return ProviderStatus(provider="bedrock", state="not_configured", detail="Bedrock is enabled but its configuration is incomplete. No fallback provider is used.")
    return ProviderStatus(provider="bedrock", state="configured",
                          detail="Bedrock settings are present. AWS access is not verified by this endpoint. No fallback provider is used.")


app = FastAPI(title="Orderflow Terminal AI (paper only)")


@app.get("/health", response_model=Health)
def health() -> Health:
    return Health(status="ok", service="orderflow-ai", execution_mode=settings.execution_mode, symbol=settings.symbol,
                  provider=provider_status(settings), server_ms=int(time.time() * 1000))


# ---------- manual snapshots (explicit trigger only: no scheduler, no polling, no model call) ----------
_snapshots: OrderedDict[str, MarketSnapshot] = OrderedDict()  # bounded, in-memory; every agent of one run reads the same stored object
_collect_lock = threading.Lock()
_last_collect_monotonic = 0.0


def _new_client() -> TerminalClient:
    return TerminalClient(settings)


def _collect_one() -> MarketSnapshot:
    """Collect ONE snapshot now (read-only GETs against the terminal). Rate-limited; only one collection at a time; stores it (bounded)."""
    global _last_collect_monotonic
    if not _collect_lock.acquire(blocking=False):
        raise HTTPException(409, "a snapshot collection is already running")
    try:
        wait = settings.snapshot_min_interval_seconds - (time.monotonic() - _last_collect_monotonic)
        if _last_collect_monotonic and wait > 0:
            raise HTTPException(429, "snapshot rate limit: retry later", headers={"Retry-After": str(int(wait) + 1)})
        client = _new_client()
        try:
            snap = collect_snapshot(client, settings)
        finally:
            client.close()
            _last_collect_monotonic = time.monotonic()
        _snapshots[snap.snapshot_id] = snap
        while len(_snapshots) > settings.snapshot_store_size:
            _snapshots.popitem(last=False)
        return snap
    finally:
        _collect_lock.release()


@app.post("/snapshots", response_model=MarketSnapshot, status_code=201)
def create_snapshot() -> MarketSnapshot:
    return _collect_one()


@app.get("/snapshots/{snapshot_id}", response_model=MarketSnapshot)
def get_snapshot(snapshot_id: str) -> MarketSnapshot:
    snap = _snapshots.get(snapshot_id)
    if snap is None:
        raise HTTPException(404, "snapshot not found")
    return snap


# ---------- manual analysis (explicit trigger only: no scheduler, no loop; exactly one snapshot and at most 7 model calls per request) ----------
_analyses: OrderedDict[str, AnalysisResult] = OrderedDict()  # bounded, in-memory
_analysis_lock = threading.Lock()
_last_analysis_monotonic = 0.0


def _new_provider() -> LLMProvider:
    """Fresh Bedrock provider per agent (no shared boto3 session across threads). Imported lazily so /health and import never load the AWS SDK."""
    from orderflow_ai.providers.bedrock import BedrockProvider
    return BedrockProvider(settings)


@app.post("/analysis", response_model=AnalysisResult, status_code=201)
def create_analysis() -> AnalysisResult:
    """Collect one snapshot, run the multi-agent analysis on it, store the result. Opinion only: never an approval, never an order."""
    global _last_analysis_monotonic
    if not settings.bedrock_enabled:  # checked first: no snapshot collection and no provider construction while disabled
        raise HTTPException(503, "analysis requires Bedrock: set AI_BEDROCK_ENABLED=true (disabled by default). No model call was made.")
    if not _analysis_lock.acquire(blocking=False):
        raise HTTPException(409, "an analysis is already running")
    try:
        wait = settings.analysis_min_interval_seconds - (time.monotonic() - _last_analysis_monotonic)
        if _last_analysis_monotonic and wait > 0:
            raise HTTPException(429, "analysis rate limit: retry later", headers={"Retry-After": str(int(wait) + 1)})
        _last_analysis_monotonic = time.monotonic()  # counted even if the run fails: failed runs cost money too
        result = run_analysis(_collect_one(), _new_provider, settings)
        _analyses[result.analysis_run_id] = result
        while len(_analyses) > settings.analysis_store_size:
            _analyses.popitem(last=False)
        return result
    finally:
        _analysis_lock.release()


@app.get("/analysis/{analysis_run_id}", response_model=AnalysisResult)
def get_analysis(analysis_run_id: str) -> AnalysisResult:
    result = _analyses.get(analysis_run_id)
    if result is None:
        raise HTTPException(404, "analysis not found")
    return result
