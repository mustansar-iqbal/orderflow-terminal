"""Integrity validation of ingested Parquet days (DuckDB). Pure functions returning plain dicts: `errors` fail the day, `warnings` are reported."""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import duckdb

from .ingest import ROOT, parquet_path

MIN_MS = 60_000


def _row(con: duckdb.DuckDBPyConnection, q: str) -> dict:
    cur = con.execute(q)
    return dict(zip([d[0] for d in cur.description], cur.fetchone()))


def _day_bounds(day: date) -> tuple[int, int]:
    t0 = int(datetime(day.year, day.month, day.day, tzinfo=timezone.utc).timestamp() * 1000)
    return t0, t0 + 86_400_000


# Thresholds are PARAMETERS, calibrated on 31 days of real BTCUSDT archive data (see data/history/catalog.json):
# normal raw-trade-id gaps are 1-8 ids (0.2-0.8% of ids), normal max silence between aggregates is a few seconds; the one damaged day had a 38,458-id / 1,639 s hole.
MAX_RAW_ID_GAP = 1_000        # ids; a single larger hole in raw trade ids = missing trades
MAX_SILENCE_S = 120           # seconds without any BTCUSDT aggregate = missing data (override per symbol for illiquid pairs)
EDGE_WINDOW_MS = 2_000        # aggregates within this window of a minute boundary may legitimately be bucketed into the neighbouring minute


def validate_agg_trades(path: Path, day: date, max_raw_id_gap: int = MAX_RAW_ID_GAP, max_silence_s: int = MAX_SILENCE_S) -> dict:
    t0, t1 = _day_bounds(day)
    con = duckdb.connect()
    q = f"""
    WITH t AS (SELECT *, lag(agg_trade_id) OVER w AS pid, lag(last_trade_id) OVER w AS plast, lag(transact_time) OVER w AS pts
               FROM read_parquet('{path}') WINDOW w AS (ORDER BY agg_trade_id))
    SELECT count(*) AS rows, min(agg_trade_id) AS first_id, max(agg_trade_id) AS last_id, count(DISTINCT agg_trade_id) AS distinct_ids,
      count(*) FILTER (WHERE pid IS NOT NULL AND agg_trade_id - pid <> 1) AS id_breaks,
      coalesce(sum(agg_trade_id - pid - 1) FILTER (WHERE pid IS NOT NULL AND agg_trade_id - pid > 1), 0) AS missing_ids,
      coalesce(max(first_trade_id - plast - 1) FILTER (WHERE plast IS NOT NULL), 0) AS max_raw_id_gap,
      coalesce(sum(first_trade_id - plast - 1) FILTER (WHERE plast IS NOT NULL AND first_trade_id > plast + 1), 0) AS raw_ids_missing,
      count(*) FILTER (WHERE plast IS NOT NULL AND first_trade_id < plast + 1) AS raw_id_overlaps,
      count(*) FILTER (WHERE last_trade_id < first_trade_id) AS bad_trade_range,
      count(*) FILTER (WHERE pts IS NOT NULL AND transact_time < pts) AS time_regressions,
      count(*) FILTER (WHERE transact_time < {t0} OR transact_time >= {t1}) AS out_of_day,
      min(transact_time) AS first_ts, max(transact_time) AS last_ts,
      coalesce(max(transact_time - pts) FILTER (WHERE pts IS NOT NULL), 0) AS max_gap_ms,
      count(*) FILTER (WHERE price IS NULL OR quantity IS NULL OR price <= 0 OR quantity <= 0) AS bad_values,
      coalesce(sum(last_trade_id - first_trade_id + 1), 0) AS raw_trades,
      coalesce(sum(quantity), 0) AS total_qty
    FROM t"""
    r = _row(con, q)
    e: list[str] = []
    if r["rows"] == 0: e.append("empty file")
    if r["distinct_ids"] != r["rows"]: e.append(f"{r['rows'] - r['distinct_ids']} duplicate agg_trade_id")
    if r["id_breaks"]: e.append(f"{r['id_breaks']} agg_trade_id breaks ({r['missing_ids']} ids missing)")
    if r["max_raw_id_gap"] > max_raw_id_gap: e.append(f"raw trade-id hole of {r['max_raw_id_gap']} ids (limit {max_raw_id_gap}) — missing trades even though agg_trade_id is contiguous")
    if r["raw_id_overlaps"]: e.append(f"{r['raw_id_overlaps']} aggregates overlap the previous aggregate's raw trade ids")
    if r["max_gap_ms"] > max_silence_s * 1000: e.append(f"{r['max_gap_ms'] / 1000:.0f}s without any trade (limit {max_silence_s}s)")
    if r["bad_trade_range"]: e.append(f"{r['bad_trade_range']} rows with last_trade_id < first_trade_id")
    if r["time_regressions"]: e.append(f"{r['time_regressions']} timestamp regressions (non-monotonic)")
    if r["out_of_day"]: e.append(f"{r['out_of_day']} trades outside the UTC day")
    if r["bad_values"]: e.append(f"{r['bad_values']} null/non-positive price or quantity")
    r["raw_ids_missing_pct"] = round(100 * r["raw_ids_missing"] / max(1, r["raw_trades"] + r["raw_ids_missing"]), 4)
    return {**r, "errors": e, "warnings": []}


