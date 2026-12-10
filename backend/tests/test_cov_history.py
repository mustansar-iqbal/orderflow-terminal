"""History pipeline gaps: catalog persistence/coverage, download retries, CLI drivers (ingest/validate/batch/report, with network and catalog I/O faked) and the
secondary-source recovery investigation. Synthetic archive days only; no network."""
from __future__ import annotations

import hashlib
import json
import runpy
import sys
from argparse import Namespace
from datetime import date, timedelta

import httpx
import pytest

from app.history import catalog, cli, ingest, recover
from app.history.ingest import DATASETS, ChecksumMismatch, download, restore_raw, zip_to_parquet
from app.history.validate import validate_day

from .test_history import DAY, _client, agg_csv, klines_csv, make_trades, zipped

SYM = "BTCUSDT"


def entry(ds: str, d: str, **kw) -> dict:
    return {"dataset": ds, "symbol": SYM, "date": d, "status": "converted", "rows": 10, "zip_bytes": 100, "parquet_bytes": 50, **kw}


def full_cat(*dates: str, **kw) -> dict:
    return {"days": {f"{ds}/{SYM}/{d}": entry(ds, d, **kw) for d in dates for ds in ("aggTrades", "klines_1m")}}


# ---------------------------------------------------------------- catalog.py
def test_catalog_load_save_roundtrip_and_default(tmp_path):
    p = tmp_path / "sub" / "catalog.json"
    assert catalog.load(p) == {"schema": 2, "days": {}, "batches": []}
    catalog.save({"days": {"k": 1}}, p)
    assert catalog.load(p) == {"days": {"k": 1}} and not p.with_suffix(".tmp").exists()


def test_apply_validation_skips_datasets_that_were_not_ingested(tmp_path):
    cat = {"days": {f"aggTrades/{SYM}/2026-10-01": entry("aggTrades", "2026-10-01")}}
    res = {"aggTrades": {"errors": []}, "klines_1m": {"errors": []}, "ok": True}
    catalog.apply_validation(cat, SYM, date(2026, 10, 1), res, reports=tmp_path)
    assert cat["days"][f"aggTrades/{SYM}/2026-10-01"]["validated_ok"] is True and len(cat["days"]) == 1


def test_day_state_reports_errors_of_unconverted_days():
    cat = full_cat("2026-10-01")
    cat["days"][f"klines_1m/{SYM}/2026-10-01"].update(status="error", error="boom")
    assert catalog.day_state(cat, SYM, date(2026, 10, 1)) == ("NOT_INGESTED", ["boom"])


def test_coverage_merges_adjacent_usable_days_and_skips_silent_gaps():
    cat = full_cat("2026-10-01", "2026-10-02", "2026-10-04", validated_ok=True)
    cat["days"][f"aggTrades/{SYM}/2026-10-04"]["validated_ok"] = False  # converted but failed -> reported as not validated
    cov = catalog.coverage(cat, SYM, date(2026, 10, 1), date(2026, 10, 5))
    assert cov["usable_ranges"] == [["2026-10-01", "2026-10-02"]]
    assert set(cov["not_usable"]) == {"2026-10-04"} and cov["states"]["NOT_INGESTED"] == 3  # 10-03 and 10-05 never ingested: no noise


def test_disk_usage_sums_files_and_tolerates_missing_directories(tmp_path):
    (tmp_path / "raw").mkdir()
    (tmp_path / "raw" / "a.bin").write_bytes(b"x" * 7)
    du = catalog.disk_usage(tmp_path)
    assert (du["raw_bytes"], du["parquet_bytes"], du["reports_bytes"]) == (7, 0, 0) and du["free_bytes"] > 0
    assert catalog.disk_usage(tmp_path / "absent")["raw_bytes"] == 0


