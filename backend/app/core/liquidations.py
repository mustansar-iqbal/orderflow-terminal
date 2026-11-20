"""Normalisation, validation, dedup and bounded history for Binance `!forceOrder@arr` events.

Binance pushes at most ONE liquidation snapshot per symbol per 1000 ms, so everything stored here is
*observed* data and never a complete record of exchange liquidations."""
from __future__ import annotations

import math
import time
from collections import deque

SOURCE = "binance:!forceOrder@arr"
MAX_HISTORY = 5000


class LiqError(ValueError):
    """Raised for malformed events; the message is surfaced in diagnostics."""


def parse_liquidation(d: object, recv_ms: int) -> dict:
    """Binance order side SELL = a LONG position was force-closed; BUY = a SHORT position was.
    Price is the average fill price (`ap`, falls back to `p`); qty is the filled qty (`z`, falls back to `q`)."""
    if not isinstance(d, dict) or not isinstance(d.get("o"), dict):
        raise LiqError("missing 'o' order object")
    o = d["o"]
    try:
        sym, side = str(o["s"]), str(o["S"]).upper()
        ts = int(o["T"])
        price = float(o.get("ap") or 0) or float(o["p"])
        qty = float(o.get("z") or 0) or float(o["q"])
    except (KeyError, TypeError, ValueError) as e:
        raise LiqError(f"bad field: {type(e).__name__}: {e}") from e
    if side not in ("SELL", "BUY"):
        raise LiqError(f"unknown side {side!r}")
    if not sym or not all(math.isfinite(x) and x > 0 for x in (price, qty, ts)):
        raise LiqError("non-positive or non-finite price/qty/time")
    return {
        "id": f"{sym}|{ts}|{side}|{o.get('ap')}|{o.get('z')}|{o.get('q')}",  # Binance sends no order id
        "ts": ts, "symbol": sym, "side": "LONG" if side == "SELL" else "SHORT", "order_side": side,
        "price": price, "qty": qty, "usd": price * qty, "status": str(o.get("X", "")),
        "ev_ts": int(d.get("E") or ts), "recv": recv_ms, "src": SOURCE,
    }


class LiqStore:
    def __init__(self, maxlen: int = MAX_HISTORY) -> None:
        self.events: deque[dict] = deque(maxlen=maxlen)
        self._ids: set[str] = set()
        self.received = self.processed = self.rejected = self.duplicates = 0
        self.last_error = ""
        self.last_error_ms = 0
        self.last_event_ms = 0  # local receive time of the last accepted event

    def ingest(self, d: object, recv_ms: int | None = None) -> dict | None:
        """Returns the normalised event, or None if rejected/duplicate. Never raises."""
        recv_ms = recv_ms or int(time.time() * 1000)
        self.received += 1
        try:
            ev = parse_liquidation(d, recv_ms)
        except LiqError as e:
            self.rejected += 1
            self.last_error, self.last_error_ms = str(e), recv_ms
            return None
        if ev["id"] in self._ids:
            self.duplicates += 1
            return None
        if len(self.events) == self.events.maxlen:
            self._ids.discard(self.events[0]["id"])
        self.events.append(ev)
        self._ids.add(ev["id"])
        self.processed += 1
        self.last_event_ms = recv_ms
        return ev

    def diag(self) -> dict:
        return {"received": self.received, "processed": self.processed, "rejected": self.rejected,
                "duplicates": self.duplicates, "last_error": self.last_error, "last_error_ms": self.last_error_ms,
                "last_event_ms": self.last_event_ms, "stored": len(self.events), "max_history": self.events.maxlen}


def detect_clusters(events: list[dict], price_dist_pct: float = 0.15, window_ms: int = 15 * 60_000,
                    min_usd: float = 100_000, min_events: int = 3) -> list[dict]:
    """Python twin of frontend `detectClusters` (same rules): single-pass greedy grouping of ONE symbol's
    observed events by volume-weighted centre distance and time gap. Descriptive of observed events only."""
    open_: list[dict] = []
    done: list[dict] = []
    for x in sorted(events, key=lambda e: e["ts"]):
        for c in [c for c in open_ if x["ts"] - c["items"][-1]["ts"] > window_ms]:
            open_.remove(c)
            done.append(c)
        hit = next((c for c in open_ if abs(x["price"] - c["pxw"] / c["usd"]) / (c["pxw"] / c["usd"]) * 100 <= price_dist_pct), None)
        if hit:
            hit["items"].append(x)
            hit["usd"] += x["usd"]
            hit["pxw"] += x["price"] * x["usd"]
        else:
            open_.append({"items": [x], "usd": x["usd"], "pxw": x["price"] * x["usd"]})
    out = []
    for c in done + open_:
        if c["usd"] < min_usd or len(c["items"]) < min_events:
            continue
        long = sum(x["usd"] for x in c["items"] if x["side"] == "LONG")
        prices = [x["price"] for x in c["items"]]
        out.append({"lo": min(prices), "hi": max(prices), "center": c["pxw"] / c["usd"], "usd": c["usd"], "long": long,
                    "short": c["usd"] - long, "n": len(c["items"]), "first": c["items"][0]["ts"], "last": c["items"][-1]["ts"]})
    return out
