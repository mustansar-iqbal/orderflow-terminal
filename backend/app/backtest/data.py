"""Historical OHLCV + funding store (SQLite, stdlib) and Binance USDT-M fetcher.

Rules: only real exchange candles are stored; holes are REPORTED (coverage()), never filled. A (symbol, interval, range) is recorded as
"fetched" so a hole the exchange itself has (maintenance) is not re-downloaded on every run; `refresh=True` re-fetches the range.
Only CLOSED candles are stored (end is clamped to the last fully closed bar).
"""
from __future__ import annotations

import asyncio
import sqlite3
import time
from pathlib import Path
from typing import Callable

import httpx
import structlog

from app.binance.rest import classify_status, parse_klines
from app.config import settings

from .types import TF_MS, Candle

log = structlog.get_logger()
DB_PATH = Path(__file__).resolve().parents[2] / "data" / "backtest.db"  # gitignored (/backend/data/)
KLINE_LIMIT = 1500
FUNDING_LIMIT = 1000
MIN_REQUEST_GAP_S = 0.25  # ~4 req/s, kline weight 5-10 per call -> far below Binance 2400 weight/min
SCHEMA = """
CREATE TABLE IF NOT EXISTS candles(symbol TEXT, interval TEXT, t INTEGER, o REAL, h REAL, l REAL, c REAL, v REAL, PRIMARY KEY(symbol, interval, t)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS fetched(symbol TEXT, interval TEXT, start INTEGER, end INTEGER, at INTEGER, rows INTEGER, rejected INTEGER);
CREATE TABLE IF NOT EXISTS funding(symbol TEXT, t INTEGER, rate REAL, PRIMARY KEY(symbol, t)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS funding_fetched(symbol TEXT, start INTEGER, end INTEGER);
CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, created INTEGER, name TEXT, strategy TEXT, config TEXT, result TEXT);
"""


def connect(path: Path | str = DB_PATH) -> sqlite3.Connection:
    if path != ":memory:":
        Path(path).parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(str(path), check_same_thread=False)
    db.executescript(SCHEMA)
    return db


def closed_edge(interval: str, now_ms: int | None = None) -> int:
    """Open time of the first candle that is NOT yet closed."""
    tf = TF_MS[interval]
    n = int(time.time() * 1000) if now_ms is None else now_ms
    return n - n % tf


def validate_candles(rows: list[Candle], tf: int) -> list[str]:
    """OHLCV integrity problems in an ordered list (empty = clean). Used on load as a second line of defence after parse_klines."""
    bad, prev = [], None
    for r in rows:
        if r.t % tf:
            bad.append(f"{r.t}: not aligned to {tf}ms")
        if prev is not None and r.t <= prev:
            bad.append(f"{r.t}: not increasing")
        if not (min(r.o, r.h, r.l, r.c) > 0 and r.h >= max(r.o, r.c, r.l) and r.l <= min(r.o, r.c, r.h) and r.v >= 0):
            bad.append(f"{r.t}: invalid OHLCV")
        prev = r.t
    return bad