# ---------------------------------------------------------------- ingest.py
def checksum_handler(body: bytes, sha: str, fail_first: int = 0, corrupt_first: int = 0):
    state = {"sum": 0, "get": 0}

    def h(r: httpx.Request) -> httpx.Response:
        if r.url.path.endswith(".CHECKSUM"):
            state["sum"] += 1
            if state["sum"] <= fail_first:
                raise httpx.ConnectError("down")
            return httpx.Response(200, text=f"{sha}  f.zip")
        state["get"] += 1
        return httpx.Response(200, content=body + b"x" if state["get"] <= corrupt_first else body)

    return h


@pytest.fixture
def sleeps(monkeypatch):
    slept: list[float] = []
    monkeypatch.setattr(ingest.time, "sleep", slept.append)
    return slept


def test_download_retries_transient_errors_with_backoff(tmp_path, sleeps):
    body = b"payload"; sha = hashlib.sha256(body).hexdigest()
    got = download(_client(checksum_handler(body, sha, fail_first=2)), "http://x/f.zip", tmp_path / "f.zip", retries=4)
    assert got == (sha, sha) and sleeps == [1, 2]


def test_download_gives_up_after_the_last_attempt(tmp_path, sleeps):
    body = b"payload"; sha = hashlib.sha256(body).hexdigest()
    with pytest.raises(httpx.ConnectError):
        download(_client(checksum_handler(body, sha, fail_first=9)), "http://x/f.zip", tmp_path / "f.zip", retries=2)
    assert sleeps == [1]


def test_download_retries_a_corrupt_transfer_then_succeeds(tmp_path, sleeps):
    body = b"payload"; sha = hashlib.sha256(body).hexdigest()
    assert download(_client(checksum_handler(body, sha, corrupt_first=1)), "http://x/f.zip", tmp_path / "f.zip", retries=2)[0] == sha and sleeps == [1]
    with pytest.raises(ChecksumMismatch):
        download(_client(checksum_handler(body, sha, corrupt_first=9)), "http://x/f.zip", tmp_path / "g.zip", retries=1)


def test_download_without_attempts_returns_none_and_missing_stream_is_404(tmp_path):
    assert download(_client(lambda r: httpx.Response(200)), "http://x/f.zip", tmp_path / "f.zip", retries=0) is None
    only_sum = lambda r: httpx.Response(200, text="abc  f") if r.url.path.endswith(".CHECKSUM") else httpx.Response(404)  # noqa: E731
    assert download(_client(only_sum), "http://x/f.zip", tmp_path / "f.zip") is None


def test_zip_to_parquet_requires_exactly_one_csv(tmp_path):
    import io
    import zipfile
    for names in ([], ["a.csv", "b.csv"]):
        b = io.BytesIO()
        with zipfile.ZipFile(b, "w") as z:
            for n in names:
                z.writestr(n, "1,2\n")
        zp = tmp_path / f"{len(names)}.zip"; zp.write_bytes(b.getvalue())
        with pytest.raises(ValueError, match="exactly 1 CSV"):
            zip_to_parquet(zp, DATASETS["aggTrades"], tmp_path / "o.parquet")


def test_restore_raw_accepts_matching_local_zip_and_reports_missing_upstream(tmp_path):
    body = b"zipbytes"; sha = hashlib.sha256(body).hexdigest()
    raw = tmp_path / "raw/aggTrades" / SYM / f"{DAY.isoformat()}.zip"; raw.parent.mkdir(parents=True); raw.write_bytes(body)
    assert restore_raw(_client(lambda r: httpx.Response(500)), "aggTrades", SYM, DAY, sha, root=tmp_path) == "ok"  # no network needed
    assert restore_raw(_client(lambda r: httpx.Response(404)), "aggTrades", SYM, DAY, "other", root=tmp_path) == "missing_upstream"


# ---------------------------------------------------------------- validate.py
def test_validate_day_reports_missing_parquet_and_skips_cross_check(tmp_path):
    r = validate_day(SYM, DAY, tmp_path)
    assert r["ok"] is False and r["aggTrades"]["errors"] == ["missing parquet"] and "cross_check" not in r
