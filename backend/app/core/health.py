"""Market-data health: WebSocket and Binance REST are reported separately, then combined into one overall status.

HEALTHY       WebSocket connected + fresh, and every critical REST-fed source is healthy.
DEGRADED      WebSocket connected but its events are stale, OR the WebSocket is fine but the last REST call failed, the order book is
              unsynced/stale, chart history failed, or a trade backfill / gap recovery failed. Live trades may still be arriving.
DISCONNECTED  The WebSocket market feed is down (not connected).

`feed_ok` (WebSocket freshness only) is kept for compatibility and is NOT evidence that the whole system is healthy.
Pure functions over plain dicts: no I/O, no clock, so every state is unit-testable."""
from __future__ import annotations

from typing import Any

BOOK_STALE_MS = 15_000  # same freshness bound the S/R engine applies to the book


def engine_health(eng: Any, now_ms: int) -> dict:
    """Per-symbol REST-fed state. `eng` is a SymbolEngine; only bounded, classified information is exposed."""
    book_age = now_ms - eng.book.last_update_ms if eng.book.last_update_ms else None
    synced = eng.book.state.value == "synced"
    book = "stale" if synced and (book_age is None or book_age > BOOK_STALE_MS) else ("synced" if synced else "unsynced")
    backfill = "pending" if eng.backfill_ok is None else ("ok" if eng.backfill_ok else "failed")
    recovery = "n/a" if eng.recovery_ok is None else ("ok" if eng.recovery_ok else "failed")
    return {
        "book": {"status": book, "state": eng.book.state.value, "age_ms": book_age, "error": eng.book_error[:200] or None,
                 "error_kind": eng.book_error_kind or None, "consecutive_failures": eng.book_failures, "retry_in_s": round(eng.book_retry_in_s, 1)},
        "backfill": {"status": backfill, "error": eng.backfill_error[:200] or None},
        "recovery": {"status": recovery, "error": eng.recovery_error[:200] or None},
        "trade_id_gaps": eng.store.gaps, "missing_trades": eng.store.missing_trades,
        # informational only (never changes status): past id holes affect the footprint candles in their windows, not the current feed
        "historical_gap_windows": len(eng.store.gap_windows), "gap_windows_complete": eng.store.gap_windows_complete,
    }


def combine(*, upstream_connected: dict[str, bool], last_event_age_s: float | None, stale_after_s: float, rest: dict,
            history: dict, engines: dict[str, dict]) -> dict:
    up = bool(upstream_connected) and all(upstream_connected.values())
    fresh = last_event_age_s is None or last_event_age_s < stale_after_s
    ws_status = "connected" if up and fresh else ("stale" if up else "disconnected")
    ws = {"status": ws_status, "market": bool(upstream_connected.get("market")), "public": bool(upstream_connected.get("public")),
          "last_event_age_s": last_event_age_s}

    def worst(values: list[str], order: list[str], none: str) -> str:
        return max(values, key=order.index) if values else none

    book = worst([e["book"]["status"] for e in engines.values()], ["synced", "stale", "unsynced"], "n/a")
    backfill = worst([("failed" if "failed" in (e["backfill"]["status"], e["recovery"]["status"]) else e["backfill"]["status"]) for e in engines.values()],
                     ["ok", "pending", "failed"], "n/a")
    comps = {
        "websocket": ws,
        "rest": rest,
        "order_book": {"status": book, "symbols": {s: e["book"] for s, e in engines.items()}},
        "history": history,
        "backfill": {"status": backfill, "symbols": {s: {"backfill": e["backfill"], "recovery": e["recovery"], "trade_id_gaps": e["trade_id_gaps"],
                                                          "missing_trades": e["missing_trades"],
                                                          "historical_gap_windows": e["historical_gap_windows"],
                                                          "gap_windows_complete": e["gap_windows_complete"]} for s, e in engines.items()}},
    }
    reasons = []
    if rest["status"] == "unavailable":
        err = rest.get("last_error") or {}
        reasons.append(f"binance_rest: {err.get('classification', 'unavailable')}" + (f" (HTTP {err['upstream_status']})" if err.get("upstream_status") else ""))
    if book in ("stale", "unsynced"):
        reasons.append(f"order_book: {book}")
    if history["status"] == "unavailable":
        reasons.append("history: candle history unavailable")
    if backfill == "failed":
        reasons.append("trade_backfill_or_recovery: failed (footprint coverage incomplete)")
    if ws_status != "connected":
        reasons.insert(0, f"websocket: {ws_status}")
    status = "DISCONNECTED" if ws_status == "disconnected" else ("DEGRADED" if reasons else "HEALTHY")
    # not a health reason: lets a consumer tell historical holes apart from a current feed failure
    quality = [f"{s}: {e['trade_id_gaps']} historical aggTrade id gap(s), {e['missing_trades']} trade(s) missing"
               + ("" if e["gap_windows_complete"] else " (gap-window history truncated)") for s, e in engines.items() if e["trade_id_gaps"]]
    return {"status": status, "reasons": reasons, "data_quality_warnings": quality, **comps}
