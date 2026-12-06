"""Deterministic snapshot -> compact evidence packets for the agents. No model call, no I/O, no clock.

* Every packet carries snapshot_id / schema_version / decision_time and a `source_ids` list; agents must cite those ids and the code rejects any
  other id, so each conclusion is traceable to a real snapshot section.
* Footprint candles are split by coverage BEFORE a model sees them: only `verified` candles expose per-level data. `incomplete` candles show
  partial totals (no delta) and `unverified` candles show nothing but counts, so unreliable footprint cannot become directional evidence.
* Nothing is computed that the snapshot does not carry (no RSI/EMA/ATR/CVD): agents get raw closed candles and are told indicators are absent.
"""
from __future__ import annotations

import json
from typing import Any

from orderflow_ai.analysis_schemas import SnapshotQuality, TimeframeQuality
from orderflow_ai.snapshot import MarketSnapshot, TimeframeData

MIN_CANDLES = 20  # fewer closed candles than this on any timeframe = essential data missing
TREND_TFS = {"4h": 40, "1h": 48, "15m": 48}
STRUCTURE_TFS = {"1m": 40, "2m": 30, "3m": 30, "5m": 40, "15m": 48}
MOMENTUM_TFS = {tf: 30 for tf in ("1m", "2m", "3m", "5m", "15m", "1h", "4h")}
DIGEST_TFS = {"5m": 24, "15m": 24, "1h": 24, "4h": 12}
FOOTPRINT_TFS = ("1m", "5m", "15m")  # footprint detail is sent for these only (token bound); all timeframes are still counted in quality
INDICATORS_ABSENT = ("The snapshot carries NO indicators and no absorption signal (no RSI, EMA, SMA, VWAP, ADX, ATR, MACD, CVD, absorption). "
                     "Do not state, estimate or compare against them; mention them only to say they are unavailable.")


def _tf(snap: MarketSnapshot) -> dict[str, TimeframeData]:
    return {t.timeframe: t for t in snap.timeframes}


def _r(x: float | None, n: int = 4) -> float | None:
    return None if x is None else round(x, n)


def _iso(t: Any) -> str:
    return t.strftime("%Y-%m-%dT%H:%M:%SZ")


def header(snap: MarketSnapshot) -> dict[str, Any]:
    return {"snapshot_id": snap.snapshot_id, "schema_version": snap.schema_version, "decision_time": _iso(snap.decision_time)}


# ---------- quality / gating ----------
def snapshot_quality(snap: MarketSnapshot) -> SnapshotQuality:
    rows, notes = [], []
    for t in snap.timeframes:
        cov = [c.coverage for c in t.footprint.candles]
        rows.append(TimeframeQuality(
            timeframe=t.timeframe, candles_available=t.candles.available, candle_count=len(t.candles.candles), candles_complete=t.candles.complete,
            candles_stale=t.candles.stale, footprint_verified=cov.count("verified"), footprint_incomplete=cov.count("incomplete"),
            footprint_unverified=cov.count("unverified"), footprint_id_gaps=t.footprint.id_gaps,
            footprint_missing_buckets=sum(m.missing_count for m in t.footprint.missing_intervals)))
    c = snap.context
    gaps = max((r.footprint_id_gaps or 0 for r in rows), default=0)
    if gaps and not any(r.footprint_verified for r in rows):
        notes.append(f"terminal reports {gaps} session-wide aggTrade id gap(s): footprint cannot be verified")
    elif gaps:
        notes.append(f"terminal reports {gaps} historical aggTrade id gap(s): only footprint candles outside the gap windows are verified")
    if not c.order_book.available or c.order_book.stale:
        notes.append("order book unavailable or stale: " + (c.order_book.reason or "stale"))
    notes += [c.funding.rate.reason or "funding is latest-only, no history", *c.liquidations.limitations[:2]]
    return SnapshotQuality(timeframes=tuple(rows), last_price_available=c.last_price.available, order_book_available=c.order_book.available and not c.order_book.stale,
                           liquidations_available=c.liquidations.available, feed_ok=c.feed.feed_ok, snapshot_errors=snap.errors[:5], notes=tuple(notes[:8]))


def preflight(snap: MarketSnapshot) -> tuple[str, ...]:
    """Reasons the snapshot cannot support analysis at all (empty = proceed). Footprint is NOT essential: the orderflow agent reports insufficient_data."""
    why = []
    by = _tf(snap)
    for tf in MOMENTUM_TFS:
        t = by.get(tf)
        if t is None or not t.candles.available:
            why.append(f"{tf} candles unavailable")
        elif t.candles.stale:
            why.append(f"{tf} candles stale")
        elif len(t.candles.candles) < MIN_CANDLES:
            why.append(f"{tf} has only {len(t.candles.candles)} closed candles (< {MIN_CANDLES})")
    if not snap.context.last_price.available:
        why.append("last price unavailable or stale")
    if snap.context.feed.feed_ok is False:
        why.append("terminal feed is unhealthy")
    return tuple(why)


