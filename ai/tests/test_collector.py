"""Phase 2 tests: collector / parsers / client. Offline: fake terminal via httpx.MockTransport; conftest blocks sockets."""
from __future__ import annotations

from typing import Any

import httpx
import pytest
from pydantic import ValidationError

from orderflow_ai.collector import TIMEFRAMES, collect_snapshot
from orderflow_ai.config import Settings
from orderflow_ai.parsers import ShapeError, parse_candles, parse_footprint
from orderflow_ai.schemas import INTERVAL_MS
from orderflow_ai.snapshot import MarketSnapshot, ms_to_utc
from tests.fake_terminal import NOW, Terminal, footprint, klines, make_client


def collect(term: Terminal | None = None, decision_ms: int | None = None, **settings: Any) -> MarketSnapshot:
    term = term or Terminal()
    client, _ = make_client(term, **settings)
    return collect_snapshot(client, Settings(terminal_cache_ttl_seconds=0, **settings), decision_ms=decision_ms, clock_ms=lambda: term.now)


def tf_data(snap: MarketSnapshot, tf: str):
    return next(t for t in snap.timeframes if t.timeframe == tf)


# ---------- 1-4, 17: candle closure / future / gaps ----------
def test_scope_is_btcusdt_and_the_seven_timeframes() -> None:
    snap = collect()
    assert (snap.symbol, snap.exchange) == ("BTCUSDT", "BINANCE_USDM_FUTURES")
    assert tuple(t.timeframe for t in snap.timeframes) == TIMEFRAMES == ("1m", "2m", "3m", "5m", "15m", "1h", "4h")


@pytest.mark.parametrize("tf", TIMEFRAMES)
def test_closed_candles_included_forming_excluded_and_kept_separate(tf: str) -> None:
    step, snap = INTERVAL_MS[tf], collect(candle_limit=10)
    s = tf_data(snap, tf).candles
    assert s.available and s.complete and len(s.candles) == 30 - 1  # forming candle removed
    assert all(c.close_time <= snap.decision_time for c in s.candles)  # every confirmed candle is closed at the decision
    last = s.candles[-1]
    assert int(last.open_time.timestamp() * 1000) == NOW - NOW % step - step
    assert s.excluded_forming == 1 and s.provisional is not None and s.provisional.is_provisional
    assert s.provisional not in s.candles and s.provisional.open_time > last.open_time  # provisional is separate from confirmed history


def test_candle_just_ended_inside_grace_is_not_confirmed() -> None:
    step = INTERVAL_MS["1m"]
    decision = NOW - NOW % step + 500  # 0.5 s after the previous candle ended: inside the 1 s grace
    s = parse_candles(klines("1m", decision), "1m", decision, decision, 10)
    assert int(s.candles[-1].open_time.timestamp() * 1000) == decision - decision % step - 2 * step  # candle that just ended is still excluded


def test_future_candles_are_excluded() -> None:
    rows = klines("5m", NOW, future=3)
    s = parse_candles(rows, "5m", NOW, NOW, 10)
    assert s.excluded_future == 3 and all(c.close_time <= ms_to_utc(NOW) for c in s.candles)


def test_decision_in_the_past_excludes_everything_after_it() -> None:
    decision = NOW - 3 * 3_600_000
    snap = collect(decision_ms=decision)  # terminal still serves candles up to NOW
    for t in snap.timeframes:
        assert all(c.close_time <= snap.decision_time for c in t.candles.candles)
        assert all(c.close_time <= snap.decision_time for c in t.footprint.candles)
    assert tf_data(snap, "1m").candles.excluded_future > 0


def test_snapshot_model_itself_rejects_a_look_ahead_candle() -> None:
    snap = collect()
    late = snap.model_copy(update={"decision_time": ms_to_utc(NOW - 10 * 3_600_000), "collection_started": ms_to_utc(NOW - 10 * 3_600_000),
                                   "collection_completed": ms_to_utc(NOW)})
    with pytest.raises(ValidationError, match="look-ahead"):
        MarketSnapshot.model_validate(late.model_dump())


def test_missing_interior_interval_detected() -> None:
    step = INTERVAL_MS["5m"]
    hole = NOW - NOW % step - 5 * step
    s = parse_candles(klines("5m", NOW, skip={hole, hole - step}), "5m", NOW, NOW, 25)
    assert not s.complete and not s.stale
    (gap,) = s.missing_intervals
    assert gap.missing_count == 2 and gap.start == ms_to_utc(hole - step) and gap.end == ms_to_utc(hole + step)


def test_missing_newest_closed_candle_marks_series_stale() -> None:
    step = INTERVAL_MS["15m"]
    newest = NOW - NOW % step - step
    s = parse_candles(klines("15m", NOW, skip={newest}), "15m", NOW, NOW, 10)
    assert s.stale and not s.complete and s.missing_intervals[-1].missing_count == 1


def test_short_history_is_not_complete() -> None:
    s = parse_candles(klines("1h", NOW, n=5), "1h", NOW, NOW, 200)
    assert s.available and not s.complete and any("of 200 requested" in w for w in s.warnings)


def test_2m_documents_that_partial_buckets_are_undetectable() -> None:
    assert any("derived" in w for w in tf_data(collect(), "2m").candles.warnings)


# ---------- 11: invalid shapes rejected safely ----------
@pytest.mark.parametrize("payload", [{}, "x", None, 5])
def test_non_array_klines_rejected(payload: Any) -> None:
    with pytest.raises(ShapeError):
        parse_candles(payload, "1m", NOW, NOW, 10)


