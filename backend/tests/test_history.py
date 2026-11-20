"""Offline tests for the history pipeline: synthetic archive days, no network. The validator must CATCH each corruption we care about."""
import hashlib
import io
import zipfile
from datetime import date, datetime, timezone

import httpx
import pyarrow.parquet as pq
import pytest

from app.history.ingest import DATASETS, ChecksumMismatch, download, ingest_day, zip_to_parquet
from app.history.validate import validate_agg_trades, validate_chain, validate_day, validate_klines

DAY = date(2026, 10, 1)
T0 = int(datetime(2026, 10, 1, tzinfo=timezone.utc).timestamp() * 1000)


def make_trades(n=3000, start_id=1000, step_ms=25):
    """n single-trade aggTrades: ids contiguous, one trade each, ascending time."""
    rows, tid = [], 50_000
    for i in range(n):
        rows.append((start_id + i, 100.0 + (i % 7) * 0.1, 0.5 + (i % 3), tid, tid, T0 + i * step_ms, i % 2 == 0)); tid += 1
    return rows


def agg_csv(rows, header=True):
    h = "agg_trade_id,price,quantity,first_trade_id,last_trade_id,transact_time,is_buyer_maker\n" if header else ""
    return h + "".join(f"{a},{p},{q},{f},{l},{t},{str(m).lower()}\n" for a, p, q, f, l, t, m in rows)


def klines_csv(trades, header=True):
    by_min = {}
    for _, _, q, f, l, t, maker in trades:
        m = t // 60000 * 60000; v = by_min.setdefault(m, [0.0, 0.0, 0]); v[0] += q; v[1] += 0 if maker else q; v[2] += l - f + 1
    out = "open_time,open,high,low,close,volume,close_time,quote_volume,count,taker_buy_volume,taker_buy_quote_volume,ignore\n" if header else ""
    for i in range(1440):
        m = T0 + i * 60000; v = by_min.get(m, [0.0, 0.0, 0])
        out += f"{m},100,101,99,100,{v[0]},{m + 59999},0,{v[2]},{v[1]},0,0\n"
    return out


def zipped(name, text):
    b = io.BytesIO()
    with zipfile.ZipFile(b, "w") as z: z.writestr(name, text)
    return b.getvalue()


@pytest.fixture
def day_files(tmp_path):
    def build(rows, kl_text=None, name="aggTrades"):
        zp = tmp_path / f"{name}.zip"; zp.write_bytes(zipped("x.csv", agg_csv(rows)))
        out = tmp_path / "agg.parquet"; zip_to_parquet(zp, DATASETS["aggTrades"], out)
        kz = tmp_path / "k.zip"; kz.write_bytes(zipped("k.csv", kl_text or klines_csv(rows)))
        kout = tmp_path / "k.parquet"; zip_to_parquet(kz, DATASETS["klines_1m"], kout)
        return out, kout
    return build


def test_roundtrip_zstd_and_clean_day_validates(day_files):
    rows = make_trades(); out, kout = day_files(rows)
    assert pq.ParquetFile(out).metadata.row_group(0).column(0).compression == "ZSTD"
    assert pq.read_table(out).num_rows == len(rows) and pq.read_table(kout).num_columns == 11  # 'ignore' dropped
    a = validate_agg_trades(out, DAY); assert a["errors"] == [] and a["rows"] == len(rows) and a["first_id"] == 1000 and a["last_id"] == 1000 + len(rows) - 1
    assert validate_klines(kout, DAY)["errors"] == []


def test_headerless_csv_also_parses(tmp_path):
    zp = tmp_path / "a.zip"; zp.write_bytes(zipped("a.csv", agg_csv(make_trades(10), header=False)))
    assert zip_to_parquet(zp, DATASETS["aggTrades"], tmp_path / "a.parquet") == 10


@pytest.mark.parametrize("mutate,expect", [
    (lambda r: r[:1500] + r[1501:], "agg_trade_id breaks"),                                  # one id missing
    (lambda r: r[:1500] + [r[1500]] + r[1500:], "duplicate"),                                # duplicate id
    (lambda r: r[:1500] + [(*r[1500][:5], r[1499][5] - 5, r[1500][6])] + r[1501:], "regressions"),  # time goes backwards
    (lambda r: r[:10] + [(*r[10][:5], T0 - 1, r[10][6])] + r[11:], "outside the UTC day"),
    (lambda r: r[:5] + [(r[5][0], -1.0, *r[5][2:])] + r[6:], "non-positive"),
    (lambda r: r[:7] + [(*r[7][:3], r[7][3] + 5000, r[7][4] + 5000, *r[7][5:])] + r[8:], "raw trade-id hole"),  # big hole in raw ids, agg ids still contiguous
    (lambda r: r[:100] + [(*x[:5], x[5] + 200_000, x[6]) for x in r[100:]], "without any trade"),  # 200 s of silence
])
def test_validator_catches_corruption(day_files, mutate, expect):
    out, _ = day_files(mutate(make_trades()))
    errs = validate_agg_trades(out, DAY)["errors"]
    assert any(expect in e for e in errs), errs


