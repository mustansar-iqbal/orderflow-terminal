"""Strategy registry: id -> class. New strategies register here and appear in the API/UI automatically."""
from __future__ import annotations

from .base import Strategy
from .classic import Custom, EmaCross, EmaRetest, RsiMeanReversion
from .ict import IctSilverBullet
from .supertrend import SupertrendReversal

REGISTRY: dict[str, type[Strategy]] = {c.id: c for c in (IctSilverBullet, EmaRetest, EmaCross, RsiMeanReversion, Custom, SupertrendReversal)}


def make(strategy_id: str, params: dict | None = None) -> Strategy:
    if strategy_id not in REGISTRY:
        raise ValueError(f"unknown strategy {strategy_id!r}")
    return REGISTRY[strategy_id](params)


def catalog() -> list[dict]:
    return [{"id": c.id, "name": c.name, "description": c.description, "schema": c.schema} for c in REGISTRY.values()]
