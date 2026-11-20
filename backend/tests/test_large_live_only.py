"""Live-only large-trade feed: only WS executions are emitted; REST recovery after a reconnect is counted, never replayed."""
from app.config import settings
from app.core.engine import SymbolEngine

META = {"symbol": "BTCUSDT", "tick_size": 0.1, "price_precision": 1}
BIG = settings.large_trade_usd  # one trade at price 100 of qty BIG/100 is exactly large


def agg(i, usd=BIG, ts=1_000):
    return {"a": i, "T": ts + i, "p": "100", "q": str(usd / 100), "m": False}


class FakeRest:
    def __init__(self, page):
        self.page = page

    async def agg_trades(self, symbol, **kw):
        return self.page


async def test_ws_large_trade_is_emitted_once_and_marked_executed():
    eng = SymbolEngine(META, FakeRest([]))
    eng.ready = True
    eng.on_agg_trade(agg(1))
    eng.on_agg_trade(agg(1))  # duplicate aggId from the stream
    eng.on_agg_trade(agg(2, usd=BIG / 10))  # below threshold
    assert [e["id"] for e in eng.out_large] == [1]
    assert eng.out_large[0]["kind"] == "executed"


async def test_recovery_counts_missed_large_trades_but_never_emits_them():
    eng = SymbolEngine(META, FakeRest([agg(2), agg(3, usd=BIG / 10), agg(4)]))
    eng.ready = True
    eng.on_agg_trade(agg(1))
    eng.out_large.clear()
    missed = await eng.recover()
    assert missed == 2  # ids 2 and 4 were large
    assert eng.out_large == [], "REST-recovered trades must never reach the live feed"
    eng.on_agg_trade(agg(5))  # live again
    assert [e["id"] for e in eng.out_large] == [5]
