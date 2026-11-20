"""Liquidity & S/R confluence engine (backend-side, per symbol).

Evidence classes (never mixed up in the output):
  OBSERVED  : order-book levels (MBP L2 sampled ~1 Hz), aggTrade executions, !forceOrder events (snapshot-throttled,
              incomplete), closed OHLCV candles, footprint volume-by-price of trades we actually hold.
  DERIVED   : notionals, ratios, persistence, added/removed liquidity, touches, normalised 0..1 component scores.
  HEURISTIC : zone merging, classification (support/resistance/liquidity/mixed), strength labels.
A resting order is NOT executed volume and NOT confirmed support/resistance: walls are tracked for persistence
and removal, and every zone is only a *potential* level."""
from __future__ import annotations

import math
from collections import deque
from statistics import median

WEIGHTS = {"book": 0.30, "trades": 0.25, "liq": 0.20, "history": 0.15, "profile": 0.10}
SOURCES = tuple(WEIGHTS)
LABELS = {"S": "Potential Support", "R": "Potential Resistance", "L": "Liquidity Cluster", "M": "Mixed / Neutral Zone"}
clamp01 = lambda x: max(0.0, min(1.0, x))  # noqa: E731


def bin_of(price: float, w: float) -> int:
    return math.floor(price / w + 1e-9)


class BookLiquidity:
    """Aggregates sampled L2 levels into price bins and tracks walls: relative size, persistence, added/removed."""

    def __init__(self, bin_w: float, wall_mult: float = 4.0, min_wall_usd: float = 100_000, range_pct: float = 3.0,
                 change_frac: float = 0.3, window_ms: int = 600_000) -> None:
        self.w, self.wall_mult, self.min_wall_usd, self.range_pct = bin_w, wall_mult, min_wall_usd, range_pct
        self.change_frac, self.window_ms = change_frac, window_ms
        self.state: dict[tuple[str, int], dict] = {}
        self.events: deque[tuple[int, str, int, float, float]] = deque(maxlen=2000)  # (ts, side, bin, +-usd, ...)
        self.median_usd = 0.0
        self.mid = 0.0
        self.last_ms = 0

    def sample(self, bids: list[list[float]], asks: list[list[float]], now: int) -> None:
        if not bids or not asks:
            return
        self.mid = mid = (bids[0][0] + asks[0][0]) / 2
        cur: dict[tuple[str, int], float] = {}
        for side, lv in (("bid", bids), ("ask", asks)):
            for p, q in lv:
                if abs(p - mid) / mid * 100 <= self.range_pct:
                    k = (side, bin_of(p, self.w))
                    cur[k] = cur.get(k, 0.0) + p * q  # notional of RESTING size, not traded volume
        self.median_usd = median(cur.values()) if cur else 0.0
        thr = max(self.wall_mult * self.median_usd, self.min_wall_usd)
        for k, usd in cur.items():
            st = self.state.get(k)
            if st is None:
                st = self.state[k] = {"usd": 0.0, "wall_since": None}
            prev = st["usd"]
            if st["wall_since"] is not None and prev > 0:
                if usd <= prev * (1 - self.change_frac):
                    self.events.append((now, "pull", k[1], k[0], prev - usd))
                elif usd >= prev * (1 + self.change_frac):
                    self.events.append((now, "stack", k[1], k[0], usd - prev))
            if usd >= thr and st["wall_since"] is None:
                st["wall_since"] = now
            elif usd < 0.5 * thr:  # hysteresis: a dip just under the threshold doesn't reset persistence
                st["wall_since"] = None
            st["usd"] = usd
        for k in [k for k in self.state if k not in cur]:  # level vanished entirely (or left the range)
            st = self.state.pop(k)
            if st["wall_since"] is not None:
                self.events.append((now, "pull", k[1], k[0], st["usd"]))
        self.last_ms = now

    def threshold(self) -> float:
        return max(self.wall_mult * self.median_usd, self.min_wall_usd)

    def walls(self) -> list[tuple[str, int]]:
        return [k for k, s in self.state.items() if s["wall_since"] is not None]

    def zone(self, lo: float, hi: float, now: int) -> dict:
        b0, b1 = bin_of(lo, self.w), math.ceil(hi / self.w - 1e-9) - 1
        keys = [k for k in self.state if b0 <= k[1] <= b1]
        bid = sum(self.state[k]["usd"] for k in keys if k[0] == "bid")
        ask = sum(self.state[k]["usd"] for k in keys if k[0] == "ask")
        since = [self.state[k]["wall_since"] for k in keys if self.state[k]["wall_since"] is not None]
        ev = [e for e in self.events if b0 <= e[2] <= b1 and now - e[0] <= self.window_ms]
        added = sum(e[4] for e in ev if e[1] == "stack")
        removed = sum(e[4] for e in ev if e[1] == "pull")
        nb = b1 - b0 + 1
        ratio = ((bid + ask) / nb) / self.median_usd if self.median_usd else 0.0
        return {"bid_usd": bid, "ask_usd": ask, "total_usd": bid + ask, "rel_size": ratio,
                "persist_ms": (now - min(since)) if since else 0, "added_usd": added, "removed_usd": removed,
                "stacks": sum(e[1] == "stack" for e in ev), "pulls": sum(e[1] == "pull" for e in ev),
                "is_wall": bool(since)}


