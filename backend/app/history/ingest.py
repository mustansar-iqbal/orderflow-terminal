"""Download one archive day, verify its published SHA-256, stream-convert CSV -> zstd Parquet (atomic writes, bounded memory)."""
from __future__ import annotations

import hashlib
import os
import time
import zipfile
from dataclasses import dataclass
from datetime import date
from pathlib import Path

import httpx
import pyarrow as pa
import pyarrow.csv as pacsv
import pyarrow.parquet as pq

BASE = "https://data.binance.vision/data/futures/um/daily"
ROOT = Path(os.environ.get("HISTORY_DIR", Path(__file__).resolve().parents[3] / "data" / "history"))


@dataclass(frozen=True)
class Spec:
    url: str  # relative to BASE; {s}=symbol {d}=YYYY-MM-DD
    columns: dict[str, pa.DataType]  # CSV column order -> type; None-typed columns are dropped
    time_col: str


_F, _I = pa.float64(), pa.int64()
DATASETS: dict[str, Spec] = {
    "aggTrades": Spec("aggTrades/{s}/{s}-aggTrades-{d}.zip", {
        "agg_trade_id": _I, "price": _F, "quantity": _F, "first_trade_id": _I, "last_trade_id": _I,
        "transact_time": _I, "is_buyer_maker": pa.bool_()}, "transact_time"),
    "klines_1m": Spec("klines/{s}/1m/{s}-1m-{d}.zip", {
        "open_time": _I, "open": _F, "high": _F, "low": _F, "close": _F, "volume": _F, "close_time": _I,
        "quote_volume": _F, "count": _I, "taker_buy_volume": _F, "taker_buy_quote_volume": _F, "ignore": pa.string()}, "open_time"),
}


def parquet_path(dataset: str, symbol: str, day: date, root: Path = ROOT) -> Path:
    return root / "parquet" / dataset / symbol / f"{day.isoformat()}.parquet"


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


class ChecksumMismatch(RuntimeError):
    pass


def download(client: httpx.Client, url: str, dest: Path, retries: int = 4) -> tuple[str, str] | None:
    """Fetch `url` to `dest` and verify it against `url + '.CHECKSUM'`. Returns (sha256, published_sha256) or None if the archive has no such file (404).
    Raises ChecksumMismatch when the bytes do not match the published checksum — never keeps a corrupt file."""
    for attempt in range(retries):
        try:
            sum_r = client.get(url + ".CHECKSUM")
            if sum_r.status_code == 404:
                return None
            sum_r.raise_for_status()
            published = sum_r.text.split()[0].lower()
            h, part = hashlib.sha256(), dest.with_suffix(dest.suffix + ".part")
            dest.parent.mkdir(parents=True, exist_ok=True)
            with client.stream("GET", url) as r:
                if r.status_code == 404:
                    return None
                r.raise_for_status()
                with open(part, "wb") as f:
                    for chunk in r.iter_bytes(1 << 20):
                        h.update(chunk)
                        f.write(chunk)
            if h.hexdigest() != published:
                part.unlink(missing_ok=True)
                raise ChecksumMismatch(f"{url}: sha256 {h.hexdigest()} != published {published}")
            part.replace(dest)
            return h.hexdigest(), published
        except ChecksumMismatch:
            if attempt == retries - 1:
                raise
        except (httpx.HTTPError, OSError):
            if attempt == retries - 1:
                raise
        time.sleep(2 ** attempt)
    return None  # unreachable


def zip_to_parquet(zip_path: Path, spec: Spec, out: Path, row_group_rows: int = 1_000_000, level: int = 9) -> int:
    """Stream the single CSV inside `zip_path` into `out` (zstd). Returns row count. Written to a temp name and renamed, so a crash never leaves a partial file."""
    names = list(spec.columns)
    with zipfile.ZipFile(zip_path) as z:
        members = [m for m in z.namelist() if m.endswith(".csv")]
        if len(members) != 1:
            raise ValueError(f"{zip_path.name}: expected exactly 1 CSV, found {members}")
        with z.open(members[0]) as probe:
            has_header = probe.readline()[:1].isalpha()
        keep = [n for n in names if n != "ignore"]
        with z.open(members[0]) as f:
            reader = pacsv.open_csv(
                f, read_options=pacsv.ReadOptions(column_names=names, skip_rows=1 if has_header else 0, block_size=64 << 20),
                convert_options=pacsv.ConvertOptions(column_types=spec.columns, include_columns=keep))
            out.parent.mkdir(parents=True, exist_ok=True)
            tmp = out.with_suffix(".parquet.tmp")
            rows = 0
            with pq.ParquetWriter(tmp, reader.schema, compression="zstd", compression_level=level, write_statistics=True) as w:
                for batch in reader:
                    w.write_batch(batch, row_group_size=row_group_rows)
                    rows += batch.num_rows
    tmp.replace(out)
    return rows


def ingest_day(client: httpx.Client, dataset: str, symbol: str, day: date, root: Path = ROOT) -> dict:
    """Download + verify + convert one day. Returns a catalog entry (no validation yet).
    Never overwrites: refuses if the Parquet already exists. The source zip and its published .CHECKSUM are ALWAYS kept under raw/ for audit."""
    spec, d = DATASETS[dataset], day.isoformat()
    out = parquet_path(dataset, symbol, day, root)
    if out.exists():
        raise FileExistsError(f"{out} exists — refusing to overwrite validated data (needs explicit approval)")
    entry = {"dataset": dataset, "symbol": symbol, "date": d, "source": "data.binance.vision/futures/um/daily"}
    zip_path = root / "raw" / dataset / symbol / f"{d}.zip"
    zip_path.unlink(missing_ok=True)  # raw file is re-downloadable and unverified until the checksum passes
    got = download(client, f"{BASE}/{spec.url.format(s=symbol, d=d)}", zip_path)
    if got is None:
        return {**entry, "status": "missing_upstream", "ingested_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
    zip_path.with_suffix(".zip.CHECKSUM").write_text(f"{got[1]}  {BASE}/{spec.url.format(s=symbol, d=d)}\n")
    entry.update(zip_sha256=got[0], zip_bytes=zip_path.stat().st_size, checksum_verified=True)
    entry["rows"] = zip_to_parquet(zip_path, spec, out)
    entry.update(parquet_sha256=sha256_file(out), parquet_bytes=out.stat().st_size, pyarrow=pa.__version__, status="converted",
                 ingested_at=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()))
    return entry


def restore_raw(client: httpx.Client, dataset: str, symbol: str, day: date, expected_sha: str, root: Path = ROOT) -> str:
    """Re-download the source zip of an already-converted day (kept for audit) WITHOUT touching the Parquet, and compare it with the checksum
    recorded at ingestion. Returns 'ok' | 'source_drift' (upstream bytes changed since ingestion) | 'missing_upstream'."""
    spec, d = DATASETS[dataset], day.isoformat()
    zip_path = root / "raw" / dataset / symbol / f"{d}.zip"
    if zip_path.exists() and sha256_file(zip_path) == expected_sha:
        return "ok"
    got = download(client, f"{BASE}/{spec.url.format(s=symbol, d=d)}", zip_path)
    if got is None:
        return "missing_upstream"
    if got[0] != expected_sha:
        zip_path.replace(zip_path.with_suffix(".zip.drifted"))  # keep both versions for investigation
        return "source_drift"
    zip_path.with_suffix(".zip.CHECKSUM").write_text(f"{got[1]}  {BASE}/{spec.url.format(s=symbol, d=d)}\n")
    return "ok"
