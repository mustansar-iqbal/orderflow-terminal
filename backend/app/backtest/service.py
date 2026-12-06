"""Orchestration: validated run spec -> data (cached/fetched) -> engine -> metrics payload. Keeps data ingestion, strategy logic and execution separate;
this module only wires them. All DB access happens on the caller's (event loop) thread; only the pure CPU engine run goes to a worker thread."""
from __future__ import annotations

import asyncio
import hashlib
import json
import re
from dataclasses import fields
from typing import Callable, Literal

from pydantic import BaseModel, Field, model_validator

from .data import Fetcher, Store
from .engine import run_backtest
from .metrics import compute, downsample
from .strategies import REGISTRY, make
from .types import TF_MS, Candle, Config

MAX_CANDLES = 1_000_000  # ~ 9y of 5m or 1.9y of 1m: refuses requests that would exhaust memory in the worker
SYMBOL_RE = re.compile(r"^[A-Z0-9]{2,20}$")
DEFAULT_META = {"BTCUSDT": {"tick_size": 0.1, "step_size": 0.001, "min_notional": 100.0}}


class StrategyRef(BaseModel):
    id: str
    params: dict = Field(default_factory=dict)


class ConfigIn(BaseModel):
    initial_capital: float = Field(1000.0, gt=0, le=1e9)
    risk_pct: float = Field(0.5, gt=0, le=10)
    commission_pct: float = Field(0.05, ge=0, le=1)
    slippage_ticks: float = Field(2.0, ge=0, le=1000)
    leverage: float = Field(10.0, ge=1, le=125)
    max_exposure_pct: float = Field(100.0, gt=0, le=100)
    max_concurrent: int = Field(1, ge=1, le=20)
    reload_capital: float = Field(0.0, ge=0, le=1e9)
    limit_penetration_ticks: float = Field(1.0, ge=0, le=100)
    allow_long: bool = True
    allow_short: bool = True
    tick_size: float | None = Field(None, gt=0)
    qty_step: float | None = Field(None, gt=0)
    min_notional: float | None = Field(None, ge=0)


class RunSpec(BaseModel):
    exchange: Literal["binance"] = "binance"
    market: Literal["usdm"] = "usdm"
    symbol: str = "BTCUSDT"
    interval: str = "5m"
    start: int
    end: int
    strategies: list[StrategyRef] = Field(min_length=1, max_length=10)
    config: ConfigIn = Field(default_factory=ConfigIn)
    magnifier: bool = False  # settle same-candle SL/TP ambiguity with 1m candles (downloaded on demand)
    refresh: bool = False

    @model_validator(mode="after")
    def _check(self) -> "RunSpec":
        if not SYMBOL_RE.match(self.symbol):
            raise ValueError("invalid symbol")
        if self.interval not in TF_MS:
            raise ValueError(f"interval must be one of {sorted(TF_MS)}")
        if self.end <= self.start:
            raise ValueError("end must be after start")
        if (self.end - self.start) // TF_MS[self.interval] > MAX_CANDLES:
            raise ValueError(f"range too large (> {MAX_CANDLES} candles)")
        if self.magnifier and (self.end - self.start) // TF_MS["1m"] > MAX_CANDLES:  # the magnifier loads 1m candles for the whole range
            raise ValueError(f"range too long for the 1m bar magnifier (> {MAX_CANDLES} 1m candles): turn the magnifier off or shorten the range")
        for s in self.strategies:
            if s.id not in REGISTRY:
                raise ValueError(f"unknown strategy {s.id!r}")
        return self


def build_config(c: ConfigIn, symbol: str, meta: dict | None) -> Config:
    m = meta or DEFAULT_META.get(symbol, {})
    d = c.model_dump()
    for ours, theirs in (("tick_size", "tick_size"), ("qty_step", "step_size"), ("min_notional", "min_notional")):
        if d[ours] is None:
            d[ours] = m.get(theirs) or getattr(Config(), ours)
    return Config(**{k: v for k, v in d.items() if k in {f.name for f in fields(Config)}})


def fingerprint(candles: list[Candle]) -> str:
    h = hashlib.sha256()
    for c in candles:
        h.update(repr(tuple(c)).encode())
    return h.hexdigest()


def run_id(spec: RunSpec, cfg: Config, data_hash: str, strat: StrategyRef) -> str:
    blob = json.dumps({"s": strat.model_dump(), "c": cfg.to_dict(), "d": data_hash, "i": spec.interval, "sym": spec.symbol, "m": spec.magnifier}, sort_keys=True, default=str)
    return hashlib.sha256(blob.encode()).hexdigest()[:16]


class Prepared:
    """Candles + funding + (optional) lower-timeframe candles, with coverage and warnings. Built once and shared by every strategy in a comparison."""

    def __init__(self, candles: list[Candle], funding: list, subs: list[Candle], sub_tf: int | None, coverage: dict, warnings: list[str], meta: dict):
        self.candles, self.funding, self.subs, self.sub_tf, self.coverage, self.warnings, self.meta = candles, funding, subs, sub_tf, coverage, warnings, meta
        self.data_hash = fingerprint(candles)


