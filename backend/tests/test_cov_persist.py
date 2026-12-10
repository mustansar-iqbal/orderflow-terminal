"""TradeWriter persistence with a fake asyncpg pool (no database, no network)."""
import asyncio
import sys
from types import SimpleNamespace

import pytest

from app import persist
from app.core.footprint import Trade
from app.core.metrics import metrics
from app.persist import TradeWriter


class FakeConn:
    def __init__(self):
        self.executed = []

    async def execute(self, sql):
        self.executed.append(sql)


class FakePool:
    def __init__(self, fail_times=0):
        self.conn, self.batches, self.closed, self.fail_times = FakeConn(), [], False, fail_times

    def acquire(self):
        conn = self.conn

        class CM:
            async def __aenter__(_self):
                return conn

            async def __aexit__(_self, *a):
                return False
        return CM()

    async def executemany(self, sql, rows):
        if self.fail_times:
            self.fail_times -= 1
            raise ConnectionError("db down")
        self.batches.append((sql, list(rows)))

    async def close(self):
        self.closed = True


@pytest.fixture
def saved_metrics():
    dropped, err = metrics.dropped, metrics.last_error
    yield
    metrics.dropped, metrics.last_error = dropped, err


def _trade(i):
    return Trade(i, 1_700_000_000_000 + i, 100.5, 2.0, bool(i % 2))


def test_add_queues_row_with_utc_timestamp():
    w = TradeWriter()
    w.add("BTCUSDT", _trade(1))
    sym, agg_id, ts, price, qty, maker = w.pending[0]
    assert (sym, agg_id, price, qty, maker) == ("BTCUSDT", 1, 100.5, 2.0, True)
    assert ts.tzinfo is not None and int(ts.timestamp() * 1000) == 1_700_000_000_001


def test_add_counts_a_drop_when_the_bounded_queue_is_full(monkeypatch, saved_metrics):
    monkeypatch.setattr(persist, "MAX_PENDING", 2)
    w = TradeWriter()
    w.pending = type(w.pending)(maxlen=2)
    before = metrics.dropped
    for i in (1, 2, 3):
        w.add("BTCUSDT", _trade(i))
    assert metrics.dropped == before + 1 and [r[1] for r in w.pending] == [2, 3]


async def test_start_creates_pool_runs_migration_and_flushes_in_background(monkeypatch):
    pool, created = FakePool(), {}

    async def create_pool(url, **kw):
        created.update(url=url, **kw)
        return pool

    monkeypatch.setitem(sys.modules, "asyncpg", SimpleNamespace(create_pool=create_pool))
    monkeypatch.setattr(persist, "FLUSH_S", 0.01)
    monkeypatch.setattr(persist.settings, "database_url", "postgresql://fake/db")
    w = TradeWriter()
    await w.start()
    assert created == {"url": "postgresql://fake/db", "min_size": 1, "max_size": 3}
    assert "agg_trades" in pool.conn.executed[0]
    w.add("BTCUSDT", _trade(1))
    for _ in range(100):
        if w.written:
            break
        await asyncio.sleep(0.01)
    assert w.written == 1 and not w.pending and "ON CONFLICT DO NOTHING" in pool.batches[0][0]
    await w.stop()
    assert pool.closed and w.task.done()


async def test_stop_flushes_remaining_rows_before_closing_pool():
    w = TradeWriter()
    w.pool = FakePool()
    w.add("BTCUSDT", _trade(1))
    w.add("BTCUSDT", _trade(2))
    await w.stop()  # never started: no task to cancel
    assert w.written == 2 and w.pool.closed


async def test_stop_without_pool_is_safe():
    w = TradeWriter()
    w.add("BTCUSDT", _trade(1))
    await w.stop()
    assert len(w.pending) == 1  # nowhere to write: rows are kept, not lost


async def test_flush_is_a_noop_without_rows_or_pool():
    w = TradeWriter()
    w.pool = FakePool()
    await w._flush()
    assert w.pool.batches == []


async def test_failed_flush_requeues_rows_in_original_order_and_records_error(saved_metrics):
    w = TradeWriter()
    w.pool = FakePool(fail_times=1)
    for i in (1, 2, 3):
        w.add("BTCUSDT", _trade(i))
    await w._flush()
    assert [r[1] for r in w.pending] == [1, 2, 3] and w.written == 0 and metrics.last_error == "persist: db down"
    await w._flush()  # retry succeeds
    assert w.written == 3 and not w.pending and [r[1] for r in w.pool.batches[0][1]] == [1, 2, 3]
