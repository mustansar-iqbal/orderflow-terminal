"""Pure parsers: terminal API payload -> validated snapshot pieces. No I/O, no clock reads (all times are passed in).

Closure rule (single source of truth): a candle is CONFIRMED iff  open_ms + timeframe_ms + CLOSE_GRACE_MS <= decision_ms.
Candles opening after the decision are FUTURE; everything in between is FORMING (never confirmed). Anything that cannot be
validated is excluded and counted: nothing is repaired, interpolated or defaulted to zero.
"""
from __future__ import annotations

import math
from typing import Any

from orderflow_ai.schemas import INTERVAL_MS
from orderflow_ai.snapshot import (Candle, CandleSeries, Datum, FootprintCandle, FootprintLevel, FootprintSeries, Liquidation, LiquidationBlock,
                                   OrderBook, ProvisionalCandle, TimeRange, ms_to_utc)

CLOSE_GRACE_MS = 1_000  # allowance for exchange-side finalisation / clock skew before a just-ended candle is trusted
MAX_LIVE_AGE_MS = 10_000  # live context older than this is STALE (and therefore unavailable)
FUTURE_SKEW_MS = 1_000  # a source timestamp further ahead of our receive time than this is invalid
MAX_LIQUIDATIONS = 200
LIQ_LIMITATIONS = (
    "observed-only: Binance pushes at most one liquidation snapshot per symbol per second, so this is not a complete record",
    "memory-only: the terminal loses all events on restart; when observation began is not exposed",
    "an empty list does NOT mean no liquidations occurred",
)


class ShapeError(ValueError):
    """The terminal response does not have the documented shape. The message is safe to log and return."""


def _fin(x: Any) -> float | None:
    return float(x) if isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x) else None


def _int(x: Any) -> int | None:
    return x if isinstance(x, int) and not isinstance(x, bool) else None


