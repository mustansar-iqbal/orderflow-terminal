"""CLI.  python -m app.history.cli ingest|validate|report|batch|catalog-db --symbol BTCUSDT --start 2026-10-01 --end 2026-10-31"""
from __future__ import annotations

import argparse
import json
import sys
from datetime import date, datetime, timedelta, timezone

import httpx

from .catalog import CATALOG, DATASET_NAMES, apply_validation, coverage, days, disk_usage, export_duckdb, key, load, now, save
from .ingest import DATASETS, ROOT, ingest_day, parquet_path, restore_raw
from .validate import validate_chain, validate_day

# Expectation from HEAD-sampled archive sizes over 12 days of the target year (BTC 17 MB, ETH 18 MB zip/day) + Parquet at ~0.65x + klines = ~30 MB/day/symbol.
# A batch above 2x this is "materially exceeding" and halts the run.
EXPECTED_MB_PER_DAY = 30.0
STOP_FACTOR, MIN_FREE_GB, MAX_BAD_DAY_FRACTION, MAX_CONSECUTIVE_ERRORS = 2.0, 20.0, 0.10, 3


def batch_stop_reason(batch_days: int, bad_days: int, bytes_added: int, free_bytes: int, consecutive_errors: int) -> str | None:
    """Pure decision: should the batch driver halt and ask a human?"""
    if consecutive_errors >= MAX_CONSECUTIVE_ERRORS: return f"{consecutive_errors} consecutive ingest errors"
    if free_bytes < MIN_FREE_GB * 1e9: return f"free disk {free_bytes / 1e9:.1f} GB < {MIN_FREE_GB} GB"
    if batch_days and bytes_added / batch_days / 1e6 > STOP_FACTOR * EXPECTED_MB_PER_DAY:
        return f"storage {bytes_added / batch_days / 1e6:.1f} MB/day > {STOP_FACTOR}x expected {EXPECTED_MB_PER_DAY} MB/day"
    if batch_days >= 10 and bad_days / batch_days > MAX_BAD_DAY_FRACTION: return f"{bad_days}/{batch_days} days failed validation (> {MAX_BAD_DAY_FRACTION:.0%}) — widespread, not isolated"
    return None


def ingest_range(symbol: str, start: date, end: date, datasets, cat: dict) -> tuple[int, int]:
    """Resumable: converted days are skipped (raw zip restored+verified if missing); nothing already converted is ever rewritten. Returns (errors, consecutive_errors)."""
    errors = consecutive = 0
    with httpx.Client(timeout=httpx.Timeout(60, connect=15), follow_redirects=True) as c:
        for d in days(start, end):
            for ds in datasets:
                k, e = key(ds, symbol, d), cat["days"].get(key(ds, symbol, d))
                try:
                    if e and e.get("status") == "converted" and parquet_path(ds, symbol, d).exists():
                        if not e.get("raw_verified"):
                            e["raw_verified"] = restore_raw(c, ds, symbol, d, e["zip_sha256"]); e["raw_verified_at"] = now()
                            print(f"{k}: raw source {e['raw_verified']}", flush=True)
                            if e["raw_verified"] != "ok": errors += 1
                            save(cat)
                        continue
                    if e and e.get("status") == "missing_upstream":
                        continue
                    new = ingest_day(c, ds, symbol, d)
                    if new["status"] == "converted": new["raw_verified"], new["raw_verified_at"] = "ok", now()
                    cat["days"][k] = new; consecutive = 0
                except Exception as ex:  # noqa: BLE001 — recorded in the catalog and reported; never silently skipped
                    cat["days"][k] = {"dataset": ds, "symbol": symbol, "date": d.isoformat(), "status": "error", "error": f"{type(ex).__name__}: {ex}"}
                    errors += 1; consecutive += 1
                e = cat["days"][k]
                print(f"{k}: {e['status']}" + (f" {e['rows']:,} rows {e['parquet_bytes'] / 1e6:.2f} MB" if e["status"] == "converted" else f" {e.get('error', '')}"), flush=True)
                save(cat)
                if consecutive >= MAX_CONSECUTIVE_ERRORS: break
            if consecutive >= MAX_CONSECUTIVE_ERRORS: break  # `return` inside `with` is merged into the final return by CPython 3.13, so it can't be measured as its own arc
    return errors, consecutive


def validate_range(symbol: str, start: date, end: date, cat: dict, quiet: bool = False) -> int:
    chain_in, bad = [], 0
    for d in days(start, end):
        if key("aggTrades", symbol, d) not in cat["days"] or cat["days"][key("aggTrades", symbol, d)]["status"] != "converted":
            if not quiet: print(f"{d}: not ingested / unavailable")
            bad += 1; continue
        r = validate_day(symbol, d)
        apply_validation(cat, symbol, d, r)
        if "first_id" in r["aggTrades"]: chain_in.append((d, r["aggTrades"]))
        if not quiet or not r["ok"]:
            print(f"{d}: {'OK' if r['ok'] else 'QUARANTINED'}" + "".join(f"\n   {s}: {m}" for s, v in r.items() if isinstance(v, dict) for m in v["errors"]), flush=True)
        bad += not r["ok"]
    cat.setdefault("chain_errors", {})[symbol] = validate_chain(chain_in)
    for m in cat["chain_errors"][symbol]: print("CHAIN:", m)
    save(cat)
    return bad