@pytest.mark.parametrize("bad", [[1, 2], ["a"] * 7, [NOW - NOW % 60_000 - 120_000, 1, 1, 1, 1, "x", 1], [NOW - NOW % 60_000 - 120_000, 0, 1, 1, 1, 1, 1],
                                 [NOW - NOW % 60_000 - 120_000, 5, 4, 6, 5, 1, 1], [NOW - NOW % 60_000 - 119_999, 5, 6, 4, 5, 1, 1],
                                 [NOW - NOW % 60_000 - 120_000, 5, 6, 4, 5, float("nan"), 1], [NOW - NOW % 60_000 - 120_000, 5, 6, 4, 5, 1, 2]])
def test_invalid_rows_are_excluded_not_repaired(bad: list) -> None:
    good = klines("1m", NOW, n=5)
    s = parse_candles([bad, *good], "1m", NOW, NOW, 5)
    assert s.excluded_invalid == 1 and len(s.candles) == 4


def test_duplicate_rows_are_rejected_not_silently_chosen() -> None:
    rows = klines("1m", NOW, n=5)
    s = parse_candles([*rows, list(rows[0])], "1m", NOW, NOW, 5)
    assert s.excluded_invalid == 1


def test_invalid_payload_marks_only_that_source_failed() -> None:
    term = Terminal()
    term.overrides[("/api/klines", "5m")] = httpx.Response(200, json={"oops": 1})
    snap = collect(term)
    assert not tf_data(snap, "5m").candles.available and "expected a JSON array" in tf_data(snap, "5m").candles.reason
    assert tf_data(snap, "1m").candles.available and tf_data(snap, "1m").footprint.available  # unrelated sources unaffected
    assert any(s.name == "klines:5m" and s.error_kind == "invalid_response" for s in snap.sources)


def test_non_json_body_is_invalid_response() -> None:
    term = Terminal()
    term.overrides["/api/liquidations"] = httpx.Response(200, content=b"<html>")
    snap = collect(term)
    assert not snap.context.liquidations.available and next(s for s in snap.sources if s.name == "liquidations").error_kind == "invalid_response"


# ---------- 6, 7: footprint ----------
def test_footprint_404_marks_footprint_and_live_context_unavailable_without_substitution() -> None:
    term = Terminal()
    term.overrides["/api/footprint"] = httpx.Response(404, json={"detail": "symbol not actively subscribed"})
    snap = collect(term)
    for t in snap.timeframes:
        assert not t.footprint.available and "not found" in t.footprint.reason and t.footprint.candles == ()
        assert t.candles.available  # klines unaffected
    c = snap.context
    for d in (c.last_price, c.mark_price, c.index_price, c.best_bid, c.best_ask, c.best_bid_qty, c.best_ask_qty, c.funding.rate):
        assert d.value is None and not d.available and "footprint 404" in d.reason
    assert not c.order_book.available and "footprint 404" in c.order_book.reason
    assert all(s.http_status == 404 and s.error_kind == "not_found" for s in snap.sources if s.name.startswith("footprint"))
    assert [c[0] for c in term.calls].count("/api/footprint") == 7  # a 404 is never retried


def test_partial_footprint_coverage_is_represented_accurately() -> None:
    snap = collect()
    fp = tf_data(snap, "1m").footprint
    assert fp.available and fp.partial and len(fp.candles) == 5  # 5 closed of 6 (forming excluded)
    assert [c.fully_covered for c in fp.candles] == [False, True, True, True, True]  # first candle opened before the terminal held trades
    assert any("coverage starts after the requested window" in w for w in fp.warnings)
    assert fp.backend_coverage_start is not None
    assert fp.candles[0].levels[0].price == 60000.0 and fp.candles[0].levels[0].bid_volume == 3.0 and fp.candles[0].levels[0].ask_volume == 4.0


def test_footprint_gap_inside_coverage_is_reported_not_filled() -> None:
    p = footprint("1m", NOW, cov_offset_candles=5)
    del p["footprint"][2]
    fp = parse_footprint(p, "1m", NOW, 60)
    assert len(fp.candles) == 4 and len(fp.missing_intervals) == 1 and fp.missing_intervals[0].missing_count == 1


def test_footprint_not_ready_or_empty_coverage_is_unavailable_with_reason() -> None:
    assert "not ready" in parse_footprint(footprint("1m", NOW, ready=False), "1m", NOW, 60).reason
    assert "no executed trades" in parse_footprint(footprint("1m", NOW, coverage_start_ms=None), "1m", NOW, 60).reason


def test_footprint_id_gaps_are_flagged_partial() -> None:
    fp = parse_footprint(footprint("1m", NOW, gaps=3, coverage_start_ms=1), "1m", NOW, 3)
    assert fp.partial and fp.id_gaps == 3


@pytest.mark.parametrize("payload", [None, [], {"footprint": "x"}, {"footprint": [], "tick": 0}, {"footprint": []}])
def test_footprint_invalid_shape_rejected(payload: Any) -> None:
    with pytest.raises(ShapeError):
        parse_footprint(payload, "1m", NOW, 60)


def test_footprint_invalid_candles_excluded() -> None:
    p = footprint("1m", NOW)
    p["footprint"][1]["levels"] = [[600000, -1.0, 2.0]]
    p["footprint"][2]["ohlc"] = [0, 0, 0, 0]
    p["footprint"][3]["t"] += 7
    assert len(parse_footprint(p, "1m", NOW, 60).candles) == 2
