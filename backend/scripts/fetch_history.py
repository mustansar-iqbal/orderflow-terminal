"""Download more Binance USDT-M history into the local backtest store (only what is missing is fetched).
   .venv/bin/python scripts/fetch_history.py --symbols BTCUSDT ETHUSDT --intervals 5m 1m --days 730"""
import argparse
import asyncio
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.backtest.data import Fetcher, Store  # noqa: E402

CHUNK_MS = 30 * 86_400_000


async def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--symbols", nargs="+", default=["BTCUSDT"])
    ap.add_argument("--intervals", nargs="+", default=["5m"])
    ap.add_argument("--days", type=int, default=730)
    a = ap.parse_args()
    store = Store()
    f = Fetcher(store)
    end = int(time.time() * 1000)
    start = end - a.days * 86_400_000
    try:
        for sym in a.symbols:
            for itv in a.intervals:
                t0, added, cov = time.time(), 0, {}
                # chunked: Fetcher.ensure saves only after a whole range is downloaded, so a stop mid-way would lose everything
                for a0 in range(start, end, CHUNK_MS):
                    cov = await f.ensure(sym, itv, a0, min(a0 + CHUNK_MS, end))
                    added += cov["downloaded"]
                    print(f"{sym} {itv} ... {time.strftime('%Y-%m-%d', time.gmtime(a0 / 1000))} (+{added})", flush=True)
                cov = store.coverage(sym, itv, start, end)
                print(f"{sym} {itv}: +{added} candles, coverage {cov['coverage_pct']:.2f}%, missing {cov['missing']} ({time.time() - t0:.0f}s)", flush=True)
            fund = await f.ensure_funding(sym, start, end)
            print(f"{sym} funding: {fund['events']} events")
    finally:
        await f.close()


asyncio.run(main())
