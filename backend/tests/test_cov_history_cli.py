"""History CLI drivers (network, catalog and disk I/O faked) and the secondary-source recovery investigation."""
from __future__ import annotations

import hashlib
import json
import runpy
import sys
from argparse import Namespace
from datetime import date, timedelta

import pytest

from app.history import catalog, cli, ingest, recover
from app.history.ingest import zip_to_parquet

from .test_history import DAY, T0, agg_csv, klines_csv, make_trades, zipped

SYM = "BTCUSDT"
DS = ("aggTrades", "klines_1m")


def converted(ds: str, d: date, **kw) -> dict:
    return {"dataset": ds, "symbol": SYM, "date": d.isoformat(), "status": "converted", "rows": 10, "zip_bytes": 100, "parquet_bytes": 50, "zip_sha256": "s", **kw}


@pytest.fixture
def cat_file(tmp_path, monkeypatch):
    """CLI reads/writes a throw-away catalog and never touches the real data directory."""
    p = tmp_path / "catalog.json"
    monkeypatch.setattr(cli, "load", lambda: catalog.load(p))
    monkeypatch.setattr(cli, "save", lambda cat: catalog.save(cat, p))
    monkeypatch.setattr(cli, "apply_validation", lambda cat, s, d, r: catalog.apply_validation(cat, s, d, r, reports=tmp_path / "reports"))
    monkeypatch.setattr(cli, "parquet_path", lambda ds, s, d: tmp_path / f"{ds}-{d}.parquet")
    return p


# ---------------------------------------------------------------- ingest_range
def test_ingest_range_resumes_verifies_raw_and_records_failures(cat_file, tmp_path, monkeypatch, capsys):
    d1, d2, d3, d4 = (date(2026, 10, 1) + timedelta(days=i) for i in range(4))
    cat = {"days": {}}
    for ds, d, kw in (("aggTrades", d1, {}), ("klines_1m", d1, {"raw_verified": "ok"}), ("aggTrades", d4, {}), ("klines_1m", d3, {"status": "error"})):
        cat["days"][f"{ds}/{SYM}/{d}"] = converted(ds, d, **kw)
        (tmp_path / f"{ds}-{d}.parquet").write_bytes(b"p")
    cat["days"][f"aggTrades/{SYM}/{d2}"] = {"status": "missing_upstream"}
    monkeypatch.setattr(cli, "restore_raw", lambda c, ds, s, d, sha: "source_drift" if d == d1 else "ok")

    def fake_ingest(c, ds, s, d):
        if (ds, d) == ("klines_1m", d3):
            raise RuntimeError("boom")
        if (ds, d) == ("aggTrades", d3):
            return {"dataset": ds, "status": "missing_upstream"}
        return converted(ds, d)

    monkeypatch.setattr(cli, "ingest_day", fake_ingest)
    errors, consecutive = cli.ingest_range(SYM, d1, d4, DS, cat)
    out = capsys.readouterr().out
    assert (errors, consecutive) == (2, 0)  # drift on d1 + exception on d3; d4 klines then succeeded
    assert cat["days"][f"aggTrades/{SYM}/{d1}"]["raw_verified"] == "source_drift" and cat["days"][f"aggTrades/{SYM}/{d4}"]["raw_verified"] == "ok"
    assert cat["days"][f"klines_1m/{SYM}/{d3}"]["error"] == "RuntimeError: boom" and cat["days"][f"klines_1m/{SYM}/{d2}"]["raw_verified"] == "ok"
    assert cat["days"][f"aggTrades/{SYM}/{d3}"]["status"] == "missing_upstream" and "10 rows" in out
    assert catalog.load(cat_file)["days"].keys() == cat["days"].keys()  # persisted after every step


def test_ingest_range_halts_after_consecutive_errors(cat_file, monkeypatch):
    def always_fail(c, ds, s, d):
        raise OSError("disk")

    monkeypatch.setattr(cli, "ingest_day", always_fail)
    assert cli.ingest_range(SYM, date(2026, 10, 1), date(2026, 10, 9), ("aggTrades",), {"days": {}}) == (3, 3)


