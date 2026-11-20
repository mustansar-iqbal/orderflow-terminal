"""Book resync must recover on its own: after a reconnect reset, and after snapshot fetch failures (never 'synchronising…' forever)."""
import asyncio

from app.core.engine import SymbolEngine
from app.core.orderbook import BookState

META = {"symbol": "BTCUSDT", "tick_size": 0.1, "price_precision": 1}
SNAP = {"lastUpdateId": 100, "bids": [["10", "1"]], "asks": [["11", "1"]]}


def ev(U, u, pu):
    return {"U": U, "u": u, "pu": pu, "b": [], "a": []}


class FakeRest:
    def __init__(self, fail_first=0):
        self.calls, self.fail_first = 0, fail_first

    async def depth(self, symbol, limit=1000):
        self.calls += 1
        if self.calls <= self.fail_first:
            raise RuntimeError("HTTP 429")
        return SNAP


async def wait_synced(eng, timeout=3.0):
    for _ in range(int(timeout / 0.02)):
        if eng.book.state is BookState.SYNCED:
            return True
        await asyncio.sleep(0.02)
    return False


async def test_resync_after_reconnect_reset(monkeypatch):
    eng = SymbolEngine(META, FakeRest())
    eng.on_depth(ev(98, 105, 97))
    assert await wait_synced(eng)
    eng.book.reset()  # what hub does on a public-stream reconnect
    eng.on_depth(ev(106, 110, 105))  # old code: _book_task is done but not None -> never restarts
    assert await wait_synced(eng), "book stuck waiting for snapshot after reconnect"


async def test_snapshot_failures_are_retried_not_abandoned(monkeypatch):
    monkeypatch.setattr("app.core.engine.BOOK_RETRY_MIN_S", 0.01)
    rest = FakeRest(fail_first=7)  # old code gave up after 5 attempts
    eng = SymbolEngine(META, rest)
    eng.on_depth(ev(98, 105, 97))
    assert await wait_synced(eng)
    assert rest.calls == 8 and eng.book_error == ""


async def test_error_is_exposed_while_failing(monkeypatch):
    monkeypatch.setattr("app.core.engine.BOOK_RETRY_MIN_S", 0.01)
    eng = SymbolEngine(META, FakeRest(fail_first=10**6))
    eng.on_depth(ev(98, 105, 97))
    await asyncio.sleep(0.2)
    assert eng.book.state is BookState.WAITING_SNAPSHOT and "429" in eng.book_error
    eng._book_task.cancel()