class TradeFlow:
    """Large executed aggTrades (real executions, not resting orders), with price reaction after execution."""

    def __init__(self, min_usd: float = 100_000, window_ms: int = 1_800_000, maxlen: int = 3000, react_ms: int = 60_000):
        self.min_usd, self.window_ms, self.react_ms = min_usd, window_ms, react_ms
        self.large: deque[tuple[int, float, float, bool]] = deque(maxlen=maxlen)  # ts, price, usd, is_buy
        self.seen = 0
        self.trail: deque[tuple[int, float]] = deque(maxlen=7200)  # 1 Hz mid/last price samples

    def add(self, ts: int, price: float, qty: float, is_buy: bool) -> bool:
        self.seen += 1
        usd = price * qty
        if usd >= self.min_usd:
            self.large.append((ts, price, usd, is_buy))
            return True
        return False

    def mark_price(self, ts: int, price: float) -> None:
        if not self.trail or ts > self.trail[-1][0]:
            self.trail.append((ts, price))

    def _price_at(self, ts: int) -> float | None:
        for t, p in self.trail:
            if t >= ts:
                return p
        return None

    def zone(self, lo: float, hi: float, now: int) -> dict:
        ev = [e for e in self.large if lo <= e[1] < hi and now - e[0] <= self.window_ms]
        buy = sum(e[2] for e in ev if e[3])
        sell = sum(e[2] for e in ev if not e[3])
        react = []
        for ts, price, _, is_buy in ev:
            if ts + self.react_ms <= now and (p2 := self._price_at(ts + self.react_ms)) is not None:
                react.append((1 if is_buy else -1) * (p2 - price) / price * 1e4)  # bps, + = price followed the aggressor
        return {"buy_usd": buy, "sell_usd": sell, "net_delta_usd": buy - sell, "n": len(ev),
                "n_buy": sum(e[3] for e in ev), "n_sell": sum(not e[3] for e in ev), "repeated": len(ev) >= 2,
                "reaction_bps": (sum(react) / len(react)) if react else None, "reaction_n": len(react)}

    def totals(self, now: int) -> tuple[float, int]:
        ev = [e for e in self.large if now - e[0] <= self.window_ms]
        return sum(e[2] for e in ev), len(ev)


def liq_zone(clusters: list[dict], events: list[dict], lo: float, hi: float) -> dict:
    """Observed liquidation events inside [lo, hi). Incomplete by construction (forceOrder is snapshot-throttled)."""
    ev = [e for e in events if lo <= e["price"] < hi]
    cl = [c for c in clusters if c["hi"] >= lo and c["lo"] < hi]
    long = sum(e["usd"] for e in ev if e["side"] == "LONG")
    short = sum(e["usd"] for e in ev if e["side"] == "SHORT")
    return {"long_usd": long, "short_usd": short, "total_usd": long + short, "n": len(ev), "n_clusters": len(cl),
            "price_lo": min((e["price"] for e in ev), default=None), "price_hi": max((e["price"] for e in ev), default=None),
            "first_ms": min((e["ts"] for e in ev), default=None), "last_ms": max((e["ts"] for e in ev), default=None),
            "center": (sum(e["price"] * e["usd"] for e in ev) / (long + short)) if ev else None}


# ---------------- zone assembly ----------------
def merge_intervals(items: list[tuple[float, float, str]], gap: float, max_width: float) -> list[dict]:
    """Merge overlapping/adjacent candidate intervals (within `gap`) unless the result would exceed `max_width`."""
    out: list[dict] = []
    for lo, hi, src in sorted(items):
        if out and lo <= out[-1]["hi"] + gap and max(hi, out[-1]["hi"]) - out[-1]["lo"] <= max_width:
            z = out[-1]
            z["hi"] = max(z["hi"], hi)
            z["src"].add(src)
        else:
            out.append({"lo": lo, "hi": hi, "src": {src}})
    return out