# ---------------------------------------------------------------- validate_range
def fake_result(d: date, ok: bool, first: int | None = None, last: int = 0) -> dict:
    agg = {"errors": [] if ok else ["hole"], **({"first_id": first, "last_id": last} if first is not None else {})}
    return {"aggTrades": agg, "klines_1m": {"errors": []}, "cross_check": {"errors": []}, "ok": ok}


def test_validate_range_counts_bad_days_prints_and_checks_the_id_chain(cat_file, monkeypatch, capsys):
    ds = [date(2026, 10, 1) + timedelta(days=i) for i in range(5)]
    cat = {"days": {f"aggTrades/{SYM}/{d}": converted("aggTrades", d) for d in (ds[0], ds[2], ds[3], ds[4])}}
    cat["days"][f"aggTrades/{SYM}/{ds[4]}"]["status"] = "error"
    results = {ds[0]: fake_result(ds[0], True, 1, 10), ds[2]: fake_result(ds[2], True, 11, 20), ds[3]: fake_result(ds[3], False)}
    monkeypatch.setattr(cli, "validate_day", lambda s, d: results[d])
    assert cli.validate_range(SYM, ds[0], ds[4], cat) == 3  # ds[1] not ingested, ds[3] fails, ds[4] unavailable
    out = capsys.readouterr().out
    assert "not ingested" in out and "QUARANTINED" in out and "aggTrades: hole" in out and "OK" in out
    assert cat["chain_errors"][SYM] == ["2026-10-01->2026-10-03: missing day(s) between"] and catalog.load(cat_file)["chain_errors"][SYM] == cat["chain_errors"][SYM]
    assert cli.validate_range(SYM, ds[0], ds[4], cat, quiet=True) == 3
    quiet = capsys.readouterr().out
    assert "not ingested" not in quiet and "OK" not in quiet and "QUARANTINED" in quiet


def test_validate_range_prints_chain_breaks(cat_file, monkeypatch, capsys):
    a, b = date(2026, 10, 1), date(2026, 10, 2)
    cat = {"days": {f"aggTrades/{SYM}/{d}": converted("aggTrades", d) for d in (a, b)}}
    results = {a: fake_result(a, True, 1, 10), b: fake_result(b, True, 99, 120)}
    monkeypatch.setattr(cli, "validate_day", lambda s, d: results[d])
    assert cli.validate_range(SYM, a, b, cat, quiet=True) == 0
    assert "CHAIN: 2026-10-01->2026-10-02: id jump 10 -> 99" in capsys.readouterr().out


# ---------------------------------------------------------------- commands
def test_month_chunks_split_on_calendar_months():
    assert list(cli.month_chunks(date(2026, 1, 30), date(2026, 3, 2))) == [(date(2026, 1, 30), date(2026, 1, 31)), (date(2026, 2, 1), date(2026, 2, 28)), (date(2026, 3, 1), date(2026, 3, 2))]


def test_cmd_ingest_exit_code_reflects_errors(cat_file, monkeypatch):
    a = Namespace(symbol=SYM, start=DAY, end=DAY, datasets=list(DS))
    for errs, code in ((0, 0), (2, 1)):
        monkeypatch.setattr(cli, "ingest_range", lambda *x, errs=errs: (errs, 0))
        assert cli.cmd_ingest(a) == code


@pytest.mark.parametrize("bad,chain,code", [(0, [], 0), (1, [], 1), (0, ["jump"], 1)])
def test_cmd_validate_fails_on_bad_days_or_chain_errors(cat_file, monkeypatch, bad, chain, code):
    def fake(symbol, s, e, cat, quiet=False):
        cat["chain_errors"] = {symbol: chain}
        return bad

    monkeypatch.setattr(cli, "validate_range", fake)
    assert cli.cmd_validate(Namespace(symbol=SYM, start=DAY, end=DAY)) == code


def batch_args() -> Namespace:
    return Namespace(symbols=[SYM, "ETHUSDT"], start=date(2026, 9, 25), end=date(2026, 10, 5), started="2026-01-01T00:00:00+00:00")


