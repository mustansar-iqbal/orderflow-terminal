"""Deterministic tests for the liquidity & S/R confluence engine (no network, explicit clocks)."""
import pytest

from app.core.confluence import (BookLiquidity, TradeFlow, ZoneEngine, ZoneRegistry, classify, combine, invalidation_side,
                                 liq_zone, merge_intervals, strength_of)
from app.core.liquidations import detect_clusters
from app.core.sr_history import history_zones

HEALTH = {"book": (True, "ok"), "trades": (True, "ok"), "liq": (True, "ok")}


def mk_book(big_qty=1000.0):
    bids = [[99.5, 1.0], [98.5, big_qty], [97.5, 1.0]]
    asks = [[100.5, 1.0], [101.5, 1.0], [102.5, 1.0]]
    return bids, asks


# ---- order-book liquidity ----
def test_notional_is_resting_size_times_price_and_wall_detected():
    b = BookLiquidity(1.0, wall_mult=4, min_wall_usd=1000)
    b.sample(*mk_book(), now=0)
    z = b.zone(98.0, 99.0, now=0)
    assert z["bid_usd"] == pytest.approx(98.5 * 1000) and z["ask_usd"] == 0 and z["is_wall"]
    assert z["rel_size"] > 100  # vs median of surrounding bins
    assert b.walls() == [("bid", 98)]  # bid/ask kept separate
    quiet = b.zone(101.0, 102.0, now=0)
    assert quiet["ask_usd"] == pytest.approx(101.5) and not quiet["is_wall"]


def test_persistence_then_removal_is_recorded():
    b = BookLiquidity(1.0, wall_mult=4, min_wall_usd=1000)
    b.sample(*mk_book(), now=0)
    b.sample(*mk_book(), now=30_000)
    assert b.zone(98.0, 99.0, 30_000)["persist_ms"] == 30_000
    b.sample(*mk_book(300.0), now=31_000)  # 70% pulled, still a wall
    z = b.zone(98.0, 99.0, 31_000)
    assert z["pulls"] == 1 and z["removed_usd"] == pytest.approx(98.5 * 700) and z["persist_ms"] == 31_000
    b.sample([[99.5, 1.0], [97.5, 1.0]], mk_book()[1], now=32_000)  # level vanished entirely
    z = b.zone(98.0, 99.0, 32_000)
    assert not z["is_wall"] and z["pulls"] == 2 and z["removed_usd"] == pytest.approx(98.5 * 1000)


def test_stacking_is_recorded_and_hysteresis_keeps_persistence():
    b = BookLiquidity(1.0, wall_mult=4, min_wall_usd=1000)
    b.sample(*mk_book(100.0), now=0)  # 9850 usd -> wall
    b.sample(*mk_book(200.0), now=10_000)
    z = b.zone(98.0, 99.0, 10_000)
    assert z["stacks"] == 1 and z["added_usd"] == pytest.approx(98.5 * 100) and z["persist_ms"] == 10_000


# ---- large trades ----
def test_large_trade_aggregation_and_reaction():
    f = TradeFlow(min_usd=1000, react_ms=60_000)
    assert f.add(0, 100.0, 20.0, True) and f.add(1000, 100.2, 15.0, False)
    assert not f.add(2000, 100.0, 1.0, True)  # below threshold: not "large"
    f.mark_price(0, 100.0)
    f.mark_price(60_000, 100.5)
    z = f.zone(99.0, 101.0, now=70_000)
    assert z["buy_usd"] == 2000 and z["sell_usd"] == pytest.approx(1503) and z["n"] == 2 and z["repeated"]
    assert z["net_delta_usd"] == pytest.approx(2000 - 1503)
    # buy at 100.0 followed +50 bps; sell at 100.2 (t=1000 -> price at 61s unknown) excluded -> only 1 reaction sample
    assert z["reaction_bps"] == pytest.approx(50.0) and z["reaction_n"] == 1
    assert f.zone(105.0, 106.0, now=70_000)["n"] == 0  # outside zone


# ---- liquidations ----
def liq(ts, price, usd, side):
    return {"ts": ts, "price": price, "usd": usd, "side": side, "symbol": "X"}


