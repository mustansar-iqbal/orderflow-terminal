"""Edge-case coverage for the small core modules: footprint, klineagg, liquidations, metrics, orderbook, sr_history."""
import pytest

from app.core.footprint import FootprintCandle, FootprintStore, Trade
from app.core.klineagg import LiveAgg
from app.core.liquidations import detect_clusters
from app.core.metrics import Metrics, RestHealth
from app.core.orderbook import BookState, OrderBook
from app.core.sr_history import atr, history_zones, touch_points

M = 60_000


# ---- footprint ----
def test_poc_level_is_none_for_empty_candle_and_busiest_level_otherwise():
    c = FootprintCandle(0)
    assert c.poc_level is None
    c.add(Trade(1, 0, 10.0, 1, False), 1)
    c.add(Trade(2, 0, 11.0, 5, True), 1)
    assert c.poc_level == 11


def test_merge_with_candle_that_has_no_trades_keeps_ohlc():
    c = FootprintCandle(0)
    c.add(Trade(1, 0, 10.0, 1, False), 1)
    c.merge(FootprintCandle(M))  # other.ohlc is None -> nothing to fold in
    assert c.ohlc == [10.0, 10.0, 10.0, 10.0] and c.trades == 1


def test_merge_into_candle_without_ohlc_copies_other_ohlc():
    other = FootprintCandle(0)
    other.add(Trade(1, 0, 10.0, 1, False), 1)
    c = FootprintCandle(0)
    c.merge(other)
    assert c.ohlc == other.ohlc and c.ohlc is not other.ohlc


def test_store_evicts_oldest_candle_beyond_max_candles():
    s = FootprintStore(tick=1, max_candles=2)
    for i in range(3):
        s.add(Trade(i + 1, i * M, 5.0, 1, False))
    assert sorted(s.candles) == [M, 2 * M]


# ---- klineagg ----
def test_live_agg_trims_to_keep_newest_rows():
    agg = LiveAgg(2, keep=2)
    for i in range(4):
        agg.update([i * 2 * M, 1, 1, 1, 1, 1], True)
    assert sorted(agg.rows) == [2 * 2 * M, 3 * 2 * M] and sorted(agg.closed) == sorted(agg.rows)


# ---- liquidations ----
def _liq(ts, price, usd, side="LONG"):
    return {"ts": ts, "price": price, "usd": usd, "side": side}


def test_detect_clusters_closes_group_after_time_window_and_keeps_both():
    evs = [_liq(i * 1000, 100.0, 50_000) for i in range(3)]
    evs += [_liq(60 * M + i * 1000, 100.0, 50_000, "SHORT") for i in range(3)]  # >15 min later -> separate cluster
    out = detect_clusters(evs)
    assert len(out) == 2 and [c["n"] for c in out] == [3, 3]
    assert out[0]["long"] == 150_000 and out[1]["short"] == 150_000


def test_detect_clusters_drops_small_groups():
    assert detect_clusters([_liq(0, 100.0, 1_000)] * 3) == []


# ---- metrics ----
def test_metrics_snapshot_empty_has_no_latency_percentiles():
    snap = Metrics().snapshot()
    assert snap["latency_processing_ms"] == {"p50": None, "p95": None}
    assert snap["reconnects"] == {"market": 0, "public": 0}


def test_metrics_snapshot_reports_latency_percentiles():
    m = Metrics()
    for net in range(1, 101):
        m.record_latency(1000, 1000 + net, 1000 + net + 2)
    snap = m.snapshot()
    assert snap["latency_exchange_to_backend_ms"] == {"p50": 51, "p95": 96}
    assert snap["latency_processing_ms"] == {"p50": 2, "p95": 2}


def test_rest_health_breaker_probe_cycle():
    class Err:
        kind, status, message = "upstream_restricted", 451, "restricted"

    h = RestHealth()
    assert h.status() == "unknown" and h.background_allowed()
    for _ in range(RestHealth.BREAKER_FAILURES):
        h.record_failure(Err())
    assert h.status() == "unavailable" and h.restricted_persistent()
    assert h.background_allowed(now_ms=10)          # first probe allowed
    assert not h.background_allowed(now_ms=11)      # then paused
    assert h.background_allowed(now_ms=10 + RestHealth.PROBE_EVERY_MS)
    assert h.background_allowed()                   # wall-clock default
    h.record_success()
    assert h.status() == "ok" and h.snapshot()["consecutive_failures"] == 0


# ---- orderbook ----
def _ev(U, u, pu, b=(), a=()):
    return {"U": U, "u": u, "pu": pu, "b": [list(map(str, x)) for x in b], "a": [list(map(str, x)) for x in a]}


def test_snapshot_with_discontinuous_buffer_resets_and_counts_resync():
    ob = OrderBook()
    ob.on_diff(_ev(98, 105, 97))
    ob.on_diff(_ev(107, 110, 106))  # pu != previous u -> hole
    assert not ob.load_snapshot({"lastUpdateId": 100, "bids": [["10", "1"]], "asks": [["11", "1"]]})
    assert ob.state is BookState.WAITING_SNAPSHOT and ob.resyncs == 1 and ob.bids == {}


def test_waiting_buffer_is_bounded_to_5000_newest_events():
    ob = OrderBook()
    for i in range(5001):
        ob.on_diff(_ev(i, i, i - 1))
    assert len(ob.buffer) == 5000 and ob.buffer[0]["u"] == 1


def test_stale_diff_counts_duplicate_and_gap_buffers_event_for_resync():
    ob = OrderBook()
    ob.load_snapshot({"lastUpdateId": 100, "bids": [["10", "1"]], "asks": [["11", "1"]]})
    assert ob.on_diff(_ev(90, 99, 89))
    assert ob.duplicates == 1
    assert not ob.on_diff(_ev(150, 160, 140))
    assert ob.gaps == 1 and ob.buffer[-1]["u"] == 160


def test_crossed_and_imbalance_edge_cases():
    ob = OrderBook()
    assert not ob.crossed() and ob.imbalance() is None
    ob.bids, ob.asks = {10.0: 3.0}, {10.0: 1.0}
    assert ob.crossed() and ob.imbalance() == pytest.approx(0.5)


# ---- sr_history ----
def _flat(i, o=100, h=100.05, lo=99.95, c=100):
    return [i * M, o, h, lo, c, 1, 0.5]


def test_atr_is_zero_without_enough_candles():
    assert atr([_flat(0)]) == 0.0


def test_zero_range_candles_produce_no_rejection_points_and_no_zones():
    kl = [[i * M, 100, 100, 100, 100, 1, 0] for i in range(20)]
    assert touch_points(kl) == [] and history_zones(kl) == []


def test_consolidation_edges_and_breakout_retest_are_detected():
    kl = [_flat(i) for i in range(14)]
    kl.append(_flat(14, o=100, h=110, lo=100, c=110))   # close beyond the zone -> broke
    kl.append(_flat(15, o=105, h=106, lo=100, c=100))   # wick back into the zone, close inside -> retest
    kl += [_flat(16 + i) for i in range(4)]
    kinds = {k for _, k, _ in touch_points(kl)}
    assert {"CH", "CL", "RH", "RL"} <= kinds
    zones = history_zones(kl)
    assert zones and any(z["retests"] >= 1 and z["consolidations"] >= 2 for z in zones)
    assert [z["center"] for z in zones] == sorted(z["center"] for z in zones)


def test_too_few_candles_returns_no_zones():
    assert history_zones([_flat(i) for i in range(3)]) == []