def _fp_detail_sent(t: TimeframeData) -> bool:
    """True when footprint evidence for this timeframe is actually placed in the model packet (see `footprint_packet`). Only then may an fp_* id be cited."""
    return t.timeframe in FOOTPRINT_TFS and t.footprint.available


# What each agent's input actually contains (single source of truth for BOTH the packet builders and the citation guard):
# role -> (candle plan, live_context included, footprint detail included).
ROLE_INPUT: dict[str, tuple[dict[str, int], bool, bool]] = {
    "trend": (TREND_TFS, False, False), "structure": (STRUCTURE_TFS, False, False), "momentum": (MOMENTUM_TFS, True, False),
    "orderflow": ({}, True, True), "bull": (DIGEST_TFS, True, True), "bear": (DIGEST_TFS, True, True), "trader": (DIGEST_TFS, True, True)}


def role_source_ids(snap: MarketSnapshot, role: str) -> dict[str, list[str]]:
    plan, live, footprint = ROLE_INPUT[role]
    return source_ids(snap, plan=plan, live=live, footprint=footprint)


def source_ids(snap: MarketSnapshot, *, plan: dict[str, int] | None = None, live: bool = True, footprint: bool = True) -> dict[str, list[str]]:
    """{'reliable': [...], 'incomplete': [...], 'unverified': [...]}. Only `reliable` may support a directional conclusion.
    An id exists only if the receiving agent was shown the matching evidence (per-agent: pass that agent's plan / live / footprint flags; no args = everything):
    candles:TF only for timeframes with candle rows in the packet, fp_* only for timeframes whose footprint detail is in the packet, live ids only when the
    packet carries live_context, and `liquidations` only when real events exist and then only as `incomplete` (informational context: an empty list is absence of
    observation, never confirmed zero activity, and the observed-only feed can never prove a directional conclusion)."""
    c, rel, inc, unv = snap.context, [], [], []
    for t in snap.timeframes:
        if (plan is None or t.timeframe in plan) and t.candles.available and t.candles.candles:
            rel.append(f"candles:{t.timeframe}")
        cov = {x.coverage for x in t.footprint.candles} if footprint and _fp_detail_sent(t) else set()
        if "verified" in cov:
            rel.append(f"fp_verified:{t.timeframe}")
        if "incomplete" in cov:
            inc.append(f"fp_incomplete:{t.timeframe}")
        if "unverified" in cov:
            unv.append(f"fp_unverified:{t.timeframe}")
    for name, ok in (("price:last", c.last_price.available), ("price:mark", c.mark_price.available), ("funding", c.funding.rate.available),
                     ("book", c.order_book.available and not c.order_book.stale)):
        if ok and live:
            rel.append(name)
    if live and c.liquidations.available and c.liquidations.events:  # the feed is observed-only (memory-only, gaps unknowable): context, never reliable directional evidence
        inc.append("liquidations")
    return {"reliable": rel, "incomplete": inc, "unverified": unv}


# ---------- packets ----------
def candle_rows(snap: MarketSnapshot, plan: dict[str, int]) -> dict[str, Any]:
    """Closed candles only (CandleSeries.candles; `provisional` is never included). Row: [open_time, o, h, l, c, volume]."""
    out = {}
    for tf, n in plan.items():
        t = _tf(snap).get(tf)
        out[tf] = [[_iso(c.open_time), c.open, c.high, c.low, c.close, _r(c.volume, 3)] for c in (t.candles.candles[-n:] if t and t.candles.available else ())]
    return out


