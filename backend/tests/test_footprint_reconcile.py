"""Footprint reconciliation against REAL Binance aggTrades (fixture: one BTCUSDT 1m candle, 1,572 aggTrades) and the exchange's own
kline for the same minute. Independent oracle = Decimal sums keyed by exact price, no tick/level arithmetic involved."""
import json
from collections import defaultdict
from decimal import Decimal
from pathlib import Path

import pytest

from app.core.footprint import FootprintStore, Trade, level_of

FX = json.loads((Path(__file__).parent / "fixtures" / "btcusdt_1m_1572_aggtrades.json").read_text())
TICK, T0 = FX["tick"], FX["candle_start"]
ROWS = FX["trades"]  # [aggId, T, price, qty, buyerIsMaker]


def store(rows=ROWS) -> FootprintStore:
    s = FootprintStore(TICK)
    for a, t, p, q, m in rows:
        assert s.add(Trade(a, t, float(p), float(q), bool(m)))
    return s


def oracle() -> dict[Decimal, list[Decimal]]:
    o: dict[Decimal, list[Decimal]] = defaultdict(lambda: [Decimal(0), Decimal(0)])
    for _, _, p, q, m in ROWS:
        o[Decimal(p)][0 if m else 1] += Decimal(q)
    return o


def test_every_aggtrade_is_in_the_candle_and_ids_are_contiguous():
    s = store(); c = s.candles[T0]
    ids = [r[0] for r in ROWS]
    assert len(ROWS) == c.trades == 1572 and ids == list(range(ids[0], ids[0] + 1572)) and s.gaps == 0 and len(s.candles) == 1
    assert sum(sum(cell) for cell in c.levels.values()) == pytest.approx(sum(float(r[3]) for r in ROWS), abs=1e-9)


def test_prices_sit_on_the_tick_grid_and_levels_roundtrip_to_the_exact_price():
    for _, _, p, _, _ in ROWS:
        assert Decimal(p) % Decimal(str(TICK)) == 0
        assert Decimal(level_of(float(p), TICK)) * Decimal(str(TICK)) == Decimal(p)  # level -> price is exact, no neighbouring bucket


def test_each_price_level_matches_an_independent_decimal_sum():
    c = store().candles[T0]; o = oracle()
    assert len(c.levels) == len(o) == 684
    for price, (bid, ask) in o.items():
        got = c.levels[level_of(float(price), TICK)]
        assert got[0] == pytest.approx(float(bid), abs=1e-9) and got[1] == pytest.approx(float(ask), abs=1e-9), price


def test_candle_totals_match_the_exchange_kline():
    c = store().candles[T0]; k = FX["kline"]
    vol, taker_buy = float(k[5]), float(k[9])
    assert c.volume == pytest.approx(vol, abs=1e-6) and c.ask == pytest.approx(taker_buy, abs=1e-6)
    assert c.delta == pytest.approx(2 * taker_buy - vol, abs=1e-6)
    assert (round(c.volume, 3), round(c.delta, 3)) == (106.206, -7.938)
    assert [c.ohlc[1], c.ohlc[2]] == [float(k[2]), float(k[3])]  # trade high/low == kline high/low


def test_an_untraded_level_is_zero_and_levels_outside_the_candle_are_absent_not_filled():
    c = store().candles[T0]
    hi, lo = level_of(c.ohlc[1], TICK), level_of(c.ohlc[2], TICK)
    assert level_of(62312.8, TICK) < lo and level_of(62312.8, TICK) not in c.levels  # the hovered row from the report is ~300 below this candle
    holes = [lv for lv in range(lo, hi + 1) if lv not in c.levels]
    assert len(holes) == 267 and level_of(62611.3, TICK) in holes  # real gaps inside the range: price skipped these ticks
    assert len(c.levels) + len(holes) == hi - lo + 1  # every level in the range is either traded or a genuine hole


@pytest.mark.parametrize("group", [1, 5, 10])
def test_regrouping_preserves_every_bucket_and_the_candle_totals(group):
    s = store(); base = s.candles[T0]
    g = s.aggregate("1m", group)[0]
    naive: dict[int, list[float]] = defaultdict(lambda: [0.0, 0.0])
    for lvl, (b, a) in base.levels.items():
        naive[lvl // group][0] += b; naive[lvl // group][1] += a
    assert set(g.levels) == set(naive)
    for lvl, (b, a) in naive.items():
        assert g.levels[lvl] == pytest.approx([b, a], abs=1e-9)
    assert (g.bid, g.ask, g.trades) == (pytest.approx(base.bid), pytest.approx(base.ask), 1572)
    # independent of level arithmetic: bucket by exact Decimal price
    step = Decimal(str(TICK)) * group
    by_price: dict[int, float] = defaultdict(float)
    for price, (bid, ask) in oracle().items():
        by_price[int(price // step)] += float(bid + ask)
    assert {k: sum(v) for k, v in g.levels.items()} == pytest.approx(dict(by_price), abs=1e-9)


def test_two_minute_candle_is_the_merge_of_its_1m_candles_without_loss():
    prev = [[r[0] - 10_000, r[1] - 60_000, r[2], r[3], r[4]] for r in ROWS]  # synthetic previous minute (same prices); T0 is the 2nd minute of its 2m bucket
    s = FootprintStore(TICK)
    for a, t, p, q, m in prev + ROWS:
        s.add(Trade(a, t, float(p), float(q), bool(m)))
    c2 = s.aggregate("2m")[0]
    assert c2.trades == 3144 and c2.volume == pytest.approx(2 * 106.206, abs=1e-6) and c2.delta == pytest.approx(2 * -7.938, abs=1e-6)


def test_partial_history_is_reported_not_zero_filled():
    s = store(ROWS[500:])  # trade history starts mid-candle
    c = s.candles[T0]
    assert s.coverage_start_ms == ROWS[500][1] > T0 and c.trades == 1072 and c.volume < 106.206  # fewer trades -> smaller totals, never padded to the kline