def last_closed_open(step: int, decision_ms: int) -> int:
    """Open time of the newest candle that is CONFIRMED at decision_ms."""
    return ((decision_ms - step - CLOSE_GRACE_MS) // step) * step


def is_closed(open_ms: int, step: int, decision_ms: int) -> bool:
    return open_ms + step + CLOSE_GRACE_MS <= decision_ms


def missing_ranges(opens: list[int], step: int, first: int, last: int) -> tuple[TimeRange, ...]:
    """Candle slots between `first` and `last` (open times, inclusive) that are absent from `opens` (sorted)."""
    out, have, t = [], set(opens), first
    while t <= last:
        if t in have:
            t += step
            continue
        s = t
        while t <= last and t not in have:
            t += step
        out.append(TimeRange(start=ms_to_utc(s), end=ms_to_utc(t), missing_count=(t - s) // step))
    return tuple(out)


# ---------- /api/klines ----------
def parse_candles(payload: Any, tf: str, decision_ms: int, retrieved_ms: int, requested: int) -> CandleSeries:
    """Row layout (terminal): [openTimeMs, open, high, low, close, volume, takerBuyBase]. The forming candle may be the last row."""
    if not isinstance(payload, list):
        raise ShapeError("klines: expected a JSON array")
    step = INTERVAL_MS[tf]
    closed: dict[int, Candle] = {}
    forming: list[tuple[int, list[float]]] = []
    future = invalid = 0
    for row in payload:
        if not isinstance(row, (list, tuple)) or len(row) < 7 or _int(row[0]) is None:
            invalid += 1
            continue
        t, vals = row[0], [_fin(x) for x in row[1:7]]
        if None in vals or t % step != 0 or t in closed or any(t == f[0] for f in forming):
            invalid += 1  # also rejects duplicates (never silently pick one)
            continue
        o, h, lo, c, v, tb = vals  # type: ignore[misc]
        if not (min(o, h, lo, c) > 0 and h >= max(o, c, lo) and lo <= min(o, c, h) and v >= 0 and 0 <= tb <= v * (1 + 1e-9)):
            invalid += 1
            continue
        if t > decision_ms:
            future += 1
        elif is_closed(t, step, decision_ms):
            closed[t] = Candle(open_time=ms_to_utc(t), close_time=ms_to_utc(t + step), open=o, high=h, low=lo, close=c, volume=v, taker_buy_base_volume=tb)
        else:
            forming.append((t, vals))  # type: ignore[arg-type]
    warnings = [f"{invalid} invalid/duplicate row(s) excluded"] if invalid else []
    if tf == "2m":
        warnings.append("2m is derived by the terminal from 1m; a missing source minute inside a 2m bucket is not detectable via /api/klines")
    prov = None
    if forming:
        t, (o, h, lo, c, v, tb) = max(forming)
        prov = ProvisionalCandle(open_time=ms_to_utc(t), close_time=ms_to_utc(t + step), open=o, high=h, low=lo, close=c, volume=v,
                                 taker_buy_base_volume=tb, as_of=ms_to_utc(retrieved_ms))
    base = dict(timeframe=tf, requested=requested, excluded_forming=len(forming), excluded_future=future, excluded_invalid=invalid, provisional=prov)
    if not closed:
        return CandleSeries(available=False, reason="no confirmed (closed) candles in the response", warnings=tuple(warnings), **base)
    opens = sorted(closed)
    expected_last = last_closed_open(step, decision_ms)
    gaps = missing_ranges(opens, step, opens[0], max(opens[-1], expected_last))  # interior gaps AND missing newest candles
    stale = opens[-1] < expected_last
    if stale:
        warnings.append("newest expected closed candle is missing (stale history)")
    if gaps and not stale:
        warnings.append(f"{sum(g.missing_count for g in gaps)} candle(s) missing inside the range")
    if len(opens) < requested:
        warnings.append(f"only {len(opens)} of {requested} requested candles available")
    return CandleSeries(available=True, candles=tuple(closed[t] for t in opens), coverage_start=ms_to_utc(opens[0]), coverage_end=ms_to_utc(opens[-1] + step),
                        complete=not gaps and not stale and len(opens) >= requested, stale=stale, missing_intervals=gaps, warnings=tuple(warnings), **base)


# ---------- /api/footprint (series part) ----------
# Footprint volume (sum of aggTrades the terminal saw) is compared with the confirmed kline volume ONLY as a veto: a mismatch disproves
# completeness, a match never proves it (aggTrades the terminal missed and a kline that is itself short cannot be told apart).
# Tolerance = max(0.001 BTC, 0.1 % of kline volume): a PROVISIONAL mismatch-detection threshold, not a proof of completeness and not a
# universal calibration. It was chosen from ONE live sample (Phase 2 verification: 59/59 complete 1m candles within 0.04 %, visibly holed
# candles off by >= 4 %). Too tight => false "footprint_lower" (conservative: candle becomes incomplete); too loose => misses small losses,
# which is why "consistent" never verifies on its own. Re-check against more live data before relying on it for anything but vetoing.
VOLUME_ABS_TOL = 0.001
VOLUME_REL_TOL = 0.001


def volume_check(footprint_volume: float, kline_volume: float | None) -> str:
    if kline_volume is None:
        return "kline_missing"
    diff = footprint_volume - kline_volume
    if abs(diff) <= max(VOLUME_ABS_TOL, VOLUME_REL_TOL * kline_volume):
        return "consistent"
    return "footprint_lower" if diff < 0 else "footprint_higher"


def parse_gap_windows(payload: dict[str, Any], id_gaps: int | None) -> tuple[tuple[tuple[int, int], ...] | None, str]:
    """(trade-time windows [prev_ts, next_ts] of every id gap, why-unusable). Windows are returned ONLY when the terminal explicitly confirms
    the history complete and every window is well formed and certain; anything else -> (None, reason) and the caller fails closed.
    Only called when id_gaps > 0; the list length must equal the counter. id_gaps == 0 needs no windows (the counter itself says no hole)."""
    if payload.get("gap_windows_complete") is not True:
        return None, "gap-window history not confirmed complete by the terminal (absent, false or truncated)"
    raw = payload.get("gap_windows")
    if not isinstance(raw, list) or len(raw) != id_gaps:
        return None, "gap windows missing, malformed or inconsistent with the id-gap counter"
    out = []
    for w in raw:
        ids = [w.get(k) if isinstance(w, dict) else None for k in ("first_id", "last_id", "prev_ts", "next_ts")]
        if any(_int(x) is None for x in ids) or ids[0] > ids[1] or ids[2] <= 0:
            return None, "a gap window has missing or malformed fields"
        if w.get("ts_certain") is not True or ids[2] > ids[3]:
            return None, "a gap window has uncertain timestamps"
        out.append((ids[2], ids[3]))
    return tuple(out), ""


def assess_coverage(open_ms: int, close_ms: int, cov_ms: int, id_gaps: int | None, holes: tuple[TimeRange, ...], check: str, rest_gap: str | None = None,
                    gap_windows: tuple[tuple[int, int], ...] | None = None, gap_windows_why: str = "") -> tuple[str, str]:
    """(coverage, reason). `verified` only when no available evidence contradicts completeness AND the terminal's own id-continuity
    counter is 0 (or every id gap is a confirmed trade-time window that this candle does not touch); everything we cannot establish is
    `unverified`, everything we can disprove is `incomplete`. Order matters: disproof first."""
    if open_ms < cov_ms:
        return "incomplete", "candle opened before the terminal began holding trades"
    if check == "footprint_lower":
        return "incomplete", "footprint volume is materially lower than the kline volume"
    if any(int(h.end.timestamp() * 1000) == open_ms or int(h.start.timestamp() * 1000) == close_ms for h in holes):
        return "incomplete", "adjacent to a missing footprint bucket: the boundary candle may be partial"
    # Missing trades have ts in [prev_ts, next_ts] (both observed). Candle holds ts in [open, close): overlap iff open <= next and prev < close.
    # Closed on both window ends = conservative at equal timestamps.
    if gap_windows and any(open_ms <= nxt and prv < close_ms for prv, nxt in gap_windows):
        return "incomplete", "overlaps a historical aggTrade id-gap window: trades are known to be missing in this candle's time range"
    if rest_gap:  # the terminal's own REST backfill / recovery failed: completeness cannot be claimed even if no id gap has been counted yet
        return "unverified", rest_gap
    if id_gaps is None:
        return "unverified", "terminal did not report its aggTrade id-gap counter"
    if id_gaps > 0 and gap_windows is None:
        return "unverified", f"terminal reports {id_gaps} session-wide aggTrade id gap(s) it cannot attribute to candles ({gap_windows_why})"
    if check == "kline_missing":
        return "unverified", "no matching confirmed kline to cross-check volume against"
    if check == "footprint_higher":
        return "unverified", "footprint volume exceeds the kline volume: sources disagree"
    gaps_note = f"{id_gaps} id gap(s), none overlapping this candle (complete gap-window history)" if id_gaps else "0 id gaps reported"
    return "verified", f"after coverage start, {gaps_note}, no adjacent missing bucket, volume consistent with kline (a veto only, not proof)"


def parse_footprint(payload: Any, tf: str, decision_ms: int, limit: int, kline_volumes: dict[int, float] | None = None) -> FootprintSeries:
    """Terminal footprint: candles [{t, trades, ohlc, levels:[[tick_index, bid_vol, ask_vol]]}] built from live aggTrades only.
    `kline_volumes` maps confirmed-kline open_ms -> volume (same timeframe) for the cross-check; None/absent entries mean `kline_missing`."""
    if not isinstance(payload, dict) or not isinstance(payload.get("footprint"), list):
        raise ShapeError("footprint: expected an object with a 'footprint' array")
    step = INTERVAL_MS[tf]
    tick, cov, gaps_n = _fin(payload.get("tick")), _int(payload.get("coverage_start_ms")), _int(payload.get("gaps"))
    if tick is None or tick <= 0:
        raise ShapeError("footprint: missing or invalid 'tick'")
    unavailable = dict(timeframe=tf, available=False, partial=True)
    if payload.get("ready") is not True:
        return FootprintSeries(reason="terminal footprint store is not ready (backfill in progress)", **unavailable)
    if cov is None:
        return FootprintSeries(reason="terminal holds no executed trades yet (coverage_start_ms is null)", **unavailable)
    rows, invalid, skipped_open = [], 0, 0
    for c in payload["footprint"]:
        try:
            t, trades, ohlc, lv = c["t"], c["trades"], c["ohlc"], c["levels"]
            ok = _int(t) is not None and t % step == 0 and _int(trades) is not None and trades >= 0 and isinstance(lv, list)
            ok = ok and (ohlc is None or (isinstance(ohlc, list) and len(ohlc) == 4 and all((_fin(x) or 0) > 0 for x in ohlc)))
            levels = [FootprintLevel(price=round(i * tick, 10), bid_volume=b, ask_volume=a) for i, b, a in lv
                      if _int(i) is not None and _fin(b) is not None and _fin(a) is not None and b >= 0 and a >= 0 and i * tick > 0] if ok else []
            ok = ok and len(levels) == len(lv)
        except (KeyError, TypeError, ValueError):
            ok = False
        if not ok:
            invalid += 1
        elif not is_closed(t, step, decision_ms):
            skipped_open += 1  # forming or future: never confirmed
        else:
            rows.append((t, trades, tuple(levels), tuple(float(x) for x in ohlc) if ohlc else None))
    rows.sort(key=lambda r: r[0])
    warnings = [f"{invalid} invalid footprint candle(s) excluded"] if invalid else []
    if skipped_open:
        warnings.append(f"{skipped_open} forming/future footprint candle(s) excluded")
    windows, windows_why = parse_gap_windows(payload, gaps_n) if gaps_n else (None, "")
    if gaps_n and windows is None:
        warnings.append(f"terminal reports {gaps_n} aggTrade id gap(s) this session (cannot be attributed to a candle: {windows_why})")
    elif gaps_n:
        warnings.append(f"terminal reports {gaps_n} historical aggTrade id gap(s), attributed to candles by trade time; only overlapping candles are incomplete")
    rest_gap = None
    if payload.get("recovery_ok") not in (None, True):  # False or any malformed value: fail closed
        rest_gap = "terminal's last REST trade-gap recovery failed: missing trades may exist that no id-gap counter shows yet"
    elif payload.get("backfill_ok") not in (None, True):
        rest_gap = "terminal's REST trade backfill failed: it holds live-stream trades only, no historical recovery"
    if rest_gap:
        warnings.append(rest_gap)
    window_start = last_closed_open(step, decision_ms) - (limit - 1) * step
    if cov > window_start:
        warnings.append("terminal footprint coverage starts after the requested window (live window only, no historical footprint)")
    if not rows:
        return FootprintSeries(timeframe=tf, available=False, reason="no confirmed footprint candles in the terminal's live window", tick=tick,
                               backend_coverage_start=ms_to_utc(cov), partial=True, id_gaps=gaps_n, warnings=tuple(warnings))
    opens = [r[0] for r in rows]
    missing = missing_ranges(opens, step, max(opens[0], -(-cov // step) * step), last_closed_open(step, decision_ms))
    out = []
    for t, trades, levels, ohlc in rows:
        fp_vol = sum(lv.bid_volume + lv.ask_volume for lv in levels)
        kl_vol = (kline_volumes or {}).get(t)
        check = volume_check(fp_vol, kl_vol)
        coverage, why = assess_coverage(t, t + step, cov, gaps_n, missing, check, rest_gap, windows, windows_why)
        out.append(FootprintCandle(open_time=ms_to_utc(t), close_time=ms_to_utc(t + step), trades=trades, levels=levels, ohlc_from_trades=ohlc,
                                   fully_covered=coverage == "verified", coverage=coverage, coverage_reason=why, footprint_volume=fp_vol,
                                   kline_volume=kl_vol, volume_check=check))
    if any(c.coverage != "verified" for c in out):
        warnings.append(f"{sum(c.coverage == 'incomplete' for c in out)} footprint candle(s) incomplete, "
                        f"{sum(c.coverage == 'unverified' for c in out)} unverified (see per-candle `coverage`)")
    partial = cov > window_start or bool(missing) or gaps_n != 0 or any(c.coverage != "verified" for c in out)
    return FootprintSeries(timeframe=tf, available=True, candles=tuple(out), tick=tick, backend_coverage_start=ms_to_utc(cov), partial=partial,
                           missing_intervals=missing, id_gaps=gaps_n, warnings=tuple(warnings))


# ---------- live context (from the /api/footprint payload; latest value only) ----------
def no_datum(reason: str) -> Datum:
    return Datum(value=None, available=False, reason=reason)


def datum(value: Any, source_ms: Any, retrieved_ms: int, label: str) -> Datum:
    """Latest-value datum with provenance. Missing, undated, future-dated and stale values are all UNAVAILABLE (value=None), never 0."""
    v, s = _fin(value), _int(source_ms)
    if v is None:
        return no_datum(f"{label}: not provided by the terminal")
    if s is None or s <= 0:
        return no_datum(f"{label}: no source timestamp, provenance cannot be established")
    if s > retrieved_ms + FUTURE_SKEW_MS:
        return no_datum(f"{label}: source timestamp is in the future")
    age = max(0, retrieved_ms - s)
    src, ret = ms_to_utc(s), ms_to_utc(retrieved_ms)
    if age > MAX_LIVE_AGE_MS:
        return Datum(value=None, available=False, stale=True, reason=f"{label}: stale ({age} ms old, max {MAX_LIVE_AGE_MS} ms)", source_time=src, retrieved_at=ret, age_ms=age)
    return Datum(value=v, available=True, source_time=src, retrieved_at=ret, age_ms=age)


def parse_order_book(book: Any, retrieved_ms: int) -> OrderBook:
    """Live L2 only (top levels). The terminal has no historical L2; nothing here is back-filled."""
    if book is None:
        return OrderBook(available=False, reason="order book not synced in the terminal (live-only; no historical L2 exists)")
    try:
        bids = tuple((float(p), float(q)) for p, q in book["bids"])
        asks = tuple((float(p), float(q)) for p, q in book["asks"])
        ts = _int(book["ts"])
        ok = bids and asks and ts and all(math.isfinite(x) and x > 0 for lvl in (*bids, *asks) for x in lvl)
        ok = ok and bids[0][0] < asks[0][0]  # not crossed
        ok = ok and all(b[0] < a[0] for a, b in zip(bids, bids[1:]))  # bids strictly descending
        ok = ok and all(a[0] < b[0] for a, b in zip(asks, asks[1:]))  # asks strictly ascending
    except (KeyError, TypeError, ValueError):
        ok, ts, bids, asks = False, None, (), ()
    if not ok:
        return OrderBook(available=False, reason="order book payload invalid (empty, crossed, unsorted, non-positive or undated)")
    age = max(0, retrieved_ms - ts)
    base = dict(source_time=ms_to_utc(ts), retrieved_at=ms_to_utc(retrieved_ms), age_ms=age)
    if ts > retrieved_ms + FUTURE_SKEW_MS or age > MAX_LIVE_AGE_MS:
        return OrderBook(available=False, stale=age > MAX_LIVE_AGE_MS, reason=f"order book stale or future-dated (age {age} ms, max {MAX_LIVE_AGE_MS} ms)", **base)
    return OrderBook(available=True, bids=bids, asks=asks, spread=_fin(book.get("spread")), imbalance_top10=_fin(book.get("imbalance")), **base)


# ---------- /api/liquidations ----------
def parse_liquidations(payload: Any, symbol: str, decision_ms: int, lookback_min: int) -> LiquidationBlock:
    if not isinstance(payload, dict) or not isinstance(payload.get("events"), list) or not isinstance(payload.get("diag"), dict):
        raise ShapeError("liquidations: expected {events: [...], diag: {...}}")
    diag, lo = payload["diag"], decision_ms - lookback_min * 60_000
    stored, cap = _int(diag.get("stored")), _int(diag.get("max_history"))
    evs, bad = [], 0
    for e in payload["events"]:
        try:
            ts, side, p, q, usd = e["ts"], e["side"], _fin(e["price"]), _fin(e["qty"]), _fin(e["usd"])
            if e["symbol"] != symbol:
                continue
            if _int(ts) is None or side not in ("LONG", "SHORT") or not p or not q or not usd or min(p, q, usd) <= 0:
                raise ValueError
        except (KeyError, TypeError, ValueError):
            bad += 1
            continue
        if lo <= ts <= decision_ms:  # point-in-time: nothing observed after the decision
            evs.append(Liquidation(time=ms_to_utc(ts), side=side, price=p, quantity=q, usd=usd))
    evs.sort(key=lambda x: x.time)
    lim = list(LIQ_LIMITATIONS) + ([f"{bad} malformed event(s) skipped"] if bad else [])
    if cap is not None and stored is not None and stored >= cap:
        lim.append("history buffer is full: older events were already evicted")
    return LiquidationBlock(available=True, events=tuple(evs[-MAX_LIQUIDATIONS:]), lookback_minutes=lookback_min, stored_count=stored,
                            buffer_full=None if cap is None or stored is None else stored >= cap, last_event_time=evs[-1].time if evs else None,
                            limitations=tuple(lim))
