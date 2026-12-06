"""Synthetic BTCUSDT market for the offline demo. Everything here is generated from a fixed formula (no randomness, no clock, no network).

The data is served through the SAME fake-terminal transport the AI test-suite uses (httpx.MockTransport: no sockets), so the real collector, parsers,
coverage rules and evidence builders run unmodified over it.
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any

import httpx

from orderflow_ai.schemas import INTERVAL_MS
from tests.fake_terminal import TICK, Terminal, footprint, liquidations

NOW = int(datetime(2026, 11, 25, 10, 7, 30, tzinfo=timezone.utc).timestamp() * 1000)  # synthetic "decision time", mid-candle on every timeframe
N = 30  # candles per timeframe (>= evidence.MIN_CANDLES)


@dataclass(frozen=True)
class Scenario:
    key: str
    title: str
    last: float             # synthetic last price
    slope_per_min: float    # drift in USD per minute (sign = trend)
    amp: float              # wobble amplitude
    ask_share: float        # share of footprint volume traded at the ask (aggressive buying)
    imbalance: float        # synthetic top-10 book imbalance
    footprint_gaps: int     # session-wide aggTrade id gaps reported by the (fake) terminal; >0 with no gap windows => every footprint candle is unverified
    book: bool              # False => order book unavailable
    overreaching_trader: bool  # the MOCK trader proposes a direction the data does not support (to exercise the real code-side gate)
    funding: float
    base_volume: float


SCENARIOS: dict[str, Scenario] = {
    "A": Scenario("A", "Bullish setup", 61250.3, +1.4, 18.0, 0.66, 0.34, 0, True, False, 0.0001, 40.0),
    "B": Scenario("B", "Bearish setup", 58420.6, -1.4, 18.0, 0.34, -0.36, 0, True, False, -0.0002, 40.0),
    "C": Scenario("C", "Insufficient evidence", 60105.2, +0.05, 6.0, 0.50, 0.02, 3, False, True, 0.0001, 30.0),
}


def _px(sc: Scenario, k: int, step_min: float) -> float:
    """Close of the candle k steps before the forming one (k=0 is the forming candle and equals the last price)."""
    return round(sc.last + sc.slope_per_min * step_min * k + sc.amp * math.sqrt(step_min) * math.sin(1.3 * k) * (1 if k else 0), 1)


def rows(sc: Scenario, tf: str) -> list[list[float]]:
    step = INTERVAL_MS[tf]
    m = step / 60_000
    last_open = NOW - NOW % step
    out = []
    for k in range(-N + 1, 1):
        o, c = _px(sc, k - 1, m), _px(sc, k, m)
        wick = round(sc.amp * 0.5 * math.sqrt(m) * (1 + (k * 7 % 3) / 3), 1)
        vol = round(sc.base_volume * math.sqrt(m) * (1 + 0.3 * math.sin(k)), 3)
        out.append([last_open + k * step, o, round(max(o, c) + wick, 1), round(min(o, c) - wick, 1), c, vol, round(vol * sc.ask_share, 3)])
    return out


def fp_payload(sc: Scenario, tf: str) -> dict[str, Any]:
    step, m = INTERVAL_MS[tf], INTERVAL_MS[tf] / 60_000
    last_open = NOW - NOW % step
    candles = []
    for r in rows(sc, tf)[:-1]:  # closed candles only; volumes mirror the kline so the cross-check passes
        t, o, h, l, c, vol = r[:6]
        tilt = 0.5 + (sc.ask_share - 0.5) * (1 + 0.15 * math.sin(t / step))
        px = [round((o + c) / 2 / TICK), round(l / TICK) + 1, round(h / TICK) - 1]
        w = [0.5, 0.25, 0.25]
        levels = [[p, round(vol * wi * (1 - tilt), 3), round(vol * wi * tilt, 3)] for p, wi in zip(px, w)]
        levels[0][2] = round(vol - sum(x[1] + x[2] for x in levels[1:]) - levels[0][1], 3)  # make bid+ask sum to the kline volume exactly
        candles.append({"t": t, "trades": 40, "ohlc": [o, h, l, c], "levels": levels})
    book: Any = None
    if sc.book:
        b, a = sc.last - 0.1, sc.last + 0.1
        book = {"bids": [[b, 4.2], [round(b - 0.1, 1), 5.1], [round(b - 0.2, 1), 3.6]], "asks": [[a, 2.1], [round(a + 0.1, 1), 2.4], [round(a + 0.2, 1), 1.9]],
                "spread": 0.2, "imbalance": sc.imbalance, "u": 1, "ts": NOW - 500}
    payload = footprint(tf, NOW, cov_offset_candles=N, book=book, gaps=sc.footprint_gaps)
    payload["footprint"] = candles
    payload["coverage_start_ms"] = last_open - (N + 1) * step
    payload["price"] = {**payload["price"], "last": sc.last, "bbo": {"bid": round(sc.last - 0.1, 1), "bid_qty": 4.2, "ask": round(sc.last + 0.1, 1), "ask_qty": 2.1, "ts": NOW - 400}}
    payload["mark"] = payload["price"]["mark"] = {**payload["price"]["mark"], "mark": round(sc.last + 0.7, 1), "index": round(sc.last + 0.4, 1), "funding": sc.funding}
    return payload


def demo_terminal(sc: Scenario) -> Terminal:
    """A Terminal whose klines / footprint / liquidations come from the synthetic scenario. No socket is ever opened."""
    term = Terminal(NOW)
    for tf in INTERVAL_MS:
        term.overrides[("/api/klines", tf)] = lambda req, tf=tf: httpx.Response(200, json=rows(sc, tf))
        term.overrides[("/api/footprint", tf)] = lambda req, tf=tf: httpx.Response(200, json=fp_payload(sc, tf))
    side = "SHORT" if sc.slope_per_min < 0 else "LONG"
    term.overrides["/api/liquidations"] = lambda req: httpx.Response(200, json=liquidations(NOW, events=[
        {"ts": NOW - 90_000, "symbol": "BTCUSDT", "side": side, "price": sc.last - 40, "qty": 1.5, "usd": round((sc.last - 40) * 1.5)}], stored=1))
    return term


def display_overview(sc: Scenario) -> dict[str, Any]:
    """Header numbers for the dashboard ONLY. RSI / ATR are computed here for display; the real snapshot carries no indicators and the agents never see these."""
    r = rows(sc, "15m")
    closes = [x[4] for x in r]
    gains = [max(b - a, 0) for a, b in zip(closes, closes[1:])][-14:]
    losses = [max(a - b, 0) for a, b in zip(closes, closes[1:])][-14:]
    rsi = 100.0 if not sum(losses) else 100 - 100 / (1 + (sum(gains) / 14) / (sum(losses) / 14))
    atr = sum(max(x[2] - x[3], abs(x[2] - p[4]), abs(x[3] - p[4])) for p, x in zip(r, r[1:]))
    day = rows(sc, "1h")[-24:]
    return {"last": sc.last, "change_24h_pct": round((sc.last / day[0][1] - 1) * 100, 2), "volume_24h_btc": round(sum(x[5] for x in day), 1),
            "atr14_15m": round(atr / (len(r) - 1), 1), "rsi14_15m": round(rsi, 1), "timeframe": "15m (snapshot: 7 timeframes)", "spark": closes[-30:], "ohlc15": [[x[1], x[2], x[3], x[4]] for x in r[-30:]]}