def test_small_raw_id_gaps_are_statistics_not_failures(day_files):
    rows = [(*x[:3], x[3] + 2 * (i // 10), x[4] + 2 * (i // 10), *x[5:]) for i, x in enumerate(make_trades())]  # 2 raw ids skipped every 10 aggregates
    out, _ = day_files(rows); a = validate_agg_trades(out, DAY)
    assert a["errors"] == [] and a["max_raw_id_gap"] == 2 and a["raw_ids_missing"] > 0 and a["raw_ids_missing_pct"] > 0


def test_kline_validator_catches_missing_minute_and_bad_ohlc(day_files):
    rows = make_trades(); lines = klines_csv(rows).splitlines()
    out, kout = day_files(rows, "\n".join(lines[:100] + lines[101:]) + "\n")  # drop one minute
    errs = validate_klines(kout, DAY)["errors"]; assert any("1439 rows" in e for e in errs) and any("gaps" in e for e in errs)
    bad = [l if i != 50 else l.replace(",100,101,99,100,", ",100,98,99,100,") for i, l in enumerate(lines)]  # high < low
    out, kout = day_files(rows, "\n".join(bad) + "\n"); assert any("OHLC" in e for e in validate_klines(kout, DAY)["errors"])


def test_cross_check_detects_trades_that_disagree_with_klines(tmp_path, monkeypatch):
    from app.history import ingest, validate
    rows = make_trades(); monkeypatch.setattr(ingest, "ROOT", tmp_path); monkeypatch.setattr(validate, "ROOT", tmp_path)
    for ds, text in (("aggTrades", agg_csv(rows)), ("klines_1m", klines_csv(rows[:-200]))):  # klines built from fewer trades
        zp = tmp_path / f"{ds}.zip"; zp.write_bytes(zipped("x.csv", text))
        zip_to_parquet(zp, DATASETS[ds], ingest.parquet_path(ds, "BTCUSDT", DAY, tmp_path))
    r = validate_day("BTCUSDT", DAY, tmp_path)
    assert not r["ok"] and any("volume_mismatch" in e for e in r["cross_check"]["errors"]) and r["cross_check"]["day_volume_diff"] > 0
    zp = tmp_path / "k.zip"; zp.write_bytes(zipped("k.csv", klines_csv(rows)))
    zip_to_parquet(zp, DATASETS["klines_1m"], ingest.parquet_path("klines_1m", "BTCUSDT", DAY, tmp_path))
    assert validate_day("BTCUSDT", DAY, tmp_path)["ok"]


def test_cross_day_chain():
    a, b = {"first_id": 1, "last_id": 100}, {"first_id": 101, "last_id": 200}
    assert validate_chain([(date(2026, 10, 1), a), (date(2026, 10, 2), b)]) == []
    assert "id jump" in validate_chain([(date(2026, 10, 1), a), (date(2026, 10, 2), {**b, "first_id": 105})])[0]
    assert "missing day" in validate_chain([(date(2026, 10, 1), a), (date(2026, 10, 3), b)])[0]


def _client(handler):
    return httpx.Client(transport=httpx.MockTransport(handler))


def test_download_verifies_checksum_and_never_keeps_corrupt_files(tmp_path):
    body = zipped("x.csv", agg_csv(make_trades(5))); good = hashlib.sha256(body).hexdigest()
    def h(published, payload):
        return lambda r: httpx.Response(200, text=f"{published}  f.zip") if r.url.path.endswith(".CHECKSUM") else httpx.Response(200, content=payload)
    dest = tmp_path / "f.zip"
    assert download(_client(h(good, body)), "http://x/f.zip", dest)[0] == good and dest.read_bytes() == body
    dest2 = tmp_path / "g.zip"
    with pytest.raises(ChecksumMismatch):
        download(_client(h(good, body + b"corrupt")), "http://x/f.zip", dest2, retries=1)
    assert not dest2.exists() and not dest2.with_suffix(".zip.part").exists()


def test_download_404_is_reported_not_raised(tmp_path):
    assert download(_client(lambda r: httpx.Response(404)), "http://x/none.zip", tmp_path / "n.zip") is None


def test_ingest_day_catalog_entry(tmp_path):
    body = zipped("x.csv", agg_csv(make_trades(50))); sha = hashlib.sha256(body).hexdigest()
    c = _client(lambda r: httpx.Response(200, text=f"{sha}  f.zip") if r.url.path.endswith(".CHECKSUM") else httpx.Response(200, content=body))
    e = ingest_day(c, "aggTrades", "BTCUSDT", DAY, root=tmp_path)
    assert e["status"] == "converted" and e["rows"] == 50 and e["zip_sha256"] == sha and e["checksum_verified"] and len(e["parquet_sha256"]) == 64
    assert ingest_day(_client(lambda r: httpx.Response(404)), "aggTrades", "BTCUSDT", date(2026, 10, 2), root=tmp_path)["status"] == "missing_upstream"


def test_cross_check_tolerates_an_aggregate_bucketed_across_a_minute_boundary(tmp_path, monkeypatch):
    from app.history import ingest, validate
    rows = make_trades(); monkeypatch.setattr(ingest, "ROOT", tmp_path); monkeypatch.setattr(validate, "ROOT", tmp_path)
    near = next(i for i, x in enumerate(rows) if x[5] // 60000 != rows[0][5] // 60000) - 1  # last trade of minute 0
    moved = [(*x[:5], x[5] + 100 if i == near else x[5], x[6]) for i, x in enumerate(rows)]  # same trade stamped 100 ms later => next minute
    kl = klines_csv(rows)  # exchange put it in the original minute
    for ds, text in (("aggTrades", agg_csv(moved)), ("klines_1m", kl)):
        zp = tmp_path / f"{ds}.zip"; zp.write_bytes(zipped("x.csv", text)); zip_to_parquet(zp, DATASETS[ds], ingest.parquet_path(ds, "BTCUSDT", DAY, tmp_path))
    assert validate_day("BTCUSDT", DAY, tmp_path)["cross_check"]["errors"] == []


# ---- Phase 1b: quarantine, coverage, no-overwrite, stop conditions -------------------------------------------------
import json  # noqa: E402

import duckdb  # noqa: E402

from app.history.catalog import apply_validation, coverage, day_state, export_duckdb, key  # noqa: E402
from app.history.cli import batch_stop_reason  # noqa: E402


def _cat(*dates, bad=()):
    cat = {"days": {}}
    for d in dates:
        for ds in ("aggTrades", "klines_1m"):
            cat["days"][f"{ds}/BTCUSDT/{d}"] = {"dataset": ds, "symbol": "BTCUSDT", "date": d, "status": "converted", "rows": 1, "zip_bytes": 1, "parquet_bytes": 1}
    return cat


def _res(ok, errs=()):
    return {"aggTrades": {"errors": list(errs), "warnings": []}, "klines_1m": {"errors": [], "warnings": []}, "cross_check": {"errors": []}, "ok": ok}


def test_quarantine_is_explicit_sticky_and_reported(tmp_path):
    cat = _cat("2026-10-26", "2026-10-27", "2026-10-28"); D = lambda s: date.fromisoformat(s)  # noqa: E731
    for d, r in (("2026-10-26", _res(True)), ("2026-10-27", _res(False, ["raw trade-id hole"])), ("2026-10-28", _res(True))):
        apply_validation(cat, "BTCUSDT", D(d), r, reports=tmp_path)
    s, why = day_state(cat, "BTCUSDT", D("2026-10-27"))
    assert s == "QUARANTINED" and "raw trade-id hole" in why[0]
    assert cat["days"]["aggTrades/BTCUSDT/2026-10-27"]["quarantine"]["state"] == "QUARANTINED"
    cov = coverage(cat, "BTCUSDT", D("2026-10-26"), D("2026-10-28"))
    assert cov["usable_ranges"] == [["2026-10-26", "2026-10-26"], ["2026-10-28", "2026-10-28"]] and cov["not_usable"]["2026-10-27"]["state"] == "QUARANTINED"
    apply_validation(cat, "BTCUSDT", D("2026-10-27"), _res(True), reports=tmp_path)  # re-validation passes (e.g. rule loosened) ...
    assert day_state(cat, "BTCUSDT", D("2026-10-27"))[0] == "QUARANTINED"           # ... but release needs explicit approval
    assert json.loads((tmp_path / "validation/BTCUSDT/2026-10-27.json").read_text())["ok"] is True  # report files are written per day


def test_unvalidated_or_missing_days_are_never_usable():
    cat = _cat("2026-10-26"); assert day_state(cat, "BTCUSDT", date(2026, 10, 26))[0] == "NOT_INGESTED"
    assert day_state(cat, "BTCUSDT", date(2026, 10, 25))[0] == "NOT_INGESTED"
    cat["days"]["aggTrades/BTCUSDT/2026-10-26"]["status"] = "missing_upstream"; assert day_state(cat, "BTCUSDT", date(2026, 10, 26))[0] == "MISSING_UPSTREAM"


def test_duckdb_catalog_islands(tmp_path):
    ds = [f"2026-10-{i:02d}" for i in range(1, 8)]; cat = _cat(*ds)
    for d in ds: apply_validation(cat, "BTCUSDT", date.fromisoformat(d), _res(d != "2026-10-04", ["boom"] if d == "2026-10-04" else []), reports=tmp_path)
    export_duckdb(cat, tmp_path / "c.duckdb"); con = duckdb.connect(str(tmp_path / "c.duckdb"), read_only=True)
    assert [tuple(map(str, r)) for r in con.execute("select first_day,last_day,days from coverage_islands").fetchall()] == [("2026-10-01", "2026-10-03", "3"), ("2026-10-05", "2026-10-07", "3")]
    assert con.execute("select state, count(*) from days where dataset='aggTrades' group by 1 order by 1").fetchall() == [("QUARANTINED", 1), ("USABLE", 6)]


def test_ingest_refuses_to_overwrite_existing_parquet(tmp_path):
    out = tmp_path / "parquet/aggTrades/BTCUSDT/2026-10-01.parquet"; out.parent.mkdir(parents=True); out.write_bytes(b"validated")
    with pytest.raises(FileExistsError):
        ingest_day(_client(lambda r: httpx.Response(404)), "aggTrades", "BTCUSDT", DAY, root=tmp_path)
    assert out.read_bytes() == b"validated"


def test_ingest_keeps_source_zip_and_checksum(tmp_path):
    body = zipped("x.csv", agg_csv(make_trades(20))); sha = hashlib.sha256(body).hexdigest()
    c = _client(lambda r: httpx.Response(200, text=f"{sha}  f.zip") if r.url.path.endswith(".CHECKSUM") else httpx.Response(200, content=body))
    ingest_day(c, "aggTrades", "BTCUSDT", DAY, root=tmp_path)
    assert (tmp_path / "raw/aggTrades/BTCUSDT/2026-10-01.zip").read_bytes() == body and sha in (tmp_path / "raw/aggTrades/BTCUSDT/2026-10-01.zip.CHECKSUM").read_text()


def test_restore_raw_detects_upstream_drift_and_never_touches_parquet(tmp_path):
    from app.history.ingest import restore_raw
    body = zipped("x.csv", agg_csv(make_trades(5))); sha = hashlib.sha256(body).hexdigest()
    mk = lambda payload, pub: _client(lambda r: httpx.Response(200, text=f"{pub}  f.zip") if r.url.path.endswith(".CHECKSUM") else httpx.Response(200, content=payload))  # noqa: E731
    assert restore_raw(mk(body, sha), "aggTrades", "BTCUSDT", DAY, sha, root=tmp_path) == "ok"
    (tmp_path / "raw/aggTrades/BTCUSDT/2026-10-01.zip").unlink()
    other = zipped("x.csv", agg_csv(make_trades(6))); osha = hashlib.sha256(other).hexdigest()
    assert restore_raw(mk(other, osha), "aggTrades", "BTCUSDT", DAY, sha, root=tmp_path) == "source_drift"
    assert (tmp_path / "raw/aggTrades/BTCUSDT/2026-10-01.zip.drifted").exists()


@pytest.mark.parametrize("args,expect", [
    ((31, 0, 31 * 22_000_000, 100e9, 0), None),                # healthy
    ((31, 1, 31 * 22_000_000, 100e9, 0), None),                # one isolated bad day (like 10-27) does not stop the run
    ((31, 4, 31 * 22_000_000, 100e9, 0), "failed validation"),  # widespread
    ((31, 0, 31 * 60_000_000, 100e9, 0), "storage"),           # > 2x expected
    ((31, 0, 31 * 22_000_000, 10e9, 0), "free disk"),
    ((31, 0, 0, 100e9, 3), "consecutive"),
])
def test_batch_stop_conditions(args, expect):
    r = batch_stop_reason(*args); assert (r is None) if expect is None else (expect in r)
