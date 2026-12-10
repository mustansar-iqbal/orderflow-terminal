"""SymbolEngine branch coverage: feeds, buffers, backfill paging, recovery, depth sync, tape stats, S/R refresh + tick (fakes only)."""
import time

import pytest

from app import persist
from app.core.engine import SymbolEngine
from app.core.footprint import Trade
from app.core.metrics import metrics
from app.core.orderbook import BookState

META = {"symbol": "BTCUSDT", "tick_size": 0.1, "price_precision": 1}
SNAP = {"lastUpdateId": 100, "bids": [["99.9", "5"], ["99.8", "5"]], "asks": [["100.1", "5"], ["100.2", "5"]]}
NOW = 1_800_000_000_000


@pytest.fixture(autouse=True)
def restore_metrics():
    saved = metrics.dropped, metrics.duplicates, metrics.last_error
    yield
    metrics.dropped, metrics.duplicates, metrics.last_error = saved


def agg(i, price="100.0", qty="1", m=False, ts=None):
    return {"a": i, "T": NOW + i if ts is None else ts, "E": NOW, "p": price, "q": qty, "m": m}


class PagedRest:
    """agg_trades: first call (no fromId) returns the newest trade; paged calls come from `pages` keyed by fromId."""

    def __init__(self, pages=None, newest=5, klines=None, fail_klines=False):
        self.pages, self.newest, self._klines, self.fail_klines, self.calls = pages or {}, newest, klines or [], fail_klines, []

    async def agg_trades(self, symbol, **kw):
        self.calls.append(kw)
        if "fromId" not in kw:
            return [agg(self.newest)]
        return self.pages.get(kw["fromId"], [])

    async def klines(self, symbol, interval, count):
        if self.fail_klines:
            raise RuntimeError("klines down")
        return self._klines


# ---- price pipeline ----
def test_book_ticker_and_mark_streams_update_state_and_stage_counters():
    eng = SymbolEngine(META, None)
    eng.on_book_ticker({"b": "99.9", "B": "3", "a": "100.1", "A": "4", "T": 7, "E": 8}, recv_ms=10)
    eng.on_book_ticker({"b": "99.9", "B": "3", "a": "100.1", "A": "4", "E": 9}, recv_ms=11)  # no T -> falls back to E
    assert eng.bbo == {"bid": 99.9, "bid_qty": 3.0, "ask": 100.1, "ask_qty": 4.0, "ts": 9}
    assert eng.stages["bookTicker"] == {"exch_ms": 9, "recv_ms": 11, "count": 2}
    eng.on_mark({"p": "100.0", "i": "99.5", "r": "0.0001", "T": 5, "E": 6}, recv_ms=12)
    assert eng.mark == {"mark": 100.0, "index": 99.5, "funding": 0.0001, "next_funding": 5, "ts": 6}
    pb = eng.price_block()
    assert pb["mark"] is eng.mark and pb["bbo"] is eng.bbo and pb["precision"] == 1 and pb["source"] == "aggTrade"


# ---- trades ----
def test_trade_buffer_is_bounded_and_counts_drops():
    eng = SymbolEngine(META, None)
    eng._buf = [Trade(i, NOW, 100.0, 1, False) for i in range(1, 200_001)]
    before = metrics.dropped
    eng.on_agg_trade(agg(500_000), recv_ms=1)
    assert len(eng._buf) == 200_000 and eng._buf[0].agg_id == 2 and metrics.dropped == before + 1


def test_live_trade_is_persisted_when_a_writer_is_configured(monkeypatch):
    rows = []
    monkeypatch.setattr(persist, "writer", type("W", (), {"add": lambda self, sym, t: rows.append((sym, t.agg_id))})())
    eng = SymbolEngine(META, None)
    eng.ready = True
    eng.on_agg_trade(agg(1))  # recv_ms defaults to the wall clock
    eng.on_agg_trade(agg(1))  # duplicate id: not persisted twice
    assert rows == [("BTCUSDT", 1)]


def test_large_trade_is_emitted_as_executed_with_side():
    eng = SymbolEngine(META, None)
    eng.ready = True
    eng.on_agg_trade(agg(1, price="100000", qty="3", m=True), recv_ms=1)  # 300k USD sell
    assert eng.out_large == [{"id": 1, "ts": NOW + 1, "price": 100000.0, "qty": 3.0, "side": "sell", "usd": 300000, "kind": "executed"}]
    assert eng.out_trades[0][:4] == [1, NOW + 1, 100000.0, 3.0] and eng.zones is not None


