"""Deterministic MOCK model provider. It implements the real `LLMProvider` interface, so everything above it (prompts, schemas, guards, gates,
orchestration, thread-pool parallelism) is the real code. No model, AWS SDK, Bedrock client or socket is involved: replies are plain functions of the
packet text the agent received (so numbers quoted in a reply really are in its input) and of the scenario's fixed behaviour switches.
"""
from __future__ import annotations

import hashlib
import json
import re
import threading
import time
from typing import Any

from orderflow_ai.providers.base import LLMProvider, LLMResponse, Message, Usage

MODEL_ID = "mock-deterministic-v1 (NOT a real model)"
LATENCY_MS = {"trend": 1420, "structure": 1710, "orderflow": 1330, "momentum": 1180, "bull": 2140, "bear": 2080, "trader": 2460}  # simulated, fixed
Q = lambda level="good", *issues: {"level": level, "issues": list(issues)}  # noqa: E731
ev = lambda claim, source: {"claim": claim, "source": source}  # noqa: E731


def _pct(rows: list[list[Any]], n: int) -> float:
    c = [r[4] for r in rows][-n:]
    return (c[-1] / c[0] - 1) * 100


def _bias(p: float, thr: float = 0.4) -> str:
    return "bullish" if p > thr else "bearish" if p < -thr else "neutral"


def _split(user: str) -> dict[str, Any]:
    """Parse any agent input into {packet, reports, theses, debate}."""
    out: dict[str, Any] = {"reports": {}}
    head = user.split("SNAPSHOT_DIGEST:\n", 1)[-1]
    out["packet"] = json.loads(head.split("\n", 1)[0])
    for name in ("trend", "structure", "orderflow", "momentum"):
        m = re.search(rf"^{name}: (\{{.*\}})$", user, re.M)
        if m:
            out["reports"][name] = json.loads(m.group(1))
    for key, tag in (("bull", "BULL_THESIS"), ("bear", "BEAR_THESIS"), ("debate", "DEBATE")):
        m = re.search(rf"^{tag}: (\{{.*\}})$", user, re.M)
        if m:
            out[key] = json.loads(m.group(1))
    return out


