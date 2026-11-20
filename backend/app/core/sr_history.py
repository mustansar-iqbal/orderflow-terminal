"""Historical support/resistance from CLOSED OHLCV candles only (rows: [t, o, h, l, c, vol, takerBuy]).

Algorithm (deterministic, non-repainting: a pivot needs `n` closed candles on each side, so once a
zone's evidence is confirmed it is never rewritten by later price - only new evidence can be added):
  1. Touch points: swing highs/lows (fractal, n bars each side), rejection wicks (wick >= 2x body and
     >= 50% of range), and the high/low edges of consolidation stretches (range <= CONSOL_ATR x ATR).
  2. Points are clustered by price (a point joins a zone if within `tol_pct` of the zone centre).
  3. A zone needs >= `min_touches` DISTINCT candles. Retests = later candles that wick back into a
     zone after an earlier close beyond it (breakout -> retest).
Everything is derived from the supplied candles; nothing is estimated or invented."""
from __future__ import annotations

CONSOL_LEN, CONSOL_ATR = 12, 2.5


def atr(kl: list[list], n: int = 14) -> float:
    trs = [max(k[2] - k[3], abs(k[2] - kl[i - 1][4]), abs(k[3] - kl[i - 1][4])) for i, k in enumerate(kl) if i]
    tail = trs[-n:]
    return sum(tail) / len(tail) if tail else 0.0


def touch_points(kl: list[list], n: int = 3) -> list[tuple[float, str, int]]:
    """(price, kind, candle_index). kinds: H/L swing, RH/RL rejection, CH/CL consolidation edge."""
    pts: list[tuple[float, str, int]] = []
    for i in range(n, len(kl) - n):
        win = kl[i - n:i + n + 1]
        if kl[i][2] == max(k[2] for k in win) and all(k[2] != kl[i][2] for k in win[:n]):  # ties: first occurrence only
            pts.append((kl[i][2], "H", i))
        if kl[i][3] == min(k[3] for k in win) and all(k[3] != kl[i][3] for k in win[:n]):
            pts.append((kl[i][3], "L", i))
    for i, (_, o, h, lo, c, *_r) in enumerate(kl):
        rng, body = h - lo, abs(c - o)
        if rng <= 0:
            continue
        if h - max(o, c) >= max(2 * body, 0.5 * rng):
            pts.append((h, "RH", i))
        if min(o, c) - lo >= max(2 * body, 0.5 * rng):
            pts.append((lo, "RL", i))
    a = atr(kl)
    i = 0
    while a and i + CONSOL_LEN <= len(kl):
        win = kl[i:i + CONSOL_LEN]
        hi, lo = max(k[2] for k in win), min(k[3] for k in win)
        if hi - lo <= CONSOL_ATR * a:
            pts += [(hi, "CH", i + max(range(CONSOL_LEN), key=lambda j: win[j][2])),
                    (lo, "CL", i + min(range(CONSOL_LEN), key=lambda j: win[j][3]))]
            i += CONSOL_LEN
        else:
            i += 1
    return pts


def history_zones(kl: list[list], tol_pct: float = 0.2, n: int = 3, min_touches: int = 2) -> list[dict]:
    kl = [k for k in kl]  # caller passes closed candles only
    if len(kl) < 2 * n + 2:
        return []
    groups: list[dict] = []
    for price, kind, idx in sorted(touch_points(kl, n)):
        g = next((g for g in groups if abs(price - g["center"]) / g["center"] * 100 <= tol_pct), None)
        if g is None:
            g = {"pts": [], "center": price}
            groups.append(g)
        g["pts"].append((price, kind, idx))
        g["center"] = sum(p for p, _, _ in g["pts"]) / len(g["pts"])
    out = []
    for g in groups:
        idxs = {i for _, _, i in g["pts"]}
        if len(idxs) < min_touches:
            continue
        prices = [p for p, _, _ in g["pts"]]
        kinds = [k for _, k, _ in g["pts"]]
        lo, hi = min(prices), max(prices)
        broke, retests = False, 0
        for k in kl:  # breakout -> retest: close beyond zone, later wick back into it
            beyond = k[4] > hi or k[4] < lo
            if broke and k[3] <= hi and k[2] >= lo and not beyond:
                retests += 1
                broke = False
            elif beyond:
                broke = True
        out.append({"lo": lo, "hi": hi, "center": g["center"], "touches": len(idxs),
                    "swing_highs": kinds.count("H"), "swing_lows": kinds.count("L"),
                    "rejections": kinds.count("RH") + kinds.count("RL"),
                    "consolidations": kinds.count("CH") + kinds.count("CL"), "retests": retests,
                    "first_touch_ms": int(kl[min(idxs)][0]), "last_touch_ms": int(kl[max(idxs)][0])})
    return sorted(out, key=lambda z: z["center"])
