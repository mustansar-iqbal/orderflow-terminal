"""2m candles built from real 1m candles: UTC bucket alignment, field rules, gaps, live updates, rollover, reconnect seeding, duplicates."""
from app.core.klineagg import LiveAgg, aggregate, bucket_start, merge, source_interval

M = 60_000
H = 3_600_000
T0 = 1_700_000_000_000 - 1_700_000_000_000 % (2 * M)  # an even-minute UTC boundary


def r(i, o, h, lo, c, v=1.0, tb=0.4, qv=10.0, n=5, tbq=4.0):
    return [T0 + i * M, o, h, lo, c, v, tb, qv, n, tbq]


def test_source_interval_never_asks_binance_for_2m():
    assert source_interval("2m") == "1m" and source_interval("5m") == "5m"


def test_merge_follows_the_ohlcv_rules():
    c = merge([r(0, 10, 12, 9, 11, 1, .4, 10, 5, 4), r(1, 11, 15, 8, 14, 2, .5, 22, 7, 5)], 2)
    assert c == [T0, 10, 15, 8, 14, 3, .9, 32, 12, 9]  # open=first open, close=last close, volumes/quote/trades/taker sums


def test_buckets_are_utc_aligned():
    base = 1_700_000_000_000 - 1_700_000_000_000 % (24 * H)  # 00:00 UTC
    assert [bucket_start(base + m * M, 2) - base for m in (0, 1, 2, 3, 4, 5)] == [0, 0, 2 * M, 2 * M, 4 * M, 4 * M]


def test_aggregate_complete_history():
    rows = [r(i, 10 + i, 11 + i, 9 + i, 10.5 + i) for i in range(6)]
    out, partial = aggregate(rows, 2, now_ms=T0 + 10 * M)
    assert [c[0] for c in out] == [T0, T0 + 2 * M, T0 + 4 * M] and partial == []
    assert out[1][1:5] == [12, 14, 11, 13.5]


def test_missing_source_minute_is_flagged_not_hidden():
    rows = [r(0, 1, 2, 1, 2), r(1, 2, 3, 2, 3), r(2, 3, 4, 3, 4), r(4, 5, 6, 5, 6), r(5, 6, 7, 6, 7)]  # minute 3 missing
    out, partial = aggregate(rows, 2, now_ms=T0 + 20 * M)
    assert len(out) == 3 and partial == [T0 + 2 * M]  # still emitted (it is real data) but reported partial
    assert out[1][5] == 1.0  # volume of ONE source minute, not doubled


def test_window_edges_drop_truncated_buckets_but_keep_the_forming_one():
    rows = [r(1, 1, 2, 1, 2), r(2, 2, 3, 2, 3), r(3, 3, 4, 3, 4), r(4, 4, 5, 4, 5)]  # window starts mid-bucket
    out, partial = aggregate(rows, 2, now_ms=T0 + 4 * M + 30_000, window_edges=True)
    assert [c[0] for c in out] == [T0 + 2 * M, T0 + 4 * M] and partial == []  # first dropped (edge), forming tail kept (not partial: its 2nd minute has not happened)


def test_live_forming_final_and_rollover():
    a = LiveAgg(2)
    c, final, partial = a.update(r(0, 10, 11, 9, 10.5), closed=False)
    assert (c[0], final, partial) == (T0, False, False)
    c, final, _ = a.update(r(0, 10, 12, 9, 11), closed=True)  # first minute closes
    assert not final and c[2] == 12
    c, final, partial = a.update(r(1, 11, 13, 10, 12), closed=False)  # second minute starts forming
    assert (c[0], c[1], c[2], c[3], c[4], final, partial) == (T0, 10, 13, 9, 12, False, False)
    c, final, _ = a.update(r(1, 11, 13, 10, 12.5), closed=True)
    assert final and c[4] == 12.5 and c[5] == 2.0
    c, final, _ = a.update(r(2, 12.5, 13, 12, 12.7), closed=False)  # rollover: NEW bucket, previous one untouched
    assert c[0] == T0 + 2 * M and c[1] == 12.5 and len(a.rows) == 3


def test_live_duplicate_events_do_not_double_count():
    a = LiveAgg(2)
    for _ in range(3):
        c, _, _ = a.update(r(0, 10, 11, 9, 10.5), closed=False)
    a.update(r(1, 10.5, 11, 10, 10.8), closed=False)
    c, _, _ = a.update(r(1, 10.5, 11, 10, 10.8), closed=False)
    assert c[5] == 2.0 and c[8] == 10  # volume/trades counted once per source minute


def test_reconnect_seed_fills_missed_minutes_but_never_overwrites_a_closed_one():
    a = LiveAgg(2)
    a.update(r(3, 4, 5, 3, 4.5, v=9.0), closed=True)  # stream delivered the second minute only (first was lost in an outage)
    _, _, partial = a.update(r(3, 4, 5, 3, 4.5, v=9.0), closed=True)
    assert partial  # first minute missing: reported, not faked
    a.seed([r(2, 3, 4, 3, 3.5), r(3, 4, 5, 3, 4.4, v=1.0)], now_ms=T0 + 30 * M)  # REST recovery
    c, final, partial = a.update(r(3, 4, 5, 3, 4.5, v=9.0), closed=True)
    assert not partial and final and c[5] == 10.0 and c[4] == 4.5  # recovered minute added; stream's closed minute kept


def test_bucket_with_a_missing_source_minute_is_never_final():
    a = LiveAgg(2)
    _, final, partial = a.update(r(3, 4, 5, 3, 4.5), closed=True)  # second minute closed, first never seen
    assert partial and not final
