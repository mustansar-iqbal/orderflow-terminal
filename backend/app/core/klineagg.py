"""Derived kline intervals.

Binance USDⓈ-M Futures has no native 2m kline. A 2m candle is built from the real 1m candles of its UTC-aligned bucket
(00:00-00:02, 00:02-00:04, ...). Nothing is interpolated: a bucket missing a source minute is reported as partial, never
passed off as complete.

Row layout (Binance order, only as wide as the source): [t, open, high, low, close, volume, takerBuyBase, quoteVol, trades, takerBuyQuote]
"""
from __future__ import annotations

M1 = 60_000
DERIVED: dict[str, int] = {"2m": 2}  # derived interval -> number of 1m source candles
SUM_FIELDS = (5, 6, 7, 8, 9)  # volume, taker-buy base, quote volume, trade count, taker-buy quote


def source_interval(interval: str) -> str:
    """The Binance interval to request/subscribe for `interval` (derived intervals read 1m)."""
    return "1m" if interval in DERIVED else interval


def bucket_start(t: int, n: int) -> int:
    return t - t % (n * M1)


def merge(group: list[list], n: int) -> list:
    """Merge the 1m rows of ONE bucket (ascending, non-empty) into one candle stamped at the bucket start."""
    first, last = group[0], group[-1]
    out = [bucket_start(first[0], n), first[1], max(r[2] for r in group), min(r[3] for r in group), last[4]]
    out += [sum(r[i] for r in group) for i in SUM_FIELDS if i < len(first)]
    return out


def is_partial(present_minutes: set[int], n: int) -> bool:
    """A source minute is missing *before* the latest one we hold (the forming bucket still waiting for its later minute is not partial)."""
    return len(present_minutes) < max(present_minutes) + 1


def aggregate(rows: list[list], n: int, now_ms: int, *, window_edges: bool = False) -> tuple[list[list], list[int]]:
    """1m rows (ascending, deduped) -> (derived candles, bucket starts that are partial).
    window_edges: the rows are a fetched window, so an incomplete first/last bucket is only a truncation artefact and is dropped
    (the still-forming bucket at `now_ms` is always kept)."""
    groups: dict[int, list[list]] = {}
    for r in rows:
        groups.setdefault(bucket_start(r[0], n), []).append(r)
    starts = sorted(groups)
    out, partial = [], []
    for i, b in enumerate(starts):
        g = groups[b]
        mins = {(r[0] - b) // M1 for r in g}
        forming = b + n * M1 > now_ms
        if window_edges and len(g) < n and not forming and i in (0, len(starts) - 1):
            continue
        out.append(merge(g, n))
        if len(g) < n and (not forming or is_partial(mins, n)):
            partial.append(b)  # closed bucket with a missing minute; or forming one whose earlier minute is already missing
    return out, partial


class LiveAgg:
    """Live 1m-kline stream -> forming derived candle, one instance per (symbol, derived interval)."""

    def __init__(self, n: int, keep: int = 16):
        self.n, self.keep = n, keep
        self.rows: dict[int, list] = {}
        self.closed: dict[int, bool] = {}

    def _trim(self) -> None:
        for t in sorted(self.rows)[: -self.keep]:
            del self.rows[t], self.closed[t]

    def seed(self, rows: list[list], now_ms: int) -> None:
        """REST history: fills minutes the stream missed (reconnects). Never overwrites a minute the stream already closed."""
        for r in rows:
            if not self.closed.get(r[0]):
                self.rows[r[0]], self.closed[r[0]] = r, r[0] + M1 <= now_ms
        self._trim()

    def update(self, row: list, closed: bool) -> tuple[list, bool, bool]:
        """Apply one 1m kline event (forming or final). Returns (derived candle, final = its last minute closed, partial = a source minute is missing)."""
        self.rows[row[0]], self.closed[row[0]] = row, closed
        self._trim()
        b = bucket_start(row[0], self.n)
        have = [self.rows[b + i * M1] for i in range(self.n) if b + i * M1 in self.rows]
        mins = {(r[0] - b) // M1 for r in have}
        last_closed = self.closed.get(b + (self.n - 1) * M1, False)
        # final only when EVERY source minute is present and the last one closed: a bucket with a hole is never reported as complete
        return merge(have, self.n), last_closed and len(have) == self.n, is_partial(mins, self.n)
