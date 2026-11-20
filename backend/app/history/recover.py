"""Investigate a SECONDARY source for a quarantined day (Binance monthly archive). Output goes ONLY to data/history/recovered/ with a provenance report;
the main parquet tree and catalog are never touched. Restoring a day is a separate, human-approved step."""
from __future__ import annotations

import json
import sys
from datetime import date, datetime, timezone
from pathlib import Path

import duckdb
import httpx

from .catalog import now
from .ingest import DATASETS, ROOT, download, parquet_path, sha256_file, zip_to_parquet
from .validate import cross_check, validate_agg_trades

MONTHLY = "https://data.binance.vision/data/futures/um/monthly/aggTrades/{s}/{s}-aggTrades-{m}.zip"


def investigate(symbol: str, day: date, root: Path = ROOT) -> dict:
    m = day.strftime("%Y-%m"); out = root / "recovered" / symbol / day.isoformat(); out.mkdir(parents=True, exist_ok=True)
    zp = out / f"{symbol}-aggTrades-{m}.monthly.zip"; url = MONTHLY.format(s=symbol, m=m)
    with httpx.Client(timeout=httpx.Timeout(120, connect=15), follow_redirects=True) as c:
        got = download(c, url, zp)
    if got is None:
        rep = {"source": url, "available": False}
    else:
        full = out / "month.parquet"; zip_to_parquet(zp, DATASETS["aggTrades"], full)
        t0 = int(datetime(day.year, day.month, day.day, tzinfo=timezone.utc).timestamp() * 1000)
        cand = out / f"{day.isoformat()}.candidate.parquet"
        duckdb.connect().execute(f"COPY (SELECT * FROM '{full}' WHERE transact_time >= {t0} AND transact_time < {t0 + 86_400_000} ORDER BY agg_trade_id) TO '{cand}' (FORMAT parquet, COMPRESSION zstd)")
        full.unlink()
        daily, kl = parquet_path("aggTrades", symbol, day, root), parquet_path("klines_1m", symbol, day, root)
        con = duckdb.connect()
        diff = con.execute(f"""SELECT (SELECT count(*) FROM '{cand}'), (SELECT count(*) FROM '{daily}'),
            (SELECT count(*) FROM (SELECT * FROM '{cand}' EXCEPT SELECT * FROM '{daily}')), (SELECT count(*) FROM (SELECT * FROM '{daily}' EXCEPT SELECT * FROM '{cand}'))""").fetchone()
        rep = {"source": url, "available": True, "monthly_zip_sha256": got[0], "published_sha256": got[1], "monthly_zip_bytes": zp.stat().st_size,
               "candidate_parquet_sha256": sha256_file(cand), "candidate_rows": diff[0], "daily_rows": diff[1],
               "rows_only_in_candidate": diff[2], "rows_only_in_daily": diff[3],
               "candidate_validation": validate_agg_trades(cand, day), "candidate_cross_check_vs_klines": cross_check(cand, kl)}
        rep["identical_to_daily"] = diff[2] == 0 and diff[3] == 0
        rep["would_restore"] = not rep["candidate_validation"]["errors"] and not rep["candidate_cross_check_vs_klines"]["errors"]
    rep.update(symbol=symbol, day=day.isoformat(), investigated_at=now(), status="UNREVIEWED — not restored; main dataset unchanged")
    (out / "provenance.json").write_text(json.dumps(rep, indent=1, sort_keys=True, default=str)); return rep


if __name__ == "__main__":
    r = investigate(sys.argv[1], date.fromisoformat(sys.argv[2]))
    slim = {k: v for k, v in r.items() if k not in ("candidate_validation", "candidate_cross_check_vs_klines")}
    print(json.dumps(slim, indent=1))
    for k in ("candidate_validation", "candidate_cross_check_vs_klines"):
        if k in r: print(k, "errors:", r[k]["errors"])