class Store:
    def __init__(self, db: sqlite3.Connection | None = None):
        self.db = db or connect()

    def load(self, symbol: str, interval: str, start: int, end: int) -> list[Candle]:
        cur = self.db.execute("SELECT t,o,h,l,c,v FROM candles WHERE symbol=? AND interval=? AND t>=? AND t<? ORDER BY t", (symbol, interval, start, end))
        return [Candle(*r) for r in cur]

    def save(self, symbol: str, interval: str, rows: list[list]) -> int:
        with self.db:
            cur = self.db.executemany("INSERT OR IGNORE INTO candles VALUES(?,?,?,?,?,?,?,?)", [(symbol, interval, *r[:6]) for r in rows])
        return cur.rowcount

    def fetched_ranges(self, symbol: str, interval: str) -> list[tuple[int, int]]:
        rs = sorted(self.db.execute("SELECT start,end FROM fetched WHERE symbol=? AND interval=?", (symbol, interval)).fetchall())
        out: list[list[int]] = []
        for a, b in rs:
            if out and a <= out[-1][1]:
                out[-1][1] = max(out[-1][1], b)
            else:
                out.append([a, b])
        return [(a, b) for a, b in out]

    def to_fetch(self, symbol: str, interval: str, start: int, end: int, refresh: bool) -> list[tuple[int, int]]:
        """Sub-ranges of [start,end) not yet downloaded (whole range when `refresh`)."""
        if refresh:
            return [(start, end)] if end > start else []
        gaps, cur = [], start
        for a, b in self.fetched_ranges(symbol, interval):
            if b <= cur:
                continue
            if a >= end:
                break
            if a > cur:
                gaps.append((cur, a))
            cur = max(cur, b)
        if cur < end:
            gaps.append((cur, end))
        return gaps

    def coverage(self, symbol: str, interval: str, start: int, end: int) -> dict:
        """Honest coverage of [start,end): expected vs present candles and the exact missing runs."""
        tf = TF_MS[interval]
        end = min(end, closed_edge(interval))
        have = [r.t for r in self.load(symbol, interval, start, end)]
        first = start + (-start % tf)
        expected = max(0, (end - first + tf - 1) // tf)
        present, runs = set(have), []
        for t in range(first, end, tf):  # bounded: 90d of 1m = 129,600 iterations
            if t in present:
                continue
            if runs and runs[-1][1] == t - tf:
                runs[-1][1] = t
            else:
                runs.append([t, t])
        return {"symbol": symbol, "interval": interval, "start": first, "end": end, "expected": expected, "present": len(have),
                "missing": expected - len(have), "coverage_pct": round(100 * len(have) / expected, 3) if expected else 0.0,
                "missing_ranges": [{"from": a, "to": b, "candles": (b - a) // tf + 1} for a, b in runs[:200]], "missing_ranges_total": len(runs)}

    def load_funding(self, symbol: str, start: int, end: int) -> list[tuple[int, float]]:
        return list(self.db.execute("SELECT t,rate FROM funding WHERE symbol=? AND t>=? AND t<? ORDER BY t", (symbol, start, end)))


class Fetcher:
    """Paginated, rate-limit-aware Binance Futures downloader. Public endpoints, no keys."""

    def __init__(self, store: Store, http: httpx.AsyncClient | None = None):
        self.store = store
        self.http = http or httpx.AsyncClient(base_url=settings.fapi_url, timeout=20)
        self._last = 0.0

    async def close(self) -> None:
        await self.http.aclose()

    async def _get(self, path: str, **params) -> list:
        for attempt in range(5):
            wait = MIN_REQUEST_GAP_S - (time.monotonic() - self._last)
            if wait > 0:
                await asyncio.sleep(wait)
            self._last = time.monotonic()
            try:
                r = await self.http.get(path, params=params)
            except httpx.TransportError as e:
                if attempt == 4:
                    raise RuntimeError(f"Binance unreachable: {type(e).__name__}") from e
                await asyncio.sleep(2 ** attempt)
                continue
            if r.status_code in (418, 429):
                w = min(float(r.headers.get("Retry-After", 5)), 60)
                log.warning("bt_rate_limited", path=path, retry_in_s=w)
                await asyncio.sleep(w)
                continue
            if r.status_code >= 400:
                raise RuntimeError(classify_status(r).message)  # 451 etc.: never retried
            return r.json()
        raise RuntimeError("Binance rate limit: gave up after retries")

    async def klines(self, symbol: str, interval: str, start: int, end: int, on_page: Callable[[int], None] | None = None) -> tuple[list[list], int]:
        """Real candles with open time in [start,end). Returns (rows, rejected_count)."""
        tf, rows, cursor, rejected = TF_MS[interval], [], start, 0
        while cursor < end:
            raw = await self._get("/fapi/v1/klines", symbol=symbol, interval=interval, startTime=cursor, endTime=end - 1, limit=KLINE_LIMIT)
            if not raw:
                break
            ok = parse_klines(raw, tf)
            rejected += len({k[0] for k in raw}) - len(ok)  # invalid rows dropped by parse_klines (duplicates are merged silently)
            rows += [r for r in ok if start <= r[0] < end]
            cursor = int(raw[-1][0]) + tf
            if on_page:
                on_page(cursor)
            if len(raw) < KLINE_LIMIT:
                break
        return rows, rejected

    async def ensure(self, symbol: str, interval: str, start: int, end: int, refresh: bool = False,
                     on_page: Callable[[int], None] | None = None) -> dict:
        """Make [start,end) available locally; downloads only what is not cached. Returns the coverage report."""
        if interval not in TF_MS:
            raise ValueError(f"unsupported interval {interval}")
        tf = TF_MS[interval]
        start, end = start - start % tf, min(end, closed_edge(interval))
        added = rejected = 0
        for a, b in self.store.to_fetch(symbol, interval, start, end, refresh):
            rows, rej = await self.klines(symbol, interval, a, b, on_page)
            self.store.save(symbol, interval, rows)
            if refresh and rows:  # exchange data wins on an explicit refresh
                with self.store.db:
                    self.store.db.executemany("UPDATE candles SET o=?,h=?,l=?,c=?,v=? WHERE symbol=? AND interval=? AND t=?",
                                              [(*r[1:6], symbol, interval, r[0]) for r in rows])
            with self.store.db:
                self.store.db.execute("INSERT INTO fetched VALUES(?,?,?,?,?,?,?)", (symbol, interval, a, b, int(time.time()), len(rows), rej))
            added, rejected = added + len(rows), rejected + rej
        cov = self.store.coverage(symbol, interval, start, end)
        cov.update(downloaded=added, rejected=rejected)
        bad = validate_candles(self.store.load(symbol, interval, start, end), tf)
        cov["integrity_errors"] = bad[:20]
        return cov

    async def ensure_funding(self, symbol: str, start: int, end: int) -> dict:
        """Funding rates (every 8h on most symbols). Missing history is reported, not assumed zero."""
        end = min(end, int(time.time() * 1000))
        cursor, n = start, 0
        have = self.store.db.execute("SELECT COUNT(*) FROM funding_fetched WHERE symbol=? AND start<=? AND end>=?", (symbol, start, end)).fetchone()[0]
        if not have:
            while cursor < end:
                raw = await self._get("/fapi/v1/fundingRate", symbol=symbol, startTime=cursor, endTime=end, limit=FUNDING_LIMIT)
                if not raw:
                    break
                with self.store.db:
                    self.store.db.executemany("INSERT OR IGNORE INTO funding VALUES(?,?,?)", [(symbol, int(x["fundingTime"]), float(x["fundingRate"])) for x in raw])
                n += len(raw)
                cursor = int(raw[-1]["fundingTime"]) + 1
                if len(raw) < FUNDING_LIMIT:
                    break
            with self.store.db:
                self.store.db.execute("INSERT INTO funding_fetched VALUES(?,?,?)", (symbol, start, end))
        rows = self.store.load_funding(symbol, start, end)
        return {"events": len(rows), "downloaded": n, "available": bool(rows)}