@pytest.fixture
def batch_env(cat_file, monkeypatch):
    calls: list[tuple] = []
    state = {"raw": 0, "consec": 0, "bad": 0}

    def disk():
        state["raw"] += 1000
        return {"raw_bytes": state["raw"], "parquet_bytes": 0, "reports_bytes": 0, "free_bytes": 100e9}

    monkeypatch.setattr(cli, "disk_usage", disk)
    monkeypatch.setattr(cli, "ingest_range", lambda s, a, b, ds, cat: (0, state["consec"]))
    monkeypatch.setattr(cli, "validate_range", lambda s, a, b, cat, quiet=False: calls.append((s, a, b, quiet)) or state["bad"])
    return calls, state


def test_cmd_batch_runs_every_symbol_month_then_a_final_full_range_pass(batch_env, cat_file, capsys):
    calls, _ = batch_env
    cat = catalog.load(cat_file)
    cat["days"] = {f"aggTrades/{SYM}/2026-09-26": {"ingested_at": "2026-12-01T00:00:00Z"}}
    catalog.save(cat, cat_file)
    assert cli.cmd_batch(batch_args()) == 0
    batches = catalog.load(cat_file)["batches"]
    assert [(b["symbol"], b["start"]) for b in batches] == [(SYM, "2026-09-25"), (SYM, "2026-10-01"), ("ETHUSDT", "2026-09-25"), ("ETHUSDT", "2026-10-01")]
    assert batches[0]["newly_ingested_days"] == 1 and batches[1]["newly_ingested_days"] == 0 and len(calls) == 6
    assert calls[-2:] == [(SYM, date(2026, 9, 25), date(2026, 10, 5), True), ("ETHUSDT", date(2026, 9, 25), date(2026, 10, 5), True)]
    assert "batch done" in capsys.readouterr().out


def test_cmd_batch_stops_when_a_stop_condition_trips(batch_env, capsys):
    _, state = batch_env
    state["consec"] = 3
    assert cli.cmd_batch(batch_args()) == 3
    assert "STOP: 3 consecutive ingest errors" in capsys.readouterr().out


def test_cmd_report_summarises_converted_days_and_coverage(cat_file, monkeypatch, capsys):
    d1, d2 = DAY, DAY + timedelta(days=1)
    cat = {"days": {f"aggTrades/{SYM}/{d}": converted("aggTrades", d, validated_ok=True) for d in (d1, d2)}}
    cat["days"][f"aggTrades/{SYM}/{d2}"]["status"] = "error"
    catalog.save(cat, cat_file)
    assert cli.cmd_report(Namespace(symbol=SYM, start=d1, end=d2, datasets=list(DS))) == 0
    rep = json.loads(capsys.readouterr().out)
    assert rep["aggTrades"]["days"] == 1 and rep["aggTrades"]["parquet_vs_zip"] == 0.5 and rep["aggTrades"]["validated_ok_days"] == 1
    assert "klines_1m" not in rep and rep["coverage"]["requested_days"] == 2