def validate_klines(path: Path, day: date) -> dict:
    t0, t1 = _day_bounds(day)
    con = duckdb.connect()
    q = f"""
    WITH k AS (SELECT *, lag(open_time) OVER (ORDER BY open_time) AS pt FROM read_parquet('{path}'))
    SELECT count(*) AS rows, count(DISTINCT open_time) AS distinct_t, min(open_time) AS first_ts, max(open_time) AS last_ts,
      count(*) FILTER (WHERE pt IS NOT NULL AND open_time - pt <> {MIN_MS}) AS step_breaks,
      count(*) FILTER (WHERE open_time < {t0} OR open_time >= {t1}) AS out_of_day,
      count(*) FILTER (WHERE close_time <> open_time + {MIN_MS - 1}) AS bad_close_time,
      count(*) FILTER (WHERE high < greatest(open, close, low) OR low > least(open, close, high) OR low <= 0) AS ohlc_bad,
      count(*) FILTER (WHERE volume < 0 OR taker_buy_volume < 0 OR taker_buy_volume > volume * (1 + 1e-9)) AS volume_bad
    FROM k"""
    r = _row(con, q)
    e: list[str] = []
    if r["rows"] != 1440: e.append(f"{r['rows']} rows, expected 1440 for a full UTC day")
    if r["distinct_t"] != r["rows"]: e.append("duplicate open_time")
    if r["step_breaks"]: e.append(f"{r['step_breaks']} gaps/irregular steps between candles")
    if r["out_of_day"]: e.append(f"{r['out_of_day']} candles outside the UTC day")
    if r["bad_close_time"]: e.append(f"{r['bad_close_time']} candles with close_time != open_time+59999")
    if r["ohlc_bad"]: e.append(f"{r['ohlc_bad']} inconsistent OHLC candles")
    if r["volume_bad"]: e.append(f"{r['volume_bad']} candles with invalid volume / taker-buy volume")
    return {**r, "errors": e, "warnings": []}


def cross_check(agg: Path, klines: Path, rel_tol: float = 1e-6, edge_ms: int = EDGE_WINDOW_MS) -> dict:
    """Independent-source check: per-minute sums of aggTrades must reproduce the exchange-published 1m klines (volume, taker-buy volume).
    An aggregate (up to ~100 ms of trades) is bucketed by ONE timestamp, so volume near a minute boundary can legitimately sit in the neighbouring minute
    (including across midnight, i.e. the previous/next day's file): a minute may differ by at most the aggregate volume within `edge_ms` of its two boundaries.
    Trade COUNT is informational only: klines.count and sum(last-first+1) differ by ~0.03% on healthy days (cause unverified)."""
    con = duckdb.connect()
    q = f"""
    WITH a AS (SELECT transact_time // {MIN_MS} * {MIN_MS} AS m, sum(quantity) AS vol, sum(quantity) FILTER (WHERE NOT is_buyer_maker) AS tb,
                 sum(last_trade_id - first_trade_id + 1) AS n FROM read_parquet('{agg}') GROUP BY 1),
    e AS (SELECT (transact_time + {edge_ms}) // {MIN_MS} * {MIN_MS} AS b, sum(quantity) AS ev, sum(quantity) FILTER (WHERE NOT is_buyer_maker) AS etb
            FROM read_parquet('{agg}') WHERE (transact_time + {edge_ms}) % {MIN_MS} < {2 * edge_ms} GROUP BY 1)
    SELECT count(*) AS minutes_compared,
      count(*) FILTER (WHERE abs(coalesce(a.vol,0) - k.volume) > {rel_tol} * greatest(k.volume, 1) + coalesce(e1.ev,0) + coalesce(e2.ev,0)) AS volume_mismatch,
      count(*) FILTER (WHERE abs(coalesce(a.tb,0) - k.taker_buy_volume) > {rel_tol} * greatest(k.taker_buy_volume, 1) + coalesce(e1.etb,0) + coalesce(e2.etb,0)) AS taker_buy_mismatch,
      coalesce(sum(abs(coalesce(a.vol,0) - k.volume)), 0) AS sum_abs_volume_diff,
      coalesce(sum(coalesce(a.vol,0)) - sum(k.volume), 0) AS day_volume_diff,
      coalesce(sum(a.n) - sum(k."count"), 0) AS trade_count_diff, coalesce(sum(k."count"), 0) AS klines_trade_count
    FROM read_parquet('{klines}') k LEFT JOIN a ON a.m = k.open_time LEFT JOIN e e1 ON e1.b = k.open_time LEFT JOIN e e2 ON e2.b = k.open_time + {MIN_MS}"""
    r = _row(con, q)
    e = [f"{r[k]} minutes: {k}" for k in ("volume_mismatch", "taker_buy_mismatch") if r[k]]
    return {**r, "errors": e, "warnings": []}


def validate_chain(days: list[tuple[date, dict]]) -> list[str]:
    """Cross-day continuity of aggTrade ids: day N+1 must start exactly one id after day N ended."""
    out, days = [], sorted(days, key=lambda x: x[0])
    for (d0, a), (d1, b) in zip(days, days[1:]):
        if (d1 - d0) != timedelta(days=1):
            out.append(f"{d0}->{d1}: missing day(s) between"); continue
        if b["first_id"] != a["last_id"] + 1:
            out.append(f"{d0}->{d1}: id jump {a['last_id']} -> {b['first_id']} ({b['first_id'] - a['last_id'] - 1} ids missing)")
    return out


def validate_day(symbol: str, day: date, root: Path = ROOT) -> dict:
    agg, kl = parquet_path("aggTrades", symbol, day, root), parquet_path("klines_1m", symbol, day, root)
    res: dict = {"aggTrades": validate_agg_trades(agg, day) if agg.exists() else {"errors": ["missing parquet"], "warnings": []},
                 "klines_1m": validate_klines(kl, day) if kl.exists() else {"errors": ["missing parquet"], "warnings": []}}
    if agg.exists() and kl.exists():
        res["cross_check"] = cross_check(agg, kl)
    res["ok"] = all(not v["errors"] for v in res.values() if isinstance(v, dict))
    return res