def month_chunks(start: date, end: date):
    d = start
    while d <= end:
        nxt = (d.replace(day=1) + timedelta(days=32)).replace(day=1)
        yield d, min(end, nxt - timedelta(days=1)); d = nxt


def cmd_ingest(a) -> int:
    cat = load(); err, _ = ingest_range(a.symbol, a.start, a.end, a.datasets, cat); return 1 if err else 0


def cmd_validate(a) -> int:
    cat = load(); bad = validate_range(a.symbol, a.start, a.end, cat); return 1 if bad or cat["chain_errors"][a.symbol] else 0


def cmd_batch(a) -> int:
    """For each symbol (independently) and calendar month: ingest -> validate -> measure disk -> evaluate stop conditions. Resumable at any point."""
    cat = load()
    for symbol in a.symbols:
        for s, e in month_chunks(a.start, a.end):
            before = disk_usage(); n = (e - s).days + 1
            print(f"=== {symbol} {s}..{e}", flush=True)
            _, consec = ingest_range(symbol, s, e, DATASET_NAMES, cat)
            bad = validate_range(symbol, s, e, cat, quiet=True)
            after = disk_usage(); added = (after["raw_bytes"] + after["parquet_bytes"]) - (before["raw_bytes"] + before["parquet_bytes"])
            fresh = sum(1 for d in days(s, e) if cat["days"].get(key("aggTrades", symbol, d), {}).get("ingested_at", "") >= a.started)
            rec = {"symbol": symbol, "start": s.isoformat(), "end": e.isoformat(), "days": n, "newly_ingested_days": fresh, "bad_days": bad, "bytes_added": added,
                   "raw_bytes_total": after["raw_bytes"], "parquet_bytes_total": after["parquet_bytes"], "free_bytes": after["free_bytes"], "at": now()}
            cat.setdefault("batches", []).append(rec); save(cat)
            print(f"batch done: {json.dumps(rec)}", flush=True)
            why = batch_stop_reason(fresh or n, bad, added, after["free_bytes"], consec)
            if why: print(f"STOP: {why}", flush=True); return 3
    for symbol in a.symbols:  # final full-range pass so cross-month id continuity is checked too
        validate_range(symbol, a.start, a.end, cat, quiet=True)
    return 0


def cmd_report(a) -> int:
    cat = load(); out: dict = {}
    for ds in a.datasets:
        es = [cat["days"][k] for d in days(a.start, a.end) if (k := key(ds, a.symbol, d)) in cat["days"] and cat["days"][k]["status"] == "converted"]
        if not es: continue
        b, z, n = sum(e["parquet_bytes"] for e in es), sum(e["zip_bytes"] for e in es), sum(e["rows"] for e in es)
        out[ds] = {"days": len(es), "rows": n, "parquet_MB": round(b / 1e6, 1), "zip_MB": round(z / 1e6, 1), "parquet_vs_zip": round(b / z, 3),
                   "avg_parquet_MB_per_day": round(b / len(es) / 1e6, 2), "extrapolated_GB_per_year": round(b / len(es) * 365 / 1e9, 2),
                   "bytes_per_row": round(b / n, 2), "validated_ok_days": sum(1 for e in es if e.get("validated_ok"))}
    out["coverage"] = coverage(cat, a.symbol, a.start, a.end, a.datasets)
    print(json.dumps(out, indent=1)); return 0


def cmd_catalog_db(a) -> int:
    export_duckdb(load(), ROOT / "catalog.duckdb"); print(f"wrote {ROOT / 'catalog.duckdb'}"); return 0


def main() -> int:
    p = argparse.ArgumentParser(prog="history")
    p.add_argument("cmd", choices=["ingest", "validate", "report", "batch", "catalog-db"])
    p.add_argument("--symbol", default="BTCUSDT"); p.add_argument("--symbols", nargs="+", default=["BTCUSDT", "ETHUSDT"])
    p.add_argument("--start", type=date.fromisoformat); p.add_argument("--end", type=date.fromisoformat)
    p.add_argument("--datasets", nargs="+", default=list(DATASETS), choices=list(DATASETS))
    a = p.parse_args(); a.started = now()
    if a.cmd != "catalog-db":
        if not (a.start and a.end): sys.exit("--start and --end are required")
        if a.end >= datetime.now(timezone.utc).date(): sys.exit("end date must be a complete past UTC day (the archive publishes the previous day)")
    return {"ingest": cmd_ingest, "validate": cmd_validate, "report": cmd_report, "batch": cmd_batch, "catalog-db": cmd_catalog_db}[a.cmd](a)


if __name__ == "__main__":
    raise SystemExit(main())
