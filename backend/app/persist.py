"""Optional batched persistence of live aggTrades (enabled when DATABASE_URL is set).
Foundation for Phase 3 replay/historical footprint: stored events keep their original order (agg_id)."""
from __future__ import annotations

import asyncio
from collections import deque
from datetime import datetime, timezone
from pathlib import Path

import structlog

from app.config import settings
from app.core.footprint import Trade
from app.core.metrics import metrics

log = structlog.get_logger()
FLUSH_S, MAX_PENDING = 1.0, 200_000


class TradeWriter:
    def __init__(self) -> None:
        self.pending: deque[tuple] = deque(maxlen=MAX_PENDING)  # bounded: oldest rows drop (and are counted) under DB stall
        self.pool = None
        self.task: asyncio.Task | None = None
        self.written = 0

    def add(self, symbol: str, t: Trade) -> None:
        if len(self.pending) == MAX_PENDING:
            metrics.dropped += 1
        self.pending.append((symbol, t.agg_id, datetime.fromtimestamp(t.ts / 1000, timezone.utc), t.price, t.qty, t.buyer_is_maker))

    async def start(self) -> None:
        import asyncpg  # imported lazily: only needed when persistence is on
        self.pool = await asyncpg.create_pool(settings.database_url, min_size=1, max_size=3)
        async with self.pool.acquire() as c:
            await c.execute(Path(__file__).resolve().parent.parent.joinpath("migrations/001_init.sql").read_text())
        self.task = asyncio.create_task(self._loop())

    async def stop(self) -> None:
        if self.task:
            self.task.cancel()
            await asyncio.gather(self.task, return_exceptions=True)
        await self._flush()
        if self.pool:
            await self.pool.close()

    async def _flush(self) -> None:
        if not self.pending or not self.pool:
            return
        rows = [self.pending.popleft() for _ in range(len(self.pending))]
        try:
            await self.pool.executemany(
                "INSERT INTO agg_trades (symbol, agg_id, ts, price, qty, buyer_is_maker) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING", rows)
            self.written += len(rows)
        except Exception as e:
            log.error("persist_flush_failed", error=str(e), rows=len(rows))
            metrics.last_error = f"persist: {e}"
            self.pending.extendleft(reversed(rows))  # keep for retry (bounded by maxlen)

    async def _loop(self) -> None:
        while True:
            await asyncio.sleep(FLUSH_S)
            await self._flush()


writer: TradeWriter | None = TradeWriter() if settings.database_url else None
