"""Controlled fetch for the May-2026 data-quality investigation. Writes ONLY under data/experiments/dq-2026-05 (never data/history).
Raw zips + published .CHECKSUM are kept untouched; Parquet is a lossless 1:1 conversion of every CSV column (raw executions are never discarded)."""
from __future__ import annotations

import json
import sys
import time
from datetime import date
from pathlib import Path

import httpx
import pyarrow as pa

from app.history.ingest import BASE, Spec, download, sha256_file, zip_to_parquet

EXP = Path(__file__).resolve().parents[2] / "data" / "experiments" / "dq-2026-05"
_I, _F = pa.int64(), pa.float64()
TRADES = Spec("trades/{s}/{s}-trades-{d}.zip", {"id": _I, "price": _F, "qty": _F, "quote_qty": _F, "time": _I, "is_buyer_maker": pa.bool_()}, "time")
AGG = Spec("aggTrades/{s}/{s}-aggTrades-{d}.zip", {"agg_trade_id": _I, "price": _F, "quantity": _F, "first_trade_id": _I, "last_trade_id": _I,
                                                  "transact_time": _I, "is_buyer_maker": pa.bool_()}, "transact_time")
MONTHLY = "https://data.binance.vision/data/futures/um/monthly"


def fetch_trades_day(c: httpx.Client, symbol: str, d: date) -> dict:
    zp, pq_ = EXP / "raw" / "trades" / symbol / f"{d}.zip", EXP / "parquet" / "trades" / symbol / f"{d}.parquet"
    url = f"{BASE}/{TRADES.url.format(s=symbol, d=d)}"
    if not zp.exists():
        got = download(c, url, zp)
        if got is None:
            return {"date": str(d), "status": "missing_upstream"}
        zp.with_suffix(".zip.CHECKSUM").write_text(f"{got[1]}  {url}\n")
    if not pq_.exists():
        rows = zip_to_parquet(zp, TRADES, pq_)
    else:
        import duckdb
        rows = duckdb.sql(f"select count(*) from read_parquet('{pq_}')").fetchall()[0][0]
    return {"date": str(d), "status": "ok", "source_url": url, "zip_sha256": sha256_file(zp), "zip_bytes": zp.stat().st_size, "rows": rows,
            "published_sha256": zp.with_suffix(".zip.CHECKSUM").read_text().split()[0]}


def fetch_monthly_agg(c: httpx.Client, symbol: str, month: str) -> dict:
    spec = "aggTrades/{s}/{s}-aggTrades-{m}.zip"
    url = f"{MONTHLY}/{spec.format(s=symbol, m=month)}"
    zp = EXP / "raw" / "monthly_aggTrades" / symbol / f"{month}.zip"
    if not zp.exists():
        got = download(c, url, zp)
        zp.with_suffix(".zip.CHECKSUM").write_text(f"{got[1]}  {url}\n")
    return {"month": month, "source_url": url, "zip_sha256": sha256_file(zp), "zip_bytes": zp.stat().st_size,
            "published_sha256": zp.with_suffix(".zip.CHECKSUM").read_text().split()[0]}


if __name__ == "__main__":
    sym, what, *args = sys.argv[1:]
    log = EXP / "fetch_log.jsonl"
    EXP.mkdir(parents=True, exist_ok=True)
    with httpx.Client(timeout=httpx.Timeout(60, read=300), follow_redirects=True) as c:
        if what == "monthly":
            r = fetch_monthly_agg(c, sym, args[0]); r["at"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
            open(log, "a").write(json.dumps(r) + "\n"); print(r, flush=True)
        else:
            for a in args:
                r = fetch_trades_day(c, sym, date.fromisoformat(a)); r["at"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
                open(log, "a").write(json.dumps(r) + "\n"); print(r["date"], r["status"], r.get("rows"), r.get("zip_bytes"), flush=True)