def combine(components: dict[str, float | None], weights: dict[str, float]) -> tuple[float, float, dict[str, float]]:
    """Weighted mean over AVAILABLE sources only. Returns (score 0..1, coverage = sum of available base weights,
    effective weights). Unavailable sources (None) are excluded and weights renormalised - never counted as zero."""
    avail = {k: weights[k] for k, v in components.items() if v is not None and weights.get(k, 0) > 0}
    tot = sum(avail.values())
    if tot <= 0:
        return 0.0, 0.0, {}
    eff = {k: w / tot for k, w in avail.items()}
    return sum(eff[k] * components[k] for k in eff), tot / sum(weights.values()), eff  # type: ignore[operator]


def strength_of(score: float, coverage: float) -> str:
    s = "strong" if score >= 0.6 else "moderate" if score >= 0.33 else "weak"
    cap = "weak" if coverage < 0.3 else "moderate" if coverage < 0.5 else "strong"  # thin data can't claim strength
    return min(s, cap, key={"weak": 0, "moderate": 1, "strong": 2}.get)


def classify(price: float, lo: float, hi: float, ev: dict, comp: dict[str, float | None]) -> tuple[str, float]:
    """Heuristic: signed evidence (+1 support-like .. -1 resistance-like) from location, side-specific book liquidity,
    executed-trade imbalance and historical swing type; contradictions yield neutral/liquidity zones."""
    votes: list[tuple[float, float]] = [(0.4, 1.0 if price > hi else -1.0 if price < lo else 0.0)]
    b = ev["book"]
    if b and b["total_usd"] > 0:
        votes.append((0.3, (b["bid_usd"] - b["ask_usd"]) / b["total_usd"]))
    t = ev["trades"]
    if t and t["buy_usd"] + t["sell_usd"] > 0:
        votes.append((0.15, t["net_delta_usd"] / (t["buy_usd"] + t["sell_usd"])))
    h = ev["history"]
    if h and h["swing_lows"] + h["swing_highs"] > 0:
        votes.append((0.15, (h["swing_lows"] - h["swing_highs"]) / (h["swing_lows"] + h["swing_highs"])))
    bias = sum(w * v for w, v in votes) / sum(w for w, _ in votes)
    if lo <= price <= hi:
        return "M", bias
    if bias >= 0.3:
        return "S", bias
    if bias <= -0.3:
        return "R", bias
    return ("L" if max(comp.get("book") or 0, comp.get("liq") or 0) >= 0.4 else "M"), bias


def invalidation_side(side: str, lo: float, hi: float, price: float, buf_pct: float) -> bool:
    """True when price has moved through the far edge of the zone by more than the buffer."""
    return (side == "S" and price < lo * (1 - buf_pct / 100)) or (side == "R" and price > hi * (1 + buf_pct / 100))


class ZoneRegistry:
    """Keeps zone identity across recomputes: created time, last-change time, invalidation (polarity flips)."""

    def __init__(self, buf_pct: float = 0.1) -> None:
        self.prev: list[dict] = []
        self.buf_pct = buf_pct
        self._n = 0

    def update(self, zones: list[dict], price: float, now: int) -> list[dict]:
        old, used = self.prev, set()
        for z in zones:
            m = next((o for o in old if id(o) not in used and o["lo"] < z["hi"] and z["lo"] < o["hi"]), None)
            if m:
                used.add(id(m))
                z.update(id=m["id"], created_ms=m["created_ms"], invalidated_ms=m.get("invalidated_ms"), anchor=m["anchor"],
                         prev_kind=m["kind"] if m["kind"] != z["kind"] else m.get("prev_kind"))
            else:
                self._n += 1
                z.update(id=f"z{now}-{self._n}", created_ms=now, invalidated_ms=None, anchor=z["kind"], prev_kind=None)
            if invalidation_side(z["anchor"], z["lo"], z["hi"], price, self.buf_pct):
                z["invalidated_ms"] = now  # price broke through; polarity flip is re-derived from location next cycle
                z["anchor"] = "R" if z["anchor"] == "S" else "S"
            elif z["anchor"] in ("M", "L") and z["kind"] in ("S", "R"):
                z["anchor"] = z["kind"]
            z["updated_ms"] = now
            z["status"] = "intact" if z["invalidated_ms"] is None else "invalidated"
        self.prev = zones
        return zones


