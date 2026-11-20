"""Local L2 (market-by-price) book kept in sync per Binance Futures docs:
buffer diffs -> REST snapshot -> drop u < lastUpdateId -> first applied event must satisfy
U <= lastUpdateId <= u -> every later event must have pu == previous u, else resync.
MBP only: no individual order identity is available or implied."""
from __future__ import annotations

import time
from enum import Enum


class BookState(str, Enum):
    WAITING_SNAPSHOT = "waiting_snapshot"
    SYNCED = "synced"


class OrderBook:
    def __init__(self) -> None:
        self.bids: dict[float, float] = {}
        self.asks: dict[float, float] = {}
        self.last_u = 0
        self.state = BookState.WAITING_SNAPSHOT
        self.buffer: list[dict] = []
        self.resyncs = 0
        self.snapshot_id = 0
        self.duplicates = 0  # stale/replayed diffs ignored (u < last_u)
        self.gaps = 0  # pu != last_u -> sequence hole -> resync
        self.last_update_ms = 0  # local time of the last accepted diff/snapshot (stale-data detection)

    def reset(self) -> None:
        self.bids.clear()
        self.asks.clear()
        self.buffer.clear()
        self.state = BookState.WAITING_SNAPSHOT
        self.last_u = 0

    def load_snapshot(self, snap: dict) -> bool:
        """Apply REST snapshot + buffered diffs. False => caller must refetch snapshot."""
        self.bids = {float(p): float(q) for p, q in snap["bids"] if float(q) > 0}
        self.asks = {float(p): float(q) for p, q in snap["asks"] if float(q) > 0}
        self.snapshot_id = snap["lastUpdateId"]
        self.last_u = self.snapshot_id
        buffered, self.buffer = self.buffer, []
        first = True
        for ev in buffered:
            if ev["u"] < self.snapshot_id:
                continue
            if first:
                if not (ev["U"] <= self.snapshot_id <= ev["u"]):
                    self.reset_to_waiting()
                    return False
                first = False
            elif ev["pu"] != self.last_u:
                self.reset_to_waiting()
                return False
            self._apply(ev)
        self.state = BookState.SYNCED
        self.last_update_ms = int(time.time() * 1000)
        return True

    def reset_to_waiting(self) -> None:
        self.resyncs += 1
        self.reset()

    def on_diff(self, ev: dict) -> bool:
        """Returns False when a sequence gap forces a resync (caller must refetch snapshot)."""
        if self.state is BookState.WAITING_SNAPSHOT:
            self.buffer.append(ev)
            if len(self.buffer) > 5000:
                self.buffer.pop(0)
            return True
        if ev["u"] < self.last_u:
            self.duplicates += 1
            return True  # stale/duplicate
        if ev["pu"] != self.last_u:
            self.gaps += 1
            self.reset_to_waiting()
            self.buffer.append(ev)
            return False
        self._apply(ev)
        return True

    def _apply(self, ev: dict) -> None:
        for side, book in (("b", self.bids), ("a", self.asks)):
            for p, q in ev[side]:
                p, q = float(p), float(q)
                if q == 0:
                    book.pop(p, None)
                else:
                    book[p] = q
        self.last_u = ev["u"]
        self.last_update_ms = int(time.time() * 1000)

    def top(self, n: int) -> tuple[list[list[float]], list[list[float]]]:
        bids = sorted(self.bids.items(), reverse=True)[:n]
        asks = sorted(self.asks.items())[:n]
        return [list(x) for x in bids], [list(x) for x in asks]

    def crossed(self) -> bool:
        return bool(self.bids and self.asks and max(self.bids) >= min(self.asks))

    def imbalance(self, n: int = 10) -> float | None:
        b, a = self.top(n)
        bv, av = sum(q for _, q in b), sum(q for _, q in a)
        return (bv - av) / (bv + av) if bv + av else None
