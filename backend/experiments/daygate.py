"""Daily volume-deficit gate (PROPOSAL, not wired into validate.py).

Why: the per-minute cross-check absorbs omissions spread thinly over many minutes, and the raw-id-hole / silence checks cannot see them
(omitted aggregates are <=~300 ids and trading continues around them). Summed over a day the deficit is unmistakable.
Both sides of the comparison are exchange-published and independent: klines (trade-engine OHLCV) vs aggTrades (separate archive file).
"""
from __future__ import annotations

from datetime import date
from pathlib import Path

import duckdb

from app.history.validate import _day_bounds

EDGE_MS = 2_000  # aggregates this close to the UTC-day edge may legitimately sit in the neighbouring day's file (same logic as the minute cross-check)


def day_deficit(agg: Path, klines: Path, day: date, edge_ms: int = EDGE_MS) -> dict:
    """Signed deficit = kline - aggTrades (positive = executions missing from aggTrades), total and taker-buy, plus the day-edge allowance."""
    t0, t1 = _day_bounds(day)
    con = duckdb.connect()
    a = con.execute(f"""SELECT coalesce(sum(quantity),0), coalesce(sum(quantity) FILTER (WHERE NOT is_buyer_maker),0),
        coalesce(sum(quantity) FILTER (WHERE transact_time < {t0 + edge_ms} OR transact_time >= {t1 - edge_ms}),0),
        coalesce(sum(quantity) FILTER (WHERE NOT is_buyer_maker AND (transact_time < {t0 + edge_ms} OR transact_time >= {t1 - edge_ms})),0)
        FROM read_parquet('{agg}')""").fetchone()
    k = con.execute(f"SELECT coalesce(sum(volume),0), coalesce(sum(taker_buy_volume),0) FROM read_parquet('{klines}')").fetchone()
    return {"kline_vol": k[0], "kline_tb": k[1], "agg_vol": a[0], "agg_tb": a[1], "edge_vol": a[2], "edge_tb": a[3],
            "deficit_vol": k[0] - a[0], "deficit_tb": k[1] - a[1]}


def day_gate(d: dict, rel_tol: float) -> list[str]:
    """Errors for one day. |deficit| beyond `rel_tol` of the kline total (plus the day-edge allowance) fails; taker-buy is checked separately because
    the observed omissions are ~90% taker-buy sweeps and are therefore 2x more visible there."""
    e = []
    for name, deficit, total, edge in (("volume", d["deficit_vol"], d["kline_vol"], d["edge_vol"]), ("taker-buy volume", d["deficit_tb"], d["kline_tb"], d["edge_tb"])):
        if abs(deficit) > rel_tol * max(total, 1) + edge:
            e.append(f"daily {name} deficit {deficit:+.3f} ({100 * deficit / max(total, 1):+.4f}% of exchange kline total) exceeds {100 * rel_tol:.4f}% + day-edge allowance {edge:.3f}")
    return e