class ZoneEngine:
    """Per-symbol aggregator. Book/trade state is updated incrementally (O(1) per event / O(levels) per 1 Hz sample);
    history and volume profile are refreshed on their own slow cadence; `compute` only assembles bounded data."""

    def __init__(self, tick: float, ref_price: float, *, large_trade_usd: float = 100_000, liq_ref_usd: float = 500_000,
                 range_pct: float = 3.0, weights: dict[str, float] | None = None, max_zones: int = 14) -> None:
        self.tick, self.range_pct, self.liq_ref_usd, self.max_zones = tick, range_pct, liq_ref_usd, max_zones
        self.w = max(tick, round(ref_price * 0.0004 / tick) * tick)  # bin width ~4 bps, tick aligned
        self.weights = dict(weights or WEIGHTS)
        self.book = BookLiquidity(self.w, range_pct=range_pct, min_wall_usd=large_trade_usd)
        self.flow = TradeFlow(min_usd=large_trade_usd)
        self.registry = ZoneRegistry()
        self.hist: list[dict] | None = None  # None = never loaded (source unavailable)
        self.hist_ms = 0
        self.profile: dict[int, float] | None = None
        self.profile_cov_ms = 0
        self.last_msg: dict | None = None

    # ---- inputs ----
    def set_history(self, zones: list[dict] | None, now: int) -> None:
        self.hist, self.hist_ms = zones, now

    def set_profile(self, levels: dict[int, float], coverage_ms: int) -> None:
        """levels: footprint tick level -> traded base volume (real executions we hold)."""
        p: dict[int, float] = {}
        for lvl, vol in levels.items():
            b = bin_of(lvl * self.tick, self.w)
            p[b] = p.get(b, 0.0) + vol
        self.profile, self.profile_cov_ms = p, coverage_ms

    # ---- candidates ----
    def _candidates(self, price: float, now: int, liq_clusters: list[dict], avail: dict[str, bool]) -> list[tuple[float, float, str]]:
        w, out = self.w, []
        if avail["book"]:
            out += [(b * w, (b + 1) * w, "book") for _, b in self.book.walls()]
        if avail["trades"]:
            bins: dict[int, list[float]] = {}
            for ts, p, usd, _ in self.flow.large:
                if now - ts <= self.flow.window_ms:
                    c = bins.setdefault(bin_of(p, w), [0.0, 0])
                    c[0] += usd
                    c[1] += 1
            out += [(b * w, (b + 1) * w, "trades") for b, (usd, n) in bins.items() if n >= 2 or usd >= 2 * self.flow.min_usd]
        if avail["liq"]:
            out += [(min(c["lo"], c["center"] - w / 2), max(c["hi"], c["center"] + w / 2), "liq") for c in liq_clusters]
        if avail["history"]:
            out += [(min(z["lo"], z["center"] - w / 2), max(z["hi"], z["center"] + w / 2), "history") for z in self.hist or []]
        if avail["profile"] and self.profile:
            vols = [v for v in self.profile.values() if v > 0]
            mean = sum(vols) / len(vols) if vols else 0
            for b, v in self.profile.items():  # high-volume node: >= 1.5x mean and local maximum
                if mean and v >= 1.5 * mean and v >= self.profile.get(b - 1, 0) and v >= self.profile.get(b + 1, 0):
                    out.append((b * w, (b + 1) * w, "profile"))
        lo_b, hi_b = price * (1 - self.range_pct / 100), price * (1 + self.range_pct / 100)
        return [c for c in out if c[1] >= lo_b and c[0] <= hi_b]

    # ---- evidence & scoring ----
    def _profile_zone(self, lo: float, hi: float) -> dict:
        assert self.profile is not None
        b0, b1 = bin_of(lo, self.w), math.ceil(hi / self.w - 1e-9) - 1
        vol = sum(self.profile.get(b, 0.0) for b in range(b0, b1 + 1))
        k, keys = b1 - b0 + 1, sorted(self.profile)
        peak = 0.0
        if keys:
            for s in range(keys[0], keys[-1] - k + 2):
                peak = max(peak, sum(self.profile.get(b, 0.0) for b in range(s, s + k)))
        return {"volume": vol, "peak_window_volume": peak, "share_of_total": vol / sum(self.profile.values()) if self.profile else 0.0,
                "coverage_ms": self.profile_cov_ms}

    def compute(self, now: int, price: float, liq_events: list[dict], liq_clusters: list[dict], health: dict[str, tuple[bool, str]],
                symbol: str = "") -> dict:
        """health: book/trades/liq -> (ok, reason) from the live feed; history/profile availability is derived here."""
        avail_info = dict(health)
        avail_info["history"] = (self.hist is not None, "closed-candle history loaded" if self.hist is not None else "klines not loaded")
        avail_info["profile"] = ((self.profile is not None and self.profile_cov_ms >= 30 * 60_000),
                                 "footprint trades cover >= 30 min" if self.profile is not None and self.profile_cov_ms >= 30 * 60_000
                                 else "footprint trade coverage < 30 min")
        avail = {k: avail_info[k][0] for k in SOURCES}
        zones = []
        for z in merge_intervals(self._candidates(price, now, liq_clusters, avail), self.w, 12 * self.w):
            lo, hi = z["lo"], z["hi"]
            ev: dict[str, dict | None] = {k: None for k in SOURCES}
            comp: dict[str, float | None] = {k: None for k in SOURCES}
            if avail["book"]:
                b = self.book.zone(lo, hi, now)
                size = clamp01(math.log(max(b["rel_size"], 1.0)) / math.log(20))
                stability = 1 - 0.5 * clamp01(b["removed_usd"] / max(b["total_usd"] + b["removed_usd"], 1.0))
                comp["book"], ev["book"] = size * (0.5 + 0.5 * clamp01(b["persist_ms"] / 300_000)) * stability, b
            if avail["trades"]:
                t = self.flow.zone(lo, hi, now)
                comp["trades"], ev["trades"] = clamp01((t["buy_usd"] + t["sell_usd"]) / (10 * self.flow.min_usd)), t
            if avail["liq"]:
                lz = liq_zone(liq_clusters, liq_events, lo, hi)
                comp["liq"], ev["liq"] = clamp01(lz["total_usd"] / self.liq_ref_usd), lz
            if avail["history"]:
                hz = [h for h in self.hist or [] if h["lo"] < hi and lo < h["hi"]]
                agg = {k: sum(h[k] for h in hz) for k in ("touches", "swing_highs", "swing_lows", "rejections", "retests", "consolidations")}
                agg["last_touch_ms"] = max((h["last_touch_ms"] for h in hz), default=None)
                comp["history"], ev["history"] = clamp01((agg["touches"] + agg["retests"]) / 6), agg
            if avail["profile"]:
                p = self._profile_zone(lo, hi)
                comp["profile"], ev["profile"] = (clamp01(p["volume"] / p["peak_window_volume"]) if p["peak_window_volume"] else 0.0), p
            score, cov, eff = combine(comp, self.weights)
            kind, bias = classify(price, lo, hi, ev, comp)
            zones.append({
                "lo": lo, "hi": hi, "center": (lo + hi) / 2, "kind": kind, "label": LABELS[kind], "bias": round(bias, 3),
                "score": round(score * 100, 1), "coverage": round(cov, 3), "strength": strength_of(score, cov),
                "dist_pct": round(((lo + hi) / 2 - price) / price * 100, 3), "flagged_by": sorted(z["src"]),
                "components": {k: {"available": comp[k] is not None, "score": None if comp[k] is None else round(comp[k] * 100, 1),
                                   "weight": self.weights[k], "eff_weight": round(eff.get(k, 0.0), 4),
                                   "contrib": round(eff.get(k, 0.0) * (comp[k] or 0.0) * 100, 2)} for k in SOURCES},
                "evidence": ev})
        zones = [z for z in self.registry.update(zones, price, now) if z["score"] >= 10]
        zones.sort(key=lambda z: -z["score"])
        zones = zones[: self.max_zones]
        self.registry.prev = zones
        msg = {"type": "zones", "symbol": symbol, "ts": now, "price": price, "bin_w": self.w, "weights": self.weights,
               "sources": {k: {"available": avail_info[k][0], "reason": avail_info[k][1]} for k in SOURCES},
               "zones": zones,
               "walls": [{"side": s, "lo": b * self.w, "hi": (b + 1) * self.w, "usd": self.book.state[(s, b)]["usd"],
                          "persist_ms": now - self.book.state[(s, b)]["wall_since"]} for s, b in self.book.walls()],
               "trades": [{"ts": ts, "price": p, "usd": round(usd), "side": "buy" if bu else "sell"}
                          for ts, p, usd, bu in list(self.flow.large)[-80:]],
               "liq_note": "observed !forceOrder events only (snapshot-throttled, incomplete)"}
        self.last_msg = msg
        return msg
