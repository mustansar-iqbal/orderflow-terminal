"""Branch coverage for the confluence engine: empty/out-of-range book samples, outages, history/liq sources, registry anchors."""
import pytest

from app.core.confluence import BookLiquidity, TradeFlow, ZoneEngine, ZoneRegistry

HEALTH = {"book": (True, "ok"), "trades": (True, "ok"), "liq": (True, "ok")}
ALL_DOWN = {"book": (False, "stale"), "trades": (False, "stale"), "liq": (False, "stale")}


def test_book_sample_ignores_empty_sides_and_out_of_range_levels():
    b = BookLiquidity(1.0, range_pct=1.0)
    b.sample([], [[100.5, 1.0]], now=1)
    assert b.state == {} and b.last_ms == 0  # nothing sampled, nothing tracked
    b.sample([[99.5, 1.0], [50.0, 10.0]], [[100.5, 1.0], [150.0, 10.0]], now=2)  # +-50% levels are outside range_pct
    assert sorted(b.state) == [("ask", 100), ("bid", 99)] and b.last_ms == 2


def test_book_vanished_non_wall_level_records_no_pull_and_threshold_floor():
    b = BookLiquidity(1.0, min_wall_usd=1_000_000)
    b.sample([[99.5, 1.0]], [[100.5, 1.0]], now=1)
    b.sample([[98.5, 1.0]], [[100.5, 1.0]], now=2)  # (bid, 99) left, was never a wall
    assert len(b.events) == 0
    assert b.threshold() == 1_000_000


def test_trade_flow_mark_price_is_monotonic_and_totals_respect_window():
    f = TradeFlow(min_usd=1000, window_ms=10_000)
    f.mark_price(100, 5.0)
    f.mark_price(50, 6.0)   # older than the last sample -> ignored
    f.mark_price(100, 7.0)  # same ts -> ignored
    assert list(f.trail) == [(100, 5.0)]
    f.add(0, 100.0, 20.0, True)
    f.add(9_000, 100.0, 10.0, False)
    assert f.totals(now=12_000) == (1000.0, 1)
    assert f.totals(now=9_500) == (3000.0, 2)


def test_registry_neutral_anchor_adopts_directional_kind_on_next_cycle():
    reg = ZoneRegistry()
    z = reg.update([{"lo": 100.0, "hi": 101.0, "kind": "M"}], 100.5, now=1)[0]
    assert z["anchor"] == "M"
    z = reg.update([{"lo": 100.0, "hi": 101.0, "kind": "S"}], 105.0, now=2)[0]
    assert z["anchor"] == "S" and z["prev_kind"] == "M"


def _engine():
    return ZoneEngine(0.1, 100.0, large_trade_usd=1000)


def _hist_zone():
    return {"lo": 98.9, "hi": 99.1, "center": 99.0, "touches": 3, "swing_highs": 0, "swing_lows": 2, "rejections": 1,
            "retests": 1, "consolidations": 0, "last_touch_ms": 5}


def test_history_and_liquidation_only_zone_with_every_live_feed_down():
    e = _engine()
    e.set_history([_hist_zone()], now=10)
    assert e.hist_ms == 10
    liq_ev = [{"ts": 1, "price": 99.0, "usd": 400_000, "side": "LONG"}]
    cluster = [{"lo": 98.9, "hi": 99.1, "center": 99.0}]
    m = e.compute(1000, 100.0, liq_ev, cluster, ALL_DOWN, "T")
    z = m["zones"][0]
    assert z["flagged_by"] == ["history"] and not z["components"]["book"]["available"]
    assert z["evidence"]["history"]["touches"] == 3 and z["evidence"]["history"]["last_touch_ms"] == 5
    assert z["evidence"]["liq"] is None and z["kind"] == "S"


def test_liquidation_source_adds_candidate_and_evidence_when_available():
    e = _engine()
    liq_ev = [{"ts": 1, "price": 99.0, "usd": 400_000, "side": "LONG"}]
    cluster = [{"lo": 98.9, "hi": 99.1, "center": 99.0}]
    m = e.compute(1000, 100.0, liq_ev, cluster, dict(ALL_DOWN, liq=(True, "ok")), "T")
    z = m["zones"][0]
    assert z["flagged_by"] == ["liq"] and z["evidence"]["liq"]["long_usd"] == 400_000


def test_trades_outside_window_do_not_create_candidates():
    e = _engine()
    e.flow.add(0, 99.0, 100.0, True)  # 9900 usd, stale at compute time
    m = e.compute(e.flow.window_ms + 1, 100.0, [], [], dict(ALL_DOWN, trades=(True, "ok")), "T")
    assert m["zones"] == []


def test_empty_profile_with_enough_coverage_yields_zero_profile_score():
    e = _engine()
    e.set_history([_hist_zone()], now=0)
    e.set_profile({}, coverage_ms=60 * 60_000)
    z = e.compute(0, 100.0, [], [], ALL_DOWN, "T")["zones"][0]
    assert z["evidence"]["profile"]["peak_window_volume"] == 0.0 and z["components"]["profile"]["score"] == 0.0
    assert z["evidence"]["profile"]["share_of_total"] == 0.0


def test_profile_with_only_non_positive_volumes_adds_no_candidates():
    e = _engine()
    e.set_profile({990: 0.0, 991: 0.0}, coverage_ms=60 * 60_000)
    assert e.compute(0, 100.0, [], [], ALL_DOWN, "T")["zones"] == []


@pytest.mark.parametrize("hist", [None, []])
def test_missing_or_empty_history_adds_no_candidates(hist):
    e = _engine()
    e.set_history(hist, now=0)
    assert e.compute(0, 100.0, [], [], ALL_DOWN, "T")["zones"] == []