def test_liquidation_aggregation_and_clusters():
    ev = [liq(1000, 100.0, 60_000, "LONG"), liq(2000, 100.05, 50_000, "LONG"), liq(3000, 100.1, 40_000, "SHORT"),
          liq(4000, 150.0, 10_000, "LONG")]
    cl = detect_clusters(ev, min_usd=100_000, min_events=3)
    assert len(cl) == 1 and cl[0]["n"] == 3 and cl[0]["usd"] == 150_000 and cl[0]["long"] == 110_000 and cl[0]["short"] == 40_000
    z = liq_zone(cl, ev, 99.0, 101.0)
    assert (z["long_usd"], z["short_usd"], z["n"], z["first_ms"], z["last_ms"]) == (110_000, 40_000, 3, 1000, 3000)
    assert z["price_lo"] == 100.0 and z["price_hi"] == 100.1


# ---- historical S/R ----
def swing_candles():
    closes = [100, 102, 104, 106, 108, 110, 108, 106, 104, 102] * 3 + [100]
    kl, prev = [], 100.0
    for i, c in enumerate(closes):
        kl.append([i * 3_600_000, prev, max(prev, c) + 0.5, min(prev, c) - 0.5, float(c), 10.0, 5.0])
        prev = float(c)
    return kl


def test_history_detects_repeated_swing_highs_and_lows():
    zs = history_zones(swing_candles(), tol_pct=0.2, n=3, min_touches=2)
    hi = [z for z in zs if abs(z["center"] - 110.5) < 0.1]
    lo = [z for z in zs if abs(z["center"] - 99.5) < 0.6]
    assert hi and hi[0]["swing_highs"] >= 2 and hi[0]["touches"] >= 2
    assert lo and lo[0]["swing_lows"] >= 1
    assert history_zones(swing_candles()[:5]) == []  # not enough data -> nothing, no invention


def test_history_is_non_repainting_for_confirmed_zones():
    kl = swing_candles()
    before = [z for z in history_zones(kl[:-4]) if abs(z["center"] - 110.5) < 0.1][0]
    after = [z for z in history_zones(kl) if abs(z["center"] - 110.5) < 0.1][0]
    assert (before["lo"], before["hi"]) == (after["lo"], after["hi"])


# ---- scoring ----
def test_missing_sources_are_renormalised_not_zeroed():
    w = {"book": 0.3, "trades": 0.25, "liq": 0.2, "history": 0.15, "profile": 0.1}
    score, cov, eff = combine({"book": 0.8, "trades": None, "liq": 0.2, "history": 0.5, "profile": None}, w)
    assert score == pytest.approx((0.3 * 0.8 + 0.2 * 0.2 + 0.15 * 0.5) / 0.65)
    assert cov == pytest.approx(0.65) and "trades" not in eff and sum(eff.values()) == pytest.approx(1)
    assert combine({k: None for k in w}, w) == (0.0, 0.0, {})
    # an AVAILABLE source with zero evidence does count (as zero): it is not the same as missing
    assert combine({"book": 0.0, "trades": None, "liq": None, "history": None, "profile": None}, w)[1] == pytest.approx(0.3)


def test_strength_is_capped_by_data_coverage():
    assert strength_of(0.9, 0.2) == "weak" and strength_of(0.9, 0.4) == "moderate" and strength_of(0.9, 0.9) == "strong"
    assert strength_of(0.2, 1) == "weak" and strength_of(0.4, 1) == "moderate"


# ---- merging / classification / invalidation ----
def test_zone_merging():
    items = [(1.0, 2.0, "book"), (2.5, 3.0, "trades"), (10.0, 11.0, "liq")]
    z = merge_intervals(items, gap=1.0, max_width=5.0)
    assert [(a["lo"], a["hi"], sorted(a["src"])) for a in z] == [(1.0, 3.0, ["book", "trades"]), (10.0, 11.0, ["liq"])]
    assert len(merge_intervals(items, gap=1.0, max_width=1.5)) == 3  # width cap prevents runaway merging


def ev(bid=0, ask=0, buy=0, sell=0, hl=0, hh=0):
    return {"book": {"bid_usd": bid, "ask_usd": ask, "total_usd": bid + ask}, "trades": {"buy_usd": buy, "sell_usd": sell, "net_delta_usd": buy - sell},
            "history": {"swing_lows": hl, "swing_highs": hh}}


def test_classification_follows_location_and_side_liquidity():
    assert classify(105, 100, 101, ev(bid=1000), {})[0] == "S"
    assert classify(105, 110, 111, ev(ask=1000), {})[0] == "R"
    assert classify(100.5, 100, 101, ev(bid=1000), {})[0] == "M"  # price inside the zone
    k, _ = classify(105, 100, 101, ev(sell=100, hh=3), {"book": 0.1})  # sellers + swing highs contradict location
    assert k == "M"
    assert classify(105, 100, 101, ev(sell=100, hh=3), {"book": 0.8})[0] == "L"