# ---- backfill / recovery ----
async def test_backfill_pages_forward_past_a_full_page_and_ignores_duplicate_history(monkeypatch):
    monkeypatch.setattr("app.core.engine.settings.footprint_backfill_trades", 2000)
    full = [agg(i) for i in range(1, 1001)]
    rest = PagedRest(newest=2500, pages={500: full, 1001: [agg(1001), agg(1001)]})  # 2nd page repeats an id -> duplicate ignored
    eng = SymbolEngine(META, rest)
    await eng.backfill()
    assert [c.get("fromId") for c in rest.calls] == [None, 500, 1001] and eng.store.last_agg_id == 1001
    assert eng.backfill_ok is True and eng.ready and eng.store.duplicates == 1


async def test_drain_buffer_applies_only_ids_newer_than_backfilled_history():
    rest = PagedRest(newest=5, pages={0: [agg(i) for i in range(1, 6)]})
    eng = SymbolEngine(META, rest)
    for i in (7, 4, 6):  # arrives out of order during backfill; 4 overlaps REST history
        eng.on_agg_trade(agg(i), recv_ms=1)
    await eng.backfill()
    assert eng.store.last_agg_id == 7 and eng.store.gaps == 0 and eng.store.duplicates == 0  # 4 skipped, 6 then 7 applied in order


async def test_recover_is_a_noop_before_ready():
    eng = SymbolEngine(META, PagedRest())
    assert await eng.recover() == 0 and eng.recovery_ok is None


async def test_recover_without_any_loaded_trade_marks_ok_without_paging():
    rest = PagedRest()
    eng = SymbolEngine(META, rest)
    eng.ready = True
    assert await eng.recover() == 0 and eng.recovery_ok is True and rest.calls == []


async def test_recover_counts_large_trades_hidden_by_the_outage():
    rest = PagedRest(pages={6: [agg(6, price="100000", qty="3"), agg(7)]})
    eng = SymbolEngine(META, rest)
    eng.ready = True
    eng.on_agg_trade(agg(5), recv_ms=1)
    assert await eng.recover() == 1 and eng.recovery_ok is True and eng.store.last_agg_id == 7
    assert eng.out_large == []  # recovered trades feed the footprint, never the live large-trade feed


# ---- order book ----
def test_on_depth_when_synced_does_not_restart_a_sync():
    eng = SymbolEngine(META, None)
    eng.book.load_snapshot(SNAP)
    eng.on_depth({"U": 101, "u": 101, "pu": 100, "b": [["99.9", "6"]], "a": []})
    assert eng._book_task is None and eng.book_dirty and eng.book.bids[99.9] == 6.0


async def test_sync_book_returns_immediately_when_already_synced():
    class NoRest:
        async def depth(self, *a, **k):
            raise AssertionError("must not fetch")

    eng = SymbolEngine(META, NoRest())
    eng.book.load_snapshot(SNAP)
    await eng._sync_book()
    assert eng.book.state is BookState.SYNCED


async def test_sync_book_flags_snapshot_race_then_retries(monkeypatch):
    monkeypatch.setattr("app.core.engine.BOOK_RETRY_MIN_S", 0.001)
    seen = []

    class RaceRest:
        calls = 0

        async def depth(self, symbol, limit=1000):
            RaceRest.calls += 1
            seen.append((eng.book_error_kind, eng.book_failures))
            return {"lastUpdateId": 50 if RaceRest.calls == 1 else 100, "bids": [["99.9", "1"]], "asks": [["100.1", "1"]]}

    eng = SymbolEngine(META, RaceRest())
    eng.book.buffer = [{"U": 60, "u": 70, "pu": 59, "b": [], "a": []}]  # first diff starts after snapshot id 50 -> snapshot too old
    await eng._sync_book()
    assert seen == [("", 0), ("snapshot_race", 1)]
    assert eng.book.state is BookState.SYNCED and eng.book_error_kind == "" and eng.book_failures == 0


def test_book_msg_requires_synced_state_and_both_sides():
    eng = SymbolEngine(META, None)
    assert eng.book_msg() is None
    eng.book.load_snapshot({"lastUpdateId": 1, "bids": [["99.9", "1"]], "asks": []})
    assert eng.book.state is BookState.SYNCED and eng.book_msg() is None  # one-sided book is never served
    eng.book.load_snapshot(SNAP)
    m = eng.book_msg()
    assert m["spread"] == 0.2 and m["bids"][0] == [99.9, 5.0] and m["asks"][0] == [100.1, 5.0] and m["tick"] == 0.1 and m["imbalance"] == 0


# ---- tape ----
def test_tape_stats_windows_deltas_and_acceleration():
    eng = SymbolEngine(META, None)
    now = int(time.time() * 1000)
    eng._tape.extend([(now - 70_000, 9.0, True),   # older than 60 s: dropped
                      (now - 30_000, 9.0, True),   # inside 60 s but outside the 5 s window
                      (now - 1_000, 3.0, True), (now - 500, 1.0, False)])
    s = eng.tape_stats()
    assert len(eng._tape) == 3 and s["window_s"] == 5.0
    assert s["trades_per_s"] == pytest.approx(0.4) and s["vol_per_s"] == pytest.approx(0.8)
    assert s["buy_per_s"] == pytest.approx(0.6) and s["sell_per_s"] == pytest.approx(0.2)
    assert s["delta_per_s"] == pytest.approx(0.4) and s["delta_accel"] == pytest.approx(0.4)
    assert eng.tape_stats()["delta_accel"] == pytest.approx(0.0)  # same window again: no change in rate