def _trend(p: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
    c = p["closed_candles"]
    b4, b1, b15 = (_bias(_pct(c[t], 24)) for t in ("4h", "1h", "15m"))
    votes = [b4, b1, b15]
    d = next((x for x in ("bullish", "bearish") if votes.count(x) >= 2), "neutral")
    chg = _pct(c["4h"], 24)
    strength = "strong" if abs(chg) > 5 else "moderate" if abs(chg) > 2 else "weak"
    aligned = "aligned" if len(set(votes)) == 1 else "mixed"
    contra = [ev(f"15m closes are {b15} over the last 24 candles", "candles:15m")] if b15 != d else []
    facts = {"4h change over 24 candles (%)": round(chg, 2), "1h bias": b1, "15m bias": b15, "last 4h close": c["4h"][-1][4]}
    return {"direction": d, "trend_strength": strength, "timeframe_alignment": aligned,
            "supporting_evidence": [ev(f"4h closes moved {chg:.1f}% across the last 24 candles ({b4})", "candles:4h"), ev(f"1h closes are {b1} across the last 24 candles", "candles:1h")],
            "contradicting_evidence": contra, "data_quality": Q(),
            "reasoning_summary": f"Higher timeframes read {d}: 4h {b4}, 1h {b1}, 15m {b15}; alignment is {aligned}."}, facts


def _structure(p: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
    rows = p["closed_candles"]["15m"][-24:]
    b = _bias(_pct(rows, 24))
    hi, lo = max(rows[-12:], key=lambda r: r[2]), min(rows[-12:], key=lambda r: r[3])
    facts = {"15m swing high (last 12)": hi[2], "15m swing low (last 12)": lo[3], "bias": b}
    if b == "neutral":
        rep = {"structure_bias": "neutral", "market_condition": "ranging", "events": [], "invalidation_levels": [],
               "zones": [{"kind": "support", "timeframe": "15m", "low": lo[3], "high": round(lo[3] + 15, 1)}, {"kind": "resistance", "timeframe": "15m", "low": round(hi[2] - 15, 1), "high": hi[2]}],
               "supporting_evidence": [ev("15m range holds between the recent swing low and swing high", "candles:15m")], "contradicting_evidence": [],
               "data_quality": Q(), "reasoning_summary": "No confirmed break of structure: price is ranging between the 15m swing low and swing high."}
        return rep, facts
    up = b == "bullish"
    c = hi if up else lo
    level = c[2] if up else c[3]
    zone = {"kind": "support", "timeframe": "15m", "low": lo[3], "high": round(lo[3] + 15, 1)} if up else {"kind": "resistance", "timeframe": "15m", "low": round(hi[2] - 15, 1), "high": hi[2]}
    return {"structure_bias": b, "market_condition": "trending",
            "events": [{"kind": "BOS", "direction": b, "timeframe": "15m", "level": level, "candle_open_time": c[0]}],
            "zones": [zone], "invalidation_levels": [lo[3] if up else hi[2]],
            "supporting_evidence": [ev(f"15m break of structure {'above' if up else 'below'} {level}", "candles:15m"), ev("5m swings confirm the same direction", "candles:5m")],
            "contradicting_evidence": [], "data_quality": Q(),
            "reasoning_summary": f"Confirmed 15m BOS {b}; the opposite swing extreme is the invalidation level."}, facts


def _orderflow(p: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
    ids = p["source_ids"]
    vc = p["footprint"].get("5m", {}).get("verified_candles") or []
    book = p["live_context"]["order_book"]
    imb = book.get("imbalance_top10")
    deltas = [c["delta_buy_minus_sell"] for c in vc]
    facts = {"verified 5m deltas": deltas, "book imbalance top10": imb, "reliable ids": ids["reliable"], "unverified ids": ids["unverified"]}
    rel, miss = [], ["historical L2 does not exist", "indicators (RSI, EMA, ADX, ATR) are not in the snapshot"]
    if not vc:
        miss += ["footprint cannot be verified: session-wide aggTrade id gaps are reported", "order book unavailable"]
        unv = [ev("5m footprint candles are unverified (session-wide trade id gaps), withheld from evidence", "fp_unverified:5m")] if "fp_unverified:5m" in ids["unverified"] else []
        return {"directional_bias": "insufficient_data", "reliable_evidence": [ev("last price is available but carries no orderflow information", "price:last")] if "price:last" in ids["reliable"] else [],
                "incomplete_evidence": [], "unverified_evidence": unv, "missing_data": miss, "data_quality": Q("poor", "no verified footprint", "no order book"),
                "reasoning_summary": "Footprint is unverified and the book is unavailable, so orderflow cannot support any direction."}, facts
    up = sum(d > 0 for d in deltas)
    b = "bullish" if up >= 4 and (imb or 0) > 0.15 else "bearish" if up <= 1 and (imb or 0) < -0.15 else "neutral"
    rel = [ev(f"latest verified 5m candle delta {deltas[-1]}; {up} of {len(deltas)} verified 5m candles have positive delta", "fp_verified:5m"),
           ev(f"top-10 book imbalance {imb}", "book")]
    inc = [ev("one observed liquidation event; observed-only feed, informational context only", "liquidations")] if "liquidations" in ids["incomplete"] else []
    return {"directional_bias": b, "reliable_evidence": rel, "incomplete_evidence": inc, "unverified_evidence": [], "missing_data": miss, "data_quality": Q("good"),
            "reasoning_summary": f"Verified footprint and the live book agree: orderflow is {b}. Liquidations are context only."}, facts


def _momentum(p: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
    c = p["closed_candles"]
    b15, b5 = _bias(_pct(c["15m"], 20)), _bias(_pct(c["5m"], 20), 0.15)
    m = b15 if b15 == b5 else "neutral"
    h1 = _pct(c["1h"], 24)
    over = "stretched_up" if h1 > 6 else "stretched_down" if h1 < -6 else "none"
    facts = {"15m change over 20 (%)": round(_pct(c["15m"], 20), 2), "5m change over 20 (%)": round(_pct(c["5m"], 20), 2), "1h change over 24 (%)": round(h1, 2)}
    return {"momentum": m, "volatility_regime": "normal", "overextension": over, "indicators_unavailable": ["RSI", "EMA", "ADX", "ATR"],
            "supporting_evidence": [ev(f"15m and 5m closes both read {m}", "candles:15m"), ev("last price is consistent with the 5m close sequence", "price:last")],
            "contradicting_evidence": [], "data_quality": Q(),
            "reasoning_summary": f"Momentum is {m} on 15m and 5m; no overextension on 1h. Indicators are not in the snapshot."}, facts


def _votes(reports: dict[str, Any]) -> dict[str, str]:
    return {"trend": reports["trend"]["direction"], "structure": reports["structure"]["structure_bias"],
            "orderflow": reports["orderflow"]["directional_bias"], "momentum": reports["momentum"]["momentum"]}


def _thesis(side: str, i: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
    want = "bullish" if side == "bull" else "bearish"
    v = _votes(i["reports"])
    mine = [a for a, x in v.items() if x == want]
    conv = "high" if len(mine) >= 3 else "moderate" if len(mine) == 2 else "low"
    inval = i["reports"]["structure"].get("invalidation_levels") or []
    facts = {"analyst votes": v, "supporting analysts": mine, "conviction (rule: >=3 votes high, 2 moderate, else low)": conv}
    strong = len(mine) >= 2
    thesis = (f"{'Constructive' if side == 'bull' else 'Defensive'} case: {', '.join(mine)} point {want}." if mine else f"Weak {side} case: no analyst points {want}.")
    ev_ = [ev(f"{a} analyst reads {want}", f"analyst:{a}") for a in mine[:4]] or [ev("no analyst supports this side", "analyst:trend")]
    rep = {"side": side, "thesis": thesis, "conviction": conv, "evidence": ev_,
           "required_conditions": [f"orderflow stays {want} on verified footprint", "price holds the structure invalidation level"] if strong else ["a verified orderflow shift in this direction"],
           "invalidation_conditions": [f"price closes {'below' if side == 'bull' else 'above'} {inval[0]}" if inval else "a confirmed 15m structure break against the thesis"],
           "opposing_evidence_challenged": [f"{'bear' if side == 'bull' else 'bull'} case lacks orderflow and structure support"] if strong else [],
           "missing_or_unreliable_data": ["indicators are not in the snapshot", "liquidations are observed-only and incomplete"], "data_quality": Q()}
    return rep, facts


def _trader(i: dict[str, Any], overreach: bool) -> tuple[dict[str, Any], dict[str, Any]]:
    last = i["packet"]["live_context"]["last_price"]
    deb, r = i["debate"], i["reports"]
    side = deb["stronger_side"]
    conv = deb["bull_conviction"] if side == "bull" else deb["bear_conviction"]
    of = r["orderflow"]["directional_bias"]
    inval = (r["structure"].get("invalidation_levels") or [None])[0]
    long_ = True if overreach else side == "bull" and conv in ("moderate", "high") and of == "bullish"
    short = False if overreach else side == "bear" and conv in ("moderate", "high") and of == "bearish"
    facts = {"stronger side": side, "orderflow bias": of, "overreach switch (mock behaviour, scenario C)": overreach, "last": last}
    disagreement = f"bull {deb['bull_conviction']} vs bear {deb['bear_conviction']}; stronger side: {side}"
    if not (long_ or short):
        return {"decision": "NO_TRADE", "take_profits": [], "rationale": "The data does not justify a directional proposal.", "supporting_evidence": [],
                "contradicting_evidence": [ev(f"orderflow bias is {of}", "analyst:orderflow")], "bull_bear_disagreement": disagreement,
                "missing_data_and_limitations": ["indicators are not in the snapshot"], "no_trade_reason": "directional evidence is not strong and aligned enough"}, facts
    if long_:
        lo, hi = round(last - 12, 1), round(last, 1)
        stop = inval if inval and inval < lo else round(lo - 150, 1)
        risk = hi - stop
        tps = [round(hi + 1.5 * risk, 1), round(hi + 2.5 * risk, 1)]
    else:
        lo, hi = round(last, 1), round(last + 12, 1)
        stop = inval if inval and inval > hi else round(hi + 150, 1)
        risk = stop - lo
        tps = [round(lo - 1.5 * risk, 1), round(lo - 2.5 * risk, 1)]
    sup = [ev("structure analyst reads the same direction", "analyst:structure"), ev("researcher with the higher conviction backs the proposal", "researcher:bull" if long_ else "researcher:bear")]
    return {"decision": "LONG" if long_ else "SHORT", "entry_low": lo, "entry_high": hi, "stop_loss": stop, "take_profits": tps, "setup_expiry_minutes": 30,
            "rationale": "Proposal follows the stronger researcher; stop sits at the structure invalidation level.", "supporting_evidence": sup,
            "contradicting_evidence": [ev(f"orderflow bias is {of}", "analyst:orderflow")] if of not in ("bullish", "bearish") else [],
            "bull_bear_disagreement": disagreement, "missing_data_and_limitations": ["indicators are not in the snapshot", "single snapshot opinion only"], "no_trade_reason": None}, facts


class MockProvider(LLMProvider):
    """Records every call (role, thread, monotonic start/end, concurrency) so the dashboard can show REAL observed parallelism."""

    def __init__(self, *, trader_overreach: bool = False) -> None:
        self.overreach, self.log, self._lock, self._active = trader_overreach, [], threading.Lock(), 0
        self.t0 = time.monotonic()

    def generate(self, *, system: str, messages: list[Message], deadline: float | None = None) -> LLMResponse:
        role = re.search(r"ROLE:(\w+)", system).group(1)  # type: ignore[union-attr]
        user = messages[0].text
        with self._lock:
            self._active += 1
            start, active = time.monotonic() - self.t0, self._active
        time.sleep(0.04)  # lets the thread pool genuinely overlap so observed concurrency is measured, not assumed
        i = _split(user)
        rep, facts = {"trend": lambda: _trend(i["packet"]), "structure": lambda: _structure(i["packet"]), "orderflow": lambda: _orderflow(i["packet"]),
                      "momentum": lambda: _momentum(i["packet"]), "bull": lambda: _thesis("bull", i), "bear": lambda: _thesis("bear", i),
                      "trader": lambda: _trader(i, self.overreach)}[role]()
        text = json.dumps(rep)
        with self._lock:
            self._active -= 1
            self.log.append({"role": role, "thread": threading.current_thread().name, "start_s": round(start, 4), "end_s": round(time.monotonic() - self.t0, 4),
                             "concurrent_at_start": active, "user_text": user, "facts": facts, "input_sha256": hashlib.sha256(user.encode()).hexdigest()[:16]})
        return LLMResponse(text=text, stop_reason="end_turn", usage=Usage(input_tokens=len(user) // 4, output_tokens=len(text) // 4, total_tokens=(len(user) + len(text)) // 4),
                           model_id=MODEL_ID, latency_ms=LATENCY_MS[role])