async def prepare(spec: RunSpec, store: Store, fetcher: Fetcher, progress: Callable[[str, float], None], meta: dict | None = None) -> Prepared:
    span = spec.end - spec.start

    def pager(base: float, width: float):
        return lambda cursor: progress("downloading candles", base + width * min(1.0, max(0.0, (cursor - spec.start) / span)))

    progress("checking cache", 0.0)
    cov = await fetcher.ensure(spec.symbol, spec.interval, spec.start, spec.end, spec.refresh, pager(0.0, 0.3))
    warnings: list[str] = []
    candles = store.load(spec.symbol, spec.interval, cov["start"], cov["end"])
    if not candles:
        raise ValueError("no candles available for this range")
    if cov["missing"]:
        warnings.append(f"{cov['missing']} candle(s) missing in {cov['missing_ranges_total']} range(s): the engine does not fabricate them; pending orders/strategy state reset at each hole")
    if cov["integrity_errors"]:
        warnings.append(f"OHLCV integrity errors: {cov['integrity_errors'][:3]}")
    if cov["downloaded"] == 0 and cov["missing"]:
        warnings.append("missing candles were already requested earlier (exchange has no data there); use Refresh to retry")
    progress("funding rates", 0.32)
    f = await fetcher.ensure_funding(spec.symbol, cov["start"], cov["end"])
    funding = store.load_funding(spec.symbol, cov["start"], cov["end"])
    if not f["available"]:
        warnings.append("no funding history available: funding cost = 0 (not estimated)")
    subs, sub_tf = [], None
    if spec.magnifier and TF_MS[spec.interval] > TF_MS["1m"]:
        progress("lower-timeframe candles (magnifier)", 0.35)
        sc = await fetcher.ensure(spec.symbol, "1m", cov["start"], cov["end"], False)
        subs, sub_tf = store.load(spec.symbol, "1m", cov["start"], cov["end"]), TF_MS["1m"]
        if sc["missing"]:
            warnings.append(f"magnifier: {sc['missing']} 1m candles missing; affected bars fall back to the conservative stop-first rule")
    return Prepared(candles, funding, subs, sub_tf, cov, warnings, meta or {})


def execute(prep: Prepared, spec: RunSpec, strat: StrategyRef, cancel: Callable[[], bool], progress: Callable[[str, float], None] | None = None) -> dict:
    """CPU-bound, pure (no DB, no network): safe to run in a worker thread."""
    cfg = build_config(spec.config, spec.symbol, prep.meta)
    tf = TF_MS[spec.interval]
    res = run_backtest(prep.candles, make(strat.id, strat.params), cfg, tf, funding=prep.funding, sub_candles=prep.subs or None, sub_tf_ms=prep.sub_tf,
                       progress=(lambda i, n: progress("simulating", i / max(n, 1))) if progress else None, should_cancel=cancel)
    m = compute(res.trades, res.equity, cfg, tf, prep.warnings, res.stats["topups_total"])
    if res.stats["gaps"]:
        m["warnings"] = [*m["warnings"], f"{res.stats['gaps']} data gap(s) encountered during simulation"]
    if res.stats["blowups"]:
        m["warnings"] = [*m["warnings"], f"account blown {res.stats['blowups']}x" + (f", {res.stats['topups_total']:.2f} re-deposited" if res.stats["topups_total"] else ", trading stopped")]
    return {"id": run_id(spec, cfg, prep.data_hash, strat), "strategy": strat.model_dump(), "strategy_name": REGISTRY[strat.id].name, "config": cfg.to_dict(),
            "symbol": spec.symbol, "interval": spec.interval, "start": prep.coverage["start"], "end": prep.coverage["end"], "market": spec.market, "exchange": spec.exchange,
            "data": {"hash": prep.data_hash, "candles": len(prep.candles), "coverage": prep.coverage, "funding_events": len(prep.funding), "magnifier": bool(prep.subs)},
            "metrics": m, "trades": res.trades, "curve": downsample(res.equity), "engine": res.stats, "logs": res.logs}


async def run_all(spec: RunSpec, store: Store, fetcher: Fetcher, progress: Callable[[str, float], None], cancel: Callable[[], bool], meta: dict | None = None) -> dict:
    """One or many strategies on IDENTICAL candles, funding and execution assumptions (the comparison guarantee)."""
    prep = await prepare(spec, store, fetcher, progress, meta)
    out = []
    for k, s in enumerate(spec.strategies):
        base = 0.4 + 0.6 * k / len(spec.strategies)
        step = lambda stage, f, base=base: progress(f"{REGISTRY[s.id].name}: {stage}", base + 0.6 / len(spec.strategies) * f)  # noqa: E731
        out.append(await asyncio.to_thread(execute, prep, spec, s, cancel, step))
    return {"results": out, "data_hash": prep.data_hash}