# ---- S/R refresh ----
async def test_refresh_history_sets_zones_from_closed_candles_only():
    eng = SymbolEngine(META, PagedRest(klines=[[0, 1, 1, 1, 1, 1, 0]] * 3))
    await eng.refresh_history()  # zones engine not created yet: nothing to set, no error
    assert eng.zones is None
    eng.ready = True
    eng.on_agg_trade(agg(1), recv_ms=1)
    assert eng.zones.hist is None
    await eng.refresh_history()
    assert eng.zones.hist == [] and eng.zones.hist_ms > 0  # too few candles -> loaded, but empty (not "unavailable")


async def test_refresh_history_failure_leaves_history_unavailable():
    eng = SymbolEngine(META, PagedRest(fail_klines=True))
    eng.ready = True
    eng.on_agg_trade(agg(1), recv_ms=1)
    await eng.refresh_history()
    assert eng.zones.hist is None


def test_refresh_profile_needs_zones_and_coverage_then_aggregates_levels():
    eng = SymbolEngine(META, None)
    eng.refresh_profile(NOW)  # no zones
    eng.ready = True
    eng.on_agg_trade(agg(1, ts=NOW), recv_ms=1)
    eng.on_agg_trade(agg(2, ts=NOW + 61_000, m=True, qty="2"), recv_ms=1)
    eng.store.coverage_start_ms = None
    eng.refresh_profile(NOW + 120_000)  # zones exist but no coverage recorded
    assert eng.zones.profile is None
    eng.store.coverage_start_ms = NOW
    eng.refresh_profile(NOW + 10 * 3_600_000)
    assert sum(eng.zones.profile.values()) == pytest.approx(3.0) and eng.zones.profile_cov_ms == 4 * 3_600_000  # capped at 4 h


# ---- sr_tick ----
def test_sr_tick_waits_for_zone_engine_and_a_trade_price():
    eng = SymbolEngine(META, None)
    assert eng.sr_tick(NOW, [], True) is None
    eng.zones = object()
    assert eng.sr_tick(NOW, [], True) is None  # still no price


def _live_engine(trades=120):
    eng = SymbolEngine(META, None)
    eng.ready = True
    for i in range(1, trades + 1):
        eng.on_agg_trade(agg(i, ts=NOW - 1000 + i), recv_ms=1)
    return eng


def test_sr_tick_reports_every_feed_healthy_when_book_trades_and_liq_are_fresh():
    eng = _live_engine()
    eng.book.load_snapshot(SNAP)
    now = eng.book.last_update_ms
    eng.last_trade_ms = now - 1000
    liq = [{"symbol": "BTCUSDT", "ts": now - 1000, "price": 100.0, "usd": 1000, "side": "LONG"},
           {"symbol": "ETHUSDT", "ts": now - 1000, "price": 100.0, "usd": 1000, "side": "LONG"},        # other symbol
           {"symbol": "BTCUSDT", "ts": now - 5 * 3_600_000, "price": 100.0, "usd": 1000, "side": "LONG"}]  # older than 4 h
    msg = eng.sr_tick(now, liq, liq_up=True)
    assert msg["type"] == "zones" and msg["symbol"] == "BTCUSDT" and msg["price"] == 100.0
    assert [msg["sources"][k]["available"] for k in ("book", "trades", "liq")] == [True, True, True]
    assert eng.zones.book.mid == pytest.approx(100.0) and eng.zones.flow.trail[-1] == (now, 100.0)


def test_sr_tick_marks_book_and_trades_unavailable_when_stale_or_thin():
    eng = _live_engine(trades=10)  # < 100 trades seen
    msg = eng.sr_tick(NOW + 10 * 60_000, [], liq_up=False)  # book never synced, last trade 10 min old
    assert [msg["sources"][k]["available"] for k in ("book", "trades", "liq")] == [False, False, False]
    assert msg["sources"]["book"]["reason"] == "book not synced / stale" and msg["sources"]["trades"]["reason"] == "no recent trades"
    assert msg["sources"]["liq"]["reason"] == "forceOrder stream down"


def test_sr_tick_ignores_a_synced_book_whose_last_update_is_stale():
    eng = _live_engine()
    eng.book.load_snapshot(SNAP)
    now = eng.book.last_update_ms + 20_000  # > 15 s since the last diff
    eng.last_trade_ms = now
    msg = eng.sr_tick(now, [], liq_up=True)
    assert not msg["sources"]["book"]["available"] and eng.zones.book.last_ms == 0
