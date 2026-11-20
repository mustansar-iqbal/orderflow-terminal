"""Dataset coverage catalog (JSON, atomic writes) + CLI.   python -m app.history.cli ingest|validate|report --symbol BTCUSDT --start 2026-10-01 --end 2026-10-31"""
from __future__ import annotations

import argparse
import json
import os
import sys
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import httpx

from .ingest import DATASETS, ROOT, ingest_day, parquet_path
from .validate import validate_chain, validate_day

CATALOG = ROOT / "catalog.json"


def load(path: Path = CATALOG) -> dict:
    return json.loads(path.read_text()) if path.exists() else {"schema": 1, "days": {}}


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


def cmd_ingest(a: argparse.Namespace) -> int:
    cat, bad = load(), 0
    with httpx.Client(timeout=httpx.Timeout(60, connect=15), follow_redirects=True) as c:
        for d in days(a.start, a.end):
            for ds in a.datasets:
                k = key(ds, a.symbol, d)
                if k in cat["days"] and cat["days"][k].get("status") == "converted" and parquet_path(ds, a.symbol, d).exists() and not a.force:
                    continue
                try:
                    cat["days"][k] = ingest_day(c, ds, a.symbol, d, keep_zip=a.keep_zip)
                except Exception as e:  # noqa: BLE001 — recorded in the catalog, reported, exit code non-zero
                    cat["days"][k] = {"dataset": ds, "symbol": a.symbol, "date": d.isoformat(), "status": "error", "error": f"{type(e).__name__}: {e}"}
                    bad += 1
                e = cat["days"][k]
                print(f"{k}: {e['status']}" + (f" {e['rows']:,} rows {e['parquet_bytes'] / 1e6:.2f} MB" if e["status"] == "converted" else f" {e.get('error', '')}"), flush=True)
                save(cat)
    return 1 if bad else 0


def cmd_validate(a: argparse.Namespace) -> int:
    cat, agg_chain, bad = load(), [], 0
    for d in days(a.start, a.end):
        if key("aggTrades", a.symbol, d) not in cat["days"]:
            print(f"{d}: not ingested"); bad += 1; continue
        r = validate_day(a.symbol, d)
        for ds in ("aggTrades", "klines_1m"):
            ent = cat["days"].get(key(ds, a.symbol, d))
            if ent: ent["validation"] = r[ds]; ent["cross_check"] = r.get("cross_check"); ent["validated_ok"] = r["ok"]
        if "first_id" in r["aggTrades"]: agg_chain.append((d, r["aggTrades"]))
        print(f"{d}: {'OK' if r['ok'] else 'FAIL'}" + "".join(f"\n   {s}: {m}" for s, v in r.items() if isinstance(v, dict) for m in v["errors"]), flush=True)
        bad += not r["ok"]
    chain = validate_chain(agg_chain)
    cat["chain_errors"] = {a.symbol: chain}
    for m in chain: print("CHAIN:", m)
    save(cat)
    return 1 if bad or chain else 0


def cmd_report(a: argparse.Namespace) -> int:
    cat = load(); out = {}
    for ds in a.datasets:
        es = [cat["days"][k] for d in days(a.start, a.end) if (k := key(ds, a.symbol, d)) in cat["days"] and cat["days"][k]["status"] == "converted"]
        if not es: continue
        b, z, n = sum(e["parquet_bytes"] for e in es), sum(e["zip_bytes"] for e in es), sum(e["rows"] for e in es)
        out[ds] = {"days": len(es), "rows": n, "parquet_MB": round(b / 1e6, 1), "zip_MB": round(z / 1e6, 1), "parquet_vs_zip": round(b / z, 3),
                   "avg_parquet_MB_per_day": round(b / len(es) / 1e6, 2), "extrapolated_GB_per_year": round(b / len(es) * 365 / 1e9, 2),
                   "bytes_per_row": round(b / n, 2), "validated_ok_days": sum(1 for e in es if e.get("validated_ok"))}
    # coverage: a day is USABLE only if every requested dataset converted AND validated; everything else is quarantined with its reasons
    usable, quarantined = [], {}
    for d in days(a.start, a.end):
        es = [cat["days"].get(key(ds, a.symbol, d)) for ds in a.datasets]
        why = [m for e in es if e for m in e.get("validation", {}).get("errors", [])]
        why += [m for e in es[:1] if e for m in (e.get("cross_check") or {}).get("errors", [])]
        if any(e is None or e["status"] != "converted" for e in es): quarantined[d.isoformat()] = ["not converted / missing upstream"]
        elif any(not e.get("validated_ok") for e in es): quarantined[d.isoformat()] = list(dict.fromkeys(why)) or ["not validated"]
        else: usable.append(d)
    ranges: list[list[str]] = []
    for d in usable:
        if ranges and date.fromisoformat(ranges[-1][1]) == d - timedelta(days=1): ranges[-1][1] = d.isoformat()
        else: ranges.append([d.isoformat(), d.isoformat()])
    out["coverage"] = {"symbol": a.symbol, "requested_days": (a.end - a.start).days + 1, "usable_days": len(usable), "usable_ranges": ranges,
                       "quarantined": quarantined, "aggTrades_id_chain_errors": cat.get("chain_errors", {}).get(a.symbol, "not validated")}
    print(json.dumps(out, indent=1)); return 0


def main() -> int:
    p = argparse.ArgumentParser(prog="history")
    p.add_argument("cmd", choices=["ingest", "validate", "report"])
    p.add_argument("--symbol", default="BTCUSDT")
    p.add_argument("--start", type=date.fromisoformat, required=True)
    p.add_argument("--end", type=date.fromisoformat, required=True)
    p.add_argument("--datasets", nargs="+", default=list(DATASETS), choices=list(DATASETS))
    p.add_argument("--force", action="store_true"); p.add_argument("--keep-zip", action="store_true")
    a = p.parse_args()
    if a.end >= datetime.now(timezone.utc).date(): sys.exit("end date must be a complete past UTC day (the archive publishes the previous day)")
    return {"ingest": cmd_ingest, "validate": cmd_validate, "report": cmd_report}[a.cmd](a)


if __name__ == "__main__":
    raise SystemExit(main())
