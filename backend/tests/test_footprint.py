from app.core.footprint import FootprintStore, Trade, level_of


def T(i, ts, p, q, m):
    return Trade(i, ts, p, q, m)


def test_aggressor_convention():
    s = FootprintStore(tick=0.1)
    s.add(T(1, 60_000, 100.0, 2, True))   # buyer is maker -> aggressive SELL -> bid volume
    s.add(T(2, 60_100, 100.0, 3, False))  # buyer is taker -> aggressive BUY  -> ask volume
    c = s.candles[60_000]
    lvl = level_of(100.0, 0.1)
    assert c.levels[lvl] == [2, 3]
    assert (c.bid, c.ask, c.delta, c.volume) == (2, 3, 1, 5)


def test_duplicates_and_gaps():
    s = FootprintStore(tick=1)
    assert s.add(T(10, 1000, 5, 1, False))
    assert not s.add(T(10, 1000, 5, 1, False))
    assert not s.add(T(9, 1000, 5, 1, False))
    assert s.add(T(12, 1000, 5, 1, False))  # id 11 missing
    assert (s.duplicates, s.gaps) == (2, 1)


def test_float_tick_boundaries():
    assert level_of(0.3, 0.1) == 3  # naive floor(0.3/0.1) == 2
    assert level_of(63585.4, 0.1) == 635854


def test_interval_merge_and_regroup_conserve_volume():
    s = FootprintStore(tick=0.1)
    for i in range(300):
        s.add(T(i + 1, i * 1000, 100 + (i % 7) * 0.1, 1 + i % 3, bool(i % 2)))
    base = sum(c.volume for c in s.candles.values())
    for interval, group in (("1m", 1), ("5m", 1), ("5m", 5)):
        cs = s.aggregate(interval, group, limit=1000)
        assert abs(sum(c.volume for c in cs) - base) < 1e-9
    five = s.aggregate("5m", 1)
    assert five[0].ohlc[0] == 100.0 and len(five) == 1


# ---------- Phase 3.7: gap windows (trade-time bounds of each id hole) ----------
def feed(s, rows):
    for i, ts in rows:
        s.add(T(i, ts, 100.0, 1, False))


def test_gap_window_records_real_boundary_timestamps_and_keeps_existing_counters():
    s = FootprintStore(tick=1)
    feed(s, [(10, 1000), (11, 1500), (15, 9000), (16, 9100)])  # 12..14 missing between ts 1500 and 9000
    assert s.gap_windows == [(12, 14, 1500, 9000)] and s.gap_windows_complete
    assert s.gap_windows_view() == [{"first_id": 12, "last_id": 14, "prev_ts": 1500, "next_ts": 9000, "ts_certain": True}]
    assert (s.gaps, s.missing_trades, s.gap_ranges) == (1, 3, [(12, 14)])  # unchanged semantics


def test_multiple_gap_windows_and_contiguous_stream_has_empty_complete_list():
    clean = FootprintStore(tick=1)
    feed(clean, [(1, 10), (2, 20), (3, 30)])
    assert clean.gap_windows == [] and clean.gap_windows_complete and clean.gaps == 0
    s = FootprintStore(tick=1)
    feed(s, [(1, 10), (5, 20), (6, 30), (9, 40)])
    assert s.gap_windows == [(2, 4, 10, 20), (7, 8, 30, 40)] and s.gaps == 2


def test_equal_timestamps_are_certain_and_out_of_order_timestamps_are_uncertain():
    s = FootprintStore(tick=1)
    feed(s, [(1, 500), (3, 500), (4, 400), (7, 450)])  # hole 1: equal boundary ts; hole 2: 400 -> 450 (ids 5,6)
    s2 = FootprintStore(tick=1)
    feed(s2, [(1, 600), (2, 700), (5, 650)])  # trade 5 is timestamped BEFORE trade 2: window cannot bound the missing trades
    assert [w["ts_certain"] for w in s.gap_windows_view()] == [True, True]
    assert [w["ts_certain"] for w in s2.gap_windows_view()] == [False] and s2.gap_windows == [(3, 4, 700, 650)]  # raw values, nothing "fixed"


def test_duplicate_and_out_of_order_ids_never_touch_gap_windows_or_last_trade_ts():
    s = FootprintStore(tick=1)
    feed(s, [(10, 1000), (13, 2000)])
    before = (list(s.gap_windows), s.last_trade_ts, s.gaps, s.missing_trades)
    assert not s.add(T(13, 9999, 5, 1, False)) and not s.add(T(11, 8888, 5, 1, False))
    assert (s.gap_windows, s.last_trade_ts, s.gaps, s.missing_trades) == before and s.duplicates == 2


def test_gap_window_history_is_bounded_and_truncation_is_flagged():
    from app.core.footprint import MAX_GAP_RANGES
    s = FootprintStore(tick=1)
    n = MAX_GAP_RANGES + 7
    feed(s, [(1 + 2 * i, 1000 + i) for i in range(n + 1)])  # n holes of one id each
    assert s.gaps == n and s.missing_trades == n  # counters keep counting
    assert len(s.gap_windows) == MAX_GAP_RANGES == len(s.gap_ranges) and s.gap_windows_dropped == 7 and not s.gap_windows_complete
    assert s.gap_windows[-1][:2] == (2 * n, 2 * n) and s.gap_windows[0][:2] == (2 * 8, 2 * 8)  # newest kept
    exact = FootprintStore(tick=1)
    feed(exact, [(1 + 2 * i, 1000 + i) for i in range(MAX_GAP_RANGES + 1)])
    assert len(exact.gap_windows) == MAX_GAP_RANGES and exact.gap_windows_complete  # exactly at the cap: nothing evicted