def test_invalidation_and_registry_identity():
    assert invalidation_side("S", 100, 101, 98.0, 0.1) and not invalidation_side("S", 100, 101, 99.95, 0.1)
    assert invalidation_side("R", 100, 101, 102.0, 0.1) and not invalidation_side("M", 100, 101, 200, 0.1)
    reg = ZoneRegistry(buf_pct=0.1)
    z1 = reg.update([{"lo": 100.0, "hi": 101.0, "kind": "S"}], 105.0, now=1000)[0]
    assert z1["status"] == "intact" and z1["created_ms"] == 1000
    z2 = reg.update([{"lo": 100.1, "hi": 101.1, "kind": "S"}], 99.0, now=5000)[0]  # price fell through support
    assert z2["id"] == z1["id"] and z2["created_ms"] == 1000 and z2["status"] == "invalidated" and z2["invalidated_ms"] == 5000
    assert z2["anchor"] == "R"  # polarity flip: broken support is now treated as overhead


# ---- real-time behaviour through the full engine ----
def engine():
    return ZoneEngine(0.1, 100.0, large_trade_usd=1000)


def book(big):
    return [[99.9, 1.0], [99.0, big], [98.9, 1.0]], [[100.1, 1.0], [100.2, 1.0], [100.3, 1.0]]


def test_zones_update_in_real_time_and_never_count_missing_sources():
    e = engine()
    e.book.sample(*book(1000.0), now=0)
    m = e.compute(1000, 100.0, [], [], HEALTH, "TEST")
    z = m["zones"][0]
    assert z["kind"] == "S" and z["flagged_by"] == ["book"] and z["lo"] <= 99.0 < z["hi"]
    assert z["evidence"]["history"] is None and z["evidence"]["profile"] is None
    assert not z["components"]["history"]["available"] and z["components"]["history"]["score"] is None
    assert z["coverage"] == pytest.approx(0.75) and z["score"] == pytest.approx(20.0, abs=0.5) and z["strength"] == "weak"
    created, s0 = z["created_ms"], z["score"]
    e.book.sample(*book(1000.0), now=300_000)  # persisted 5 minutes -> higher book score
    s1 = e.compute(300_000, 100.0, [], [], HEALTH, "TEST")["zones"][0]
    assert s1["id"] == z["id"] and s1["created_ms"] == created and s1["score"] > s0
    e.book.sample(*book(100.0), now=301_000)  # 90% pulled -> removal tracked, score falls
    s2 = e.compute(301_000, 100.0, [], [], HEALTH, "TEST")["zones"][0]
    assert s2["evidence"]["book"]["removed_usd"] > 0 and s2["score"] < s1["score"]


def test_feed_outage_removes_source_instead_of_scoring_zero():
    e = engine()
    e.book.sample(*book(1000.0), now=0)
    e.flow.add(500, 99.0, 100.0, False)
    e.flow.add(600, 99.0, 100.0, False)  # repeated large sells at the wall
    ok = e.compute(1000, 100.0, [], [], HEALTH, "T")["zones"][0]
    down = dict(HEALTH, trades=(False, "no recent trades"), book=(False, "book stale"))
    m = e.compute(2000, 100.0, [], [], down, "T")
    assert not m["sources"]["trades"]["available"] and not m["sources"]["book"]["available"]
    assert all(z["components"]["trades"]["score"] is None and z["components"]["book"]["score"] is None for z in m["zones"])
    assert ok["evidence"]["trades"]["n"] == 2 and ok["evidence"]["trades"]["sell_usd"] == pytest.approx(19800)


def test_volume_profile_requires_enough_coverage_and_scores_hvn():
    e = engine()
    e.set_profile({990: 500.0, 991: 20.0, 992: 10.0, 1010: 15.0}, coverage_ms=10 * 60_000)
    assert not e.compute(0, 100.0, [], [], HEALTH, "T")["sources"]["profile"]["available"]  # < 30 min of trades
    e.set_profile({990: 500.0, 991: 20.0, 992: 10.0, 1010: 15.0}, coverage_ms=60 * 60_000)
    m = e.compute(0, 100.0, [], [], HEALTH, "T")
    z = [z for z in m["zones"] if "profile" in z["flagged_by"]][0]
    assert z["lo"] <= 99.0 < z["hi"] and z["components"]["profile"]["score"] == pytest.approx(100.0)