def test_cmd_catalog_db_writes_duckdb_next_to_catalog(cat_file, tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(cli, "ROOT", tmp_path)
    assert cli.cmd_catalog_db(Namespace()) == 0 and (tmp_path / "catalog.duckdb").exists()
    assert "catalog.duckdb" in capsys.readouterr().out


# ---------------------------------------------------------------- main
def run_main(monkeypatch, *argv: str) -> int:
    monkeypatch.setattr(sys, "argv", ["history", *argv])
    return cli.main()


def test_main_dispatches_with_defaults_and_validates_dates(monkeypatch):
    seen: list[Namespace] = []
    monkeypatch.setattr(cli, "cmd_ingest", lambda a: seen.append(a) or 5)
    monkeypatch.setattr(cli, "cmd_catalog_db", lambda a: 7)
    assert run_main(monkeypatch, "ingest", "--start", "2025-01-01", "--end", "2025-01-02") == 5
    assert seen[0].symbol == SYM and seen[0].datasets == ["aggTrades", "klines_1m"] and seen[0].started
    assert run_main(monkeypatch, "catalog-db") == 7  # needs no dates
    with pytest.raises(SystemExit, match="required"):
        run_main(monkeypatch, "ingest", "--start", "2025-01-01")
    with pytest.raises(SystemExit, match="complete past UTC day"):
        run_main(monkeypatch, "validate", "--start", "2025-01-01", "--end", "2999-01-01")


@pytest.mark.filterwarnings("ignore::RuntimeWarning")
def test_cli_module_entry_point_exits_through_main(monkeypatch):
    monkeypatch.setattr(sys, "argv", ["history", "ingest"])
    with pytest.raises(SystemExit, match="required"):
        runpy.run_module("app.history.cli", run_name="__main__")


# ---------------------------------------------------------------- recover.py
def write_day(root, rows, kl_rows=None) -> None:
    for ds, text in (("aggTrades", agg_csv(rows)), ("klines_1m", klines_csv(kl_rows or rows))):
        zp = root / f"{ds}.zip"; zp.write_bytes(zipped("x.csv", text))
        zip_to_parquet(zp, ingest.DATASETS[ds], ingest.parquet_path(ds, SYM, DAY, root))


def monthly_zip(rows) -> bytes:
    spill = (4000, 100.0, 1.0, 90_000, 90_000, T0 + 86_400_000 + 10, True)  # first trade of the NEXT day: must be filtered out
    return zipped("m.csv", agg_csv([*rows, spill]))


def fake_download(payload: bytes | None):
    def dl(client, url, dest):
        if payload is None:
            return None
        dest.write_bytes(payload)
        return hashlib.sha256(payload).hexdigest(), "published"
    return dl


def test_investigate_matching_monthly_archive_would_restore(tmp_path, monkeypatch):
    rows = make_trades(); write_day(tmp_path, rows)
    monkeypatch.setattr(recover, "download", fake_download(monthly_zip(rows)))
    rep = recover.investigate(SYM, DAY, tmp_path)
    out = tmp_path / "recovered" / SYM / DAY.isoformat()
    assert rep["available"] and rep["identical_to_daily"] and rep["would_restore"] and rep["candidate_rows"] == len(rows)
    assert json.loads((out / "provenance.json").read_text())["status"].startswith("UNREVIEWED") and not (out / "month.parquet").exists()


def test_investigate_flags_differences_against_the_daily_file(tmp_path, monkeypatch):
    rows = make_trades(); write_day(tmp_path, rows)
    monkeypatch.setattr(recover, "download", fake_download(monthly_zip(rows[:-5])))
    rep = recover.investigate(SYM, DAY, tmp_path)
    assert not rep["identical_to_daily"] and rep["rows_only_in_daily"] == 5 and rep["rows_only_in_candidate"] == 0


def test_investigate_reports_unavailable_monthly_archive(tmp_path, monkeypatch):
    monkeypatch.setattr(recover, "download", fake_download(None))
    rep = recover.investigate(SYM, DAY, tmp_path)
    assert rep["available"] is False and rep["symbol"] == SYM and (tmp_path / "recovered" / SYM / DAY.isoformat() / "provenance.json").exists()


@pytest.mark.filterwarnings("ignore::RuntimeWarning")
@pytest.mark.parametrize("available", [True, False])
def test_recover_module_entry_point_prints_summary(tmp_path, monkeypatch, capsys, available):
    rows = make_trades()
    if available:
        write_day(tmp_path, rows)
    monkeypatch.setattr(ingest, "ROOT", tmp_path)  # the re-executed module binds these at import
    monkeypatch.setattr(ingest, "download", fake_download(monthly_zip(rows) if available else None))
    monkeypatch.setattr(sys, "argv", ["recover", SYM, DAY.isoformat()])
    runpy.run_module("app.history.recover", run_name="__main__")
    out = capsys.readouterr().out
    assert ("candidate_validation errors:" in out) is available and '"available": ' in out
