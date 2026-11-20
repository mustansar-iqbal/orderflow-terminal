"""Coverage / quarantine catalog. `catalog.json` is the source of truth (atomic writes); `catalog.duckdb` is a queryable export rebuilt from it.
A day is USABLE only if every dataset converted, validated OK and is not QUARANTINED. Quarantine is sticky: re-validating a quarantined day never
releases it — only an explicit, human-approved release does (not implemented on purpose)."""
from __future__ import annotations

import json
import os
import shutil
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import duckdb

from .ingest import ROOT

CATALOG = ROOT / "catalog.json"
REPORTS = ROOT / "reports"
DATASET_NAMES = ("aggTrades", "klines_1m")


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def load(path: Path = CATALOG) -> dict:
    return json.loads(path.read_text()) if path.exists() else {"schema": 2, "days": {}, "batches": []}


def save(cat: dict, path: Path = CATALOG) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(cat, indent=1, sort_keys=True))
    os.replace(tmp, path)


def days(start: date, end: date):
    d = start
    while d <= end:
        yield d
        d += timedelta(days=1)


def key(dataset: str, symbol: str, d: date) -> str:
    return f"{dataset}/{symbol}/{d.isoformat()}"


def apply_validation(cat: dict, symbol: str, day: date, result: dict, reports: Path = REPORTS) -> None:
    """Store a validation result on both datasets' entries, persist the full report, and quarantine on failure (sticky)."""
    t = now()
    reasons = [f"{ds}: {m}" for ds in DATASET_NAMES for m in result.get(ds, {}).get("errors", [])]
    reasons += [f"cross_check: {m}" for m in result.get("cross_check", {}).get("errors", [])]
    for ds in DATASET_NAMES:
        e = cat["days"].get(key(ds, symbol, day))
        if not e:
            continue
        e.update(validation=result[ds], cross_check=result.get("cross_check"), validated_ok=result["ok"], validated_at=t)
        q = e.get("quarantine")
        if not result["ok"]:
            e["quarantine"] = {"state": "QUARANTINED", "reasons": reasons, "since": q["since"] if q else t, "reviewed": q["reviewed"] if q else False}
        elif q:
            q["note"] = "validation now passes, but release requires explicit approval"
    path = reports / "validation" / symbol / f"{day.isoformat()}.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"symbol": symbol, "date": day.isoformat(), "validated_at": t, "ok": result["ok"], "result": result}, indent=1, sort_keys=True, default=str))


def day_state(cat: dict, symbol: str, d: date, datasets=DATASET_NAMES) -> tuple[str, list[str]]:
    """-> ('USABLE'|'QUARANTINED'|'FAILED_UNQUARANTINED'|'NOT_INGESTED'|'MISSING_UPSTREAM', reasons)"""
    es = [cat["days"].get(key(ds, symbol, d)) for ds in datasets]
    if any(e is None for e in es):
        return "NOT_INGESTED", []
    if any(e["status"] == "missing_upstream" for e in es):
        return "MISSING_UPSTREAM", ["archive has no file for this day"]
    if any(e["status"] != "converted" for e in es):
        return "NOT_INGESTED", [e.get("error", "") for e in es if e["status"] != "converted"]
    qs = [e["quarantine"] for e in es if e.get("quarantine")]
    if qs:
        return "QUARANTINED", list(dict.fromkeys(r for q in qs for r in q["reasons"]))
    if not all(e.get("validated_ok") for e in es):
        return "NOT_INGESTED", ["not validated yet"]
    return "USABLE", []


def coverage(cat: dict, symbol: str, start: date, end: date, datasets=DATASET_NAMES) -> dict:
    counts: dict[str, int] = {}
    usable, bad = [], {}
    for d in days(start, end):
        s, why = day_state(cat, symbol, d, datasets)
        counts[s] = counts.get(s, 0) + 1
        if s == "USABLE":
            usable.append(d)
        elif s != "NOT_INGESTED" or why:
            bad[d.isoformat()] = {"state": s, "reasons": why}
    ranges: list[list[str]] = []
    for d in usable:
        if ranges and date.fromisoformat(ranges[-1][1]) == d - timedelta(days=1):
            ranges[-1][1] = d.isoformat()
        else:
            ranges.append([d.isoformat(), d.isoformat()])
    return {"symbol": symbol, "range": [start.isoformat(), end.isoformat()], "requested_days": (end - start).days + 1, "states": counts,
            "usable_ranges": ranges, "not_usable": bad, "id_chain_errors": cat.get("chain_errors", {}).get(symbol, "not validated")}


def disk_usage(root: Path = ROOT) -> dict:
    def size(p: Path) -> int:
        return sum(f.stat().st_size for f in p.rglob("*") if f.is_file()) if p.exists() else 0
    return {"raw_bytes": size(root / "raw"), "parquet_bytes": size(root / "parquet"), "reports_bytes": size(root / "reports"), "free_bytes": shutil.disk_usage(root if root.exists() else root.parent).free}


def export_duckdb(cat: dict, path: Path) -> None:
    """Rebuild a queryable DuckDB catalog (tables `days`, view `coverage_islands`) from catalog.json."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.unlink(missing_ok=True)
    con = duckdb.connect(str(path))
    con.execute("""CREATE TABLE days (dataset VARCHAR, symbol VARCHAR, day DATE, status VARCHAR, state VARCHAR, rows BIGINT, zip_bytes BIGINT, parquet_bytes BIGINT,
        zip_sha256 VARCHAR, parquet_sha256 VARCHAR, checksum_verified BOOLEAN, validated_ok BOOLEAN, validated_at VARCHAR, ingested_at VARCHAR,
        quarantine_reasons VARCHAR, max_raw_id_gap BIGINT, raw_ids_missing_pct DOUBLE, max_silence_s DOUBLE, day_volume_diff DOUBLE, trade_count_diff BIGINT)""")
    for k, e in cat["days"].items():
        d = date.fromisoformat(e["date"]); s, why = day_state(cat, e["symbol"], d)
        v, x = e.get("validation") or {}, e.get("cross_check") or {}
        con.execute("INSERT INTO days VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", [
            e["dataset"], e["symbol"], d, e["status"], s, e.get("rows"), e.get("zip_bytes"), e.get("parquet_bytes"), e.get("zip_sha256"), e.get("parquet_sha256"),
            e.get("checksum_verified"), e.get("validated_ok"), e.get("validated_at"), e.get("ingested_at"), "; ".join(why) or None,
            v.get("max_raw_id_gap"), v.get("raw_ids_missing_pct"), (v["max_gap_ms"] / 1000 if "max_gap_ms" in v else None), x.get("day_volume_diff"), x.get("trade_count_diff")])
    con.execute("""CREATE VIEW coverage_islands AS
        WITH u AS (SELECT symbol, day, day - CAST(row_number() OVER (PARTITION BY symbol ORDER BY day) AS INTEGER) AS grp FROM days WHERE dataset='aggTrades' AND state='USABLE')
        SELECT symbol, min(day) AS first_day, max(day) AS last_day, count(*) AS days FROM u GROUP BY symbol, grp ORDER BY symbol, first_day""")
    con.close()
