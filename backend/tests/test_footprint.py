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