def live_context(snap: MarketSnapshot) -> dict[str, Any]:
    c = snap.context
    d = lambda x: x.value if x.available else {"unavailable": x.reason}  # noqa: E731
    book: dict[str, Any] = {"unavailable": c.order_book.reason or "stale"}
    if c.order_book.available and not c.order_book.stale:
        book = {"live_only": True, "age_ms": c.order_book.age_ms, "spread": c.order_book.spread, "imbalance_top10": _r(c.order_book.imbalance_top10),
                "best_bids": c.order_book.bids[:3], "best_asks": c.order_book.asks[:3]}
    liq: dict[str, Any] = {"unavailable": c.liquidations.reason}
    if c.liquidations.available:
        ev = c.liquidations.events
        # no events -> null totals: 0 USD would read as confirmed zero liquidation activity, which the observed-only feed cannot establish
        liq = {"observed_only": True, "evidence_status": "INFORMATIONAL CONTEXT ONLY: incomplete observed-only data, never reliable directional evidence",
               "lookback_minutes": c.liquidations.lookback_minutes, "events": len(ev),
               "long_liquidated_usd": _r(sum(e.usd for e in ev if e.side == "LONG"), 0) if any(e.side == "LONG" for e in ev) else None,
               "short_liquidated_usd": _r(sum(e.usd for e in ev if e.side == "SHORT"), 0) if any(e.side == "SHORT" for e in ev) else None,
               "limitations": list(c.liquidations.limitations), "note": "an empty or short list does NOT prove no liquidations occurred"}
    return {"last_price": d(c.last_price), "mark_price": d(c.mark_price), "index_price": d(c.index_price), "best_bid": d(c.best_bid), "best_ask": d(c.best_ask),
            "funding": {"latest_only": True, "rate": d(c.funding.rate), "next_funding_time": _iso(c.funding.next_funding_time) if c.funding.next_funding_time else None},
            "order_book": book, "liquidations": liq, "feed_ok": c.feed.feed_ok}


def forming_context(snap: MarketSnapshot) -> dict[str, Any]:
    """Price context only: the still-forming candle per timeframe. It is NOT a confirmed candle and must not be used as a trigger."""
    return {t.timeframe: [t.candles.provisional.open, t.candles.provisional.high, t.candles.provisional.low, t.candles.provisional.close]
            for t in snap.timeframes if t.candles.provisional}


def footprint_packet(snap: MarketSnapshot) -> dict[str, Any]:
    out = {}
    for t in snap.timeframes:
        fp, cs = t.footprint, t.footprint.candles
        item: dict[str, Any] = {"available": fp.available, "reason": fp.reason, "id_gaps_session_wide": fp.id_gaps, "partial": fp.partial,
                                "verified": sum(c.coverage == "verified" for c in cs), "incomplete": sum(c.coverage == "incomplete" for c in cs),
                                "unverified": sum(c.coverage == "unverified" for c in cs), "missing_buckets": sum(m.missing_count for m in fp.missing_intervals)}
        if _fp_detail_sent(t):
            ver = [c for c in cs if c.coverage == "verified"][-5:]
            item["verified_candles"] = [{"open": _iso(c.open_time), "total": _r(c.footprint_volume, 3), "delta_buy_minus_sell": _r(sum(l.ask_volume - l.bid_volume for l in c.levels), 3),
                                         "top_levels": [[l.price, _r(l.bid_volume, 3), _r(l.ask_volume, 3)] for l in sorted(c.levels, key=lambda x: -(x.bid_volume + x.ask_volume))[:3]]} for c in ver]
            item["incomplete_candles_partial_only"] = [{"open": _iso(c.open_time), "captured_volume": _r(c.footprint_volume, 3), "kline_volume": c.kline_volume,
                                                        "note": "INCOMPLETE: partial trades only, not confirmed volume, no delta given"} for c in [c for c in cs if c.coverage == "incomplete"][-3:]]
            item["unverified_candles"] = "level data withheld: coverage cannot be verified" if item["unverified"] else None
        out[t.timeframe] = item
    return out


def analyst_packet(snap: MarketSnapshot, plan: dict[str, int], *, live: bool = False, forming: bool = False) -> str:
    d: dict[str, Any] = {**header(snap), "closed_candles": candle_rows(snap, plan), "indicators": INDICATORS_ABSENT,
         "source_ids": source_ids(snap, plan=plan, live=live, footprint=False)}
    if live:
        d["live_context"] = live_context(snap)
    if forming:
        d["forming_candle_price_context_only"] = forming_context(snap)
    return json.dumps(d, separators=(",", ":"), default=str)


def orderflow_packet(snap: MarketSnapshot) -> str:
    return json.dumps({**header(snap), "footprint": footprint_packet(snap), "live_context": live_context(snap), "source_ids": role_source_ids(snap, "orderflow"),
                       "last_closed_1m_close": next((t.candles.candles[-1].close for t in snap.timeframes if t.timeframe == "1m" and t.candles.candles), None),
                       "rules": "Only `reliable` source ids may support a direction. Never infer orderflow from candle volume."}, separators=(",", ":"), default=str)


def digest_packet(snap: MarketSnapshot) -> str:
    """The SAME string goes to the bull and bear researchers (and the trader)."""
    return json.dumps({**header(snap), "closed_candles": candle_rows(snap, DIGEST_TFS), "forming_candle_price_context_only": forming_context(snap),
                       "live_context": live_context(snap), "footprint_coverage": footprint_packet(snap), "indicators": INDICATORS_ABSENT, "source_ids": role_source_ids(snap, "bull")},
                      separators=(",", ":"), default=str)
