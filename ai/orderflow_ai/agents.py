"""The seven agents: prompts, one bounded model call each, strict parsing, and code-side guards on the parsed output.

An agent never fetches data, never sees another agent's output unless the workflow explicitly passes it, and never retries: a failed, truncated,
malformed or rule-breaking reply becomes a `failed` execution with a sanitised reason (the provider itself retries only transient errors, bounded
by AI_BEDROCK_MAX_RETRIES). No output is ever repaired or substituted.
"""
from __future__ import annotations

import json
import logging
import math
import re
import unicodedata
from bisect import bisect_left
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from pydantic import ValidationError

from orderflow_ai import evidence as ev
from orderflow_ai.analysis_schemas import (AgentExecution, AgentName, Evidence, MomentumReport, OrderflowReport, StructureReport, Thesis, TraderProposal,
                                           TrendReport)
from orderflow_ai.providers.base import LLMProvider, Message
from orderflow_ai.providers.exceptions import ProviderError
from orderflow_ai.schemas import Strict
from orderflow_ai.snapshot import MarketSnapshot

log = logging.getLogger("orderflow_ai.agents")

COMMON = """You are one agent in a BTCUSDT Binance USDM Futures research pipeline. You receive ONE immutable market snapshot as JSON.
Rules: use only the data given; never invent prices, indicators, orderflow, liquidations or future candles; answer insufficient_data/unknown when the data cannot support a view.
You give an opinion only: no certainty, no probability of success, no approval, no position size, no order. Every evidence item cites a `source` copied exactly from source_ids.
In any sentence about delta, volume, liquidations or sizes quote ONLY numbers that appear in your input (rounding is fine); never compute, estimate or invent a quantity.
Liquidations are observed-only informational context: never cite them as evidence unless your schema has incomplete_evidence.
Be concise (whole reply under ~700 tokens). Reply with ONE JSON object only (no markdown, no prose) with exactly these keys:
"""
# Every limit below mirrors analysis_schemas.py (tests/test_diagnostics.py checks that). A reply over ANY limit is rejected whole, never trimmed.
EVIDENCE = ('Evidence item = {"claim": str(<=240 chars), "source": str(<=40 chars)}. Quality = {"level": "good"|"degraded"|"poor", "issues": [str, max 5]}. '
            "Hard limits: every str inside a list is <=400 chars; every reasoning_summary / thesis / rationale / bull_bear_disagreement is <=600 chars; "
            "a list longer than its max invalidates the WHOLE reply, so merge or drop the least important items instead of exceeding it. ")
FIELDS: dict[str, str] = {
    "trend": EVIDENCE + 'direction: "bullish"|"bearish"|"neutral"; trend_strength: "weak"|"moderate"|"strong"|"unknown"; timeframe_alignment: "aligned"|"mixed"|"conflicting"|"unknown"; '
             "supporting_evidence: [Evidence<=5]; contradicting_evidence: [Evidence<=5]; data_quality: Quality; reasoning_summary: str. "
             "Task: broader direction from 4h/1h/15m closed candles, swing highs/lows, cross-timeframe consistency, possible exhaustion, conflicts.",
    "structure": EVIDENCE + 'structure_bias: "bullish"|"bearish"|"neutral"|"insufficient_data"; market_condition: "trending"|"ranging"|"unclear"; '
                 'events: [{"kind":"BOS"|"CHOCH","direction":"bullish"|"bearish","timeframe":"1m|2m|3m|5m|15m","level":number,"candle_open_time":"<open_time of a CLOSED candle copied from closed_candles>"}]<=4; '
                 'zones: [{"kind":"support"|"resistance","timeframe":str,"low":number,"high":number}]<=6; invalidation_levels: [number]<=3; supporting_evidence: [Evidence<=5]; contradicting_evidence: [Evidence<=5]; '
                 "data_quality; reasoning_summary. Task: swing points, HH/HL/LH/LL, BOS/CHOCH only when a confirmed closed candle broke the level, support/resistance, range vs trend, invalidation.",
    "orderflow": EVIDENCE + 'directional_bias: "bullish"|"bearish"|"neutral"|"insufficient_data"; reliable_evidence: [Evidence<=5]; incomplete_evidence: [Evidence<=4]; unverified_evidence: [Evidence<=4]; '
                 "missing_data: [str, max 8]; data_quality; reasoning_summary. Task: conservative orderflow reading. reliable_evidence may cite only source_ids.reliable (fp_verified:*, book, funding, prices); "
                 "incomplete_evidence only source_ids.incomplete (partial, not confirmed volume; also `liquidations`: observed-only informational context, label it as such). unverified_evidence only source_ids.unverified (can NEVER support a direction). "
                 "A directional bias needs reliable fp_verified:* or book evidence; liquidations never count. otherwise answer insufficient_data. Empty liquidations prove nothing. Funding is latest-only. "
                 "Never infer orderflow from candle volume. List missing data explicitly (stale/absent book, id gaps, no history).",
    "momentum": EVIDENCE + 'momentum: "bullish"|"bearish"|"neutral"|"insufficient_data"; volatility_regime: "low"|"normal"|"high"|"unknown"; '
                'overextension: "none"|"stretched_up"|"stretched_down"|"unknown"; indicators_unavailable: [str, max 6]; supporting_evidence: [Evidence<=5]; contradicting_evidence: [Evidence<=5]; data_quality; reasoning_summary. '
                "Task: momentum across timeframes, candle ranges, volatility expansion/contraction, overextension, conflicting signals, using raw candles only. List RSI/EMA/ADX/ATR under indicators_unavailable, GROUPED into at most 6 short items (e.g. 'RSI/EMA/ADX/ATR' as one item, not one item per indicator); never give values or periods (names only).",
    "bull": EVIDENCE + 'side: "bull"; thesis: str; conviction: "low"|"moderate"|"high" (ordinal, not a probability); evidence: [Evidence<=5]; required_conditions: [str<=4]; invalidation_conditions: [str, 1-4]; '
            "opposing_evidence_challenged: [str<=4]; missing_or_unreliable_data: [str, 1-6]; data_quality. Task: strongest evidence-based BULLISH case and the conditions a LONG would need. "
            "No entry prices, no approval. Besides source_ids you may cite analyst:trend|structure|orderflow|momentum (the ANALYST_REPORTS you were given).",
    "bear": EVIDENCE + 'side: "bear"; thesis: str; conviction: "low"|"moderate"|"high" (ordinal, not a probability); evidence: [Evidence<=5]; required_conditions: [str<=4]; invalidation_conditions: [str, 1-4]; '
            "opposing_evidence_challenged: [str<=4]; missing_or_unreliable_data: [str, 1-6]; data_quality. Task: strongest evidence-based BEARISH case and the conditions a SHORT would need. "
            "No entry prices, no approval. Besides source_ids you may cite analyst:trend|structure|orderflow|momentum (the ANALYST_REPORTS you were given).",
    "trader": EVIDENCE + 'decision: "LONG"|"SHORT"|"NO_TRADE"; entry_low, entry_high, stop_loss: number|null; take_profits: [number<=3]; setup_expiry_minutes: int 1-1440|null; rationale: str; '
              "supporting_evidence: [Evidence<=6]; contradicting_evidence: [Evidence<=6]; bull_bear_disagreement: str; missing_data_and_limitations: [str, 1-8]; no_trade_reason: str|null. "
              "Task: review all analyst and researcher reports and propose ONE setup or NO_TRADE. A proposal is not an approval; do not size, do not give probabilities. "
              "LONG: stop < entry_low <= entry_high < targets. SHORT: targets < entry_low <= entry_high < stop. NO_TRADE: all levels null, give no_trade_reason. "
              "Choose NO_TRADE when evidence is insufficient or conflicting, when orderflow is insufficient_data and nothing else supports a setup, or when data is missing. Never override missing data. "
              "Structural levels must come from closed candles / structure reports. Besides source_ids you may cite analyst:trend|structure|orderflow|momentum and researcher:bull|bear (the reports you were given).",
}
ACCEPTED_STOP_REASONS = frozenset({"end_turn", "stop_sequence"})
MODELS: dict[str, type[Strict]] = {"trend": TrendReport, "structure": StructureReport, "orderflow": OrderflowReport, "momentum": MomentumReport, "bull": Thesis, "bear": Thesis, "trader": TraderProposal}
# The snapshot carries none of these, so any sentence that mentions one is an unsupported claim (numeric "EMA20 is 59800", comparator "above VWAP",
# "RSI crosses 70", "absorption confirmed", ...) unless the same sentence says it is unavailable. Quoted DELTA values are NOT checked here (not claimed verified).
#
# Matching is done on NFKC-normalised, invisible-character-free, lower-cased text (so full-width / zero-width / soft-hyphen tricks fail). A mention is only
# excused by a *pure* unavailable statement: after removing the metric names, the unavailable phrase and a short filler list, NOTHING may remain in that
# comma-part ("RSI unavailable and price above VWAP" leaves "price above" -> rejected). Digits glued to names (50EMA, EMA20, SMA-200) count as mentions.
# ponytail: heuristic, not NLP. Homoglyphs from other scripts (Cyrillic "ЕМА") and letter-spaced spellings ("V W A P") are not detected; use structured fields if that matters.
_NAMES = (r"volume[- ]weighted(?: average)?(?: price)?|vwap|(?:exponential(?:ly)?|simple|weighted|smoothed|hull|double|triple)[- ]moving[- ]average|moving[- ]averages?|"
          r"(?:moving[- ]average convergence[- ]divergence)|mas?|[ewsh]?ma|dema|tema|rsi|relative[- ]strength(?: index)?|atr|average[- ]true[- ]range|adx|"
          r"average[- ]directional(?: index| movement)?|macd|cvd|cumulative(?: volume)? delta|obv|on[- ]balance[- ]volume|bollinger(?: bands?)?|stochastics?|stoch|"
          r"ichimoku|supertrend|keltner|donchian|parabolic(?:[- ]sar)?|sar|mfi|money[- ]flow(?: index)?|absor[a-z]*|cci|commodity[- ]channel(?: index)?|williams(?: ?%?r)?|"
          r"heikin[- ]?ashi|fibonacci|fib|pivot[- ]points?|poc|point of control|vah|val|value[- ]area(?: high| low)?|volume[- ]profile|iceberg|stacked[- ]imbalances?|"
          r"(?:cumulative |cvd |delta )?divergence|overbought|oversold")
_WEAK = re.compile(r"(?<![a-z])(?:(?:cumulative |cvd |delta )?divergence|overbought|oversold)(?![a-z])")
_METRIC = re.compile(rf"(?<![a-z])(?:\d{{1,3}}[- _]?(?:period[- _]?)?)?(?:{_NAMES})(?:[- _]?\(?\d{{1,3}}\)?)?(?![a-z])")
_UNAVAILABLE = re.compile(r"unavailable|not available|absent|\bno\b|not (?:provided|computed|included|carried|present|in the snapshot)|no indicators|cannot be|can't be|"
                          r"missing|lacks?\b|n/a|does not (?:carry|contain|include)|not supported")
_FILLER = re.compile(r"\b(?:is|are|was|were|be|been|being|not|no|the|a|an|any|all|both|these|those|this|that|which|it|its|of|in|from|on|for|to|as|with|by|and|or|nor|also|"
                     r"currently|here|snapshot|data|input|packet|payload|candles?|assessed|assess|determined|computed|calculated|available|metrics?|indicators?|"
                     r"value|values|do|does|can|cannot|can't|have|has|had|only|yet|still|so|far|carried|provided|included|present|there|has|such|signals?)\b|[^a-z0-9]+")
_SEGMENT = re.compile(r"[;!?\n]|\.(?!\d)|\s[-–—]\s|\b(?:but|however|while|whilst|whereas|although|though|except|despite|then|so)\b")
_INVISIBLE = {c for c in map(chr, (0x200B, 0x200C, 0x200D, 0x2060, 0xFEFF, 0x00AD))}
# Fields that only list what is missing: bare names ("RSI", "absorption") are fine there, any other text around a metric name is still a claim.
_METADATA_KEYS = frozenset({"indicators_unavailable", "missing_data", "missing_or_unreliable_data", "missing_data_and_limitations"})


def _clean(text: str) -> str:
    return "".join(ch for ch in unicodedata.normalize("NFKC", text) if ch not in _INVISIBLE and unicodedata.category(ch) != "Cf").lower()


def _part_claims(part: str) -> tuple[bool, bool]:
    """(mentions a metric, leaves anything behind after removing metric names / unavailable phrases / filler)."""
    if not _METRIC.search(part):
        return False, False
    rest = _FILLER.sub("", _UNAVAILABLE.sub(" ", _METRIC.sub(" ", part)))
    found = [m.group().strip() for m in _METRIC.finditer(part)]
    if not rest and any(_WEAK.fullmatch(f) for f in found) and not all(_WEAK.fullmatch(f) for f in found):
        return True, True  # a core metric AND an oscillator state in one clause ("RSI unavailable and overbought"): the state is a claim, not a name to excuse
    return True, bool(rest)


# A metric name followed by a value ("RSI 70", "VWAP: 59800", "EMA(20) 59750") is a claim even in a 'what is missing' field or next to an unavailable phrase.
# Exception: a conventional lookback period ("RSI 14 is unavailable", "SMA 200 not computed") is excused when the sentence also says the metric is unavailable.
_VALUE = re.compile(rf"(?<![a-z])(?:{_NAMES})(?:\(\d{{1,3}}\))?(?:\s*[:=]\s*|\s+)[+-]?(\d+(?:\.\d+)?)(?![\d.])")
_PERIODS = frozenset({5, 9, 12, 14, 20, 21, 26, 50, 100, 200})
# "no doubt" / "not unavailable" / "not missing" are not unavailable statements; they must not excuse a metric mention.
_NOT_A_MARKER = re.compile(r"\bno (?:doubt|question|change|longer)\b|\bnot (?:unavailable|missing|absent)\b")


def _first_unsupported_segment(text: str, bare_ok: bool) -> str | None:
    """The first normalised sentence segment that makes an unsupported metric claim, or None."""
    for seg in _SEGMENT.split(_clean(text)):
        marked = bare_ok or bool(_UNAVAILABLE.search(_NOT_A_MARKER.sub(" ", seg)))
        if any(not (marked and "." not in m.group(1) and int(m.group(1)) in _PERIODS) for m in _VALUE.finditer(seg)):
            return seg
        for part in seg.split(","):
            hit, leftover = _part_claims(part)
            if hit and (leftover or not marked):
                return seg
    return None


def _walk(x: Any, path: str = "", bare_ok: bool = False, key: str = "") -> Any:
    """Yields (field path, text, bare_ok) for every string in a dumped report, e.g. ('data_quality.issues[1]', '...', True)."""
    if isinstance(x, str):
        yield path, x, bare_ok
    elif isinstance(x, dict):
        for k, v in x.items():
            yield from _walk(v, f"{path}.{k}" if path else k, k in _METADATA_KEYS or (k == "issues" and key == "data_quality"), k)
    elif isinstance(x, (list, tuple)):
        for i, v in enumerate(x):
            yield from _walk(v, f"{path}[{i}]", bare_ok, key)


# Quantity claims (delta / volume / liquidations / sizes) must quote numbers that exist in the agent's OWN input (packet + upstream reports it was given).
# ponytail: only sentences that contain a quantity word are checked; small whole numbers (<=20), percentages, counts of candles/hours, timeframes and dates are
# exempt; derived values (sums, ratios) are rejected rather than recomputed; a price quoted without a quantity word is not cross-checked. Digits glued to
# unknown letters ("900btc"), exponents, k/m/b suffixes and large spelled-out numbers all fail closed. Upgrade path: structured numeric fields instead of prose.
# Every word ends on a word boundary ("contraction" is not "contract", "longer" is not "long"); only the inflected stems (liquidat*, aggress*) stay open.
_QTY = re.compile(r"(?<![a-z])(?:delta|volumes?|bought|sold|buy(?:s|ers?|ing)?|sell(?:s|ers?|ing)?|bids?|asks?|longs?|shorts?|liqs?|liquidat[a-z]*|depth|walls?|flows?|lifted|btc|eth|usdt|"
                  r"usd|contracts?|sizes?|sized|notional|traded|turnover|amounts?|imbalance|quantity|aggress[a-z]*|takers?|makers?|shares|open interest|oi|"
                  r"vols?|qty|inflows?|outflows?|tape|absorb[a-z]*|dump[a-z]*|accumulat[a-z]*|exposure|prints?)(?![a-z])")
_LIQ = re.compile(r"(?<![a-z])(?:liqs?|liquidat[a-z]*)(?![a-z])")
_SIDE = re.compile(r"(?<![a-z])(long|short)s?(?![a-z])")
_UNIT_AFTER = re.compile(r"\s*(?:btc|eth|contracts?)(?![a-z])")  # a price is never in btc
_UNIT_OR_USD = re.compile(r"\s*(?:usd|usdt|btc|eth|contracts?)(?![a-z])")  # small whole numbers with a unit ("3 contracts", "15 btc") are quantities, not counts
_MONTH = r"(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)"
_NOT_UNIT = r"(?![\d.]|\s*(?:btc|eth|usdt?|contracts?|[kmb](?![a-z])|%))"
_DATE = re.compile(rf"(?<![\d.$])(?:0?[1-9]|1[0-2])[-/](?:0?[1-9]|[12]\d|3[01]){_NOT_UNIT}|(?<![a-z]){_MONTH}(?![a-z])\.?\s+(?:0?[1-9]|[12]\d|3[01])(?:st|nd|rd|th)?{_NOT_UNIT}|(?<![\d.])(?:0?[1-9]|[12]\d|3[01])(?:st|nd|rd|th)?\s+{_MONTH}(?![a-z])", re.IGNORECASE)  # "11-24", "nov 25", "24 nov"
# "60m" is 60 minutes (not 60 million) only when the words around it say so: "over 60m", "last 60m", "60m window". "volume 60m" and "60m usd" stay quantities.
_WINDOW_BEFORE = re.compile(r"(?:(?:over|in|for|within|during)\s+)?(?:the\s+)?(?:last|past|previous|prior|trailing|next)\s+$")
_WINDOW_AFTER = re.compile(r"\s*(?:window|lookback|period|interval|candles?|bars?)(?![a-z])")
_DURATION_PREP = re.compile(r"(?:over|in|for|within|during|last|past|previous|prior|trailing|next)\s+(?:the\s+)?$")
_STRICT = r"(?:delta|volumes?|bought|sold|notional|sizes?|sized|turnover|amounts?|quantity|imbalance|aggress[a-z]*|shares|open interest|oi|flows?)"  # sizes, never prices
_STRICT_BEFORE = re.compile(rf"(?<![a-z]){_STRICT}(?![a-z])")
_STRICT_END = re.compile(rf"(?<![a-z]){_STRICT}\s*$")
_PRICE_PREP = frozenset({"at", "near", "around", "above", "below", "@", "to", "from", "past", "through", "under", "over", "between"})  # "volume spike at 59999.9"
_CLAUSE = re.compile(r"(?<!\d),|,(?!\d)|[()]|(?<![a-z])(?:vs\.?|versus|while|and|but|whereas|than|compared|outweigh\w*|exceed\w*|dwarf\w*)(?![a-z])")
_ABBREV = re.compile(r"\b(approx|e\.g|i\.e|vs|etc|est|avg|ca)\.")  # their dot is not a sentence end
_SENTENCE = re.compile(r"[;!?\n]|\.(?!\d)")  # coarser than _SEGMENT: "but"/"however" must not separate a number from its quantity word
_NUM = re.compile(r"(?<![\w.])([+-]?)(\d[\d,_]*)(\.\d+)?(e[+-]?\d+)?([a-z%]*)(?:\s+(thousand|million|billion))?")
_NUM_WORD = re.compile(r"\d[\d.,]*\s+(?:thousand|million|billion)")
_NON_QTY_AFTER = re.compile(r"(?:\s+(?:closed|last|prior|previous|recent|consecutive|trailing|green|red|up|down|bullish|bearish|\d+[mhd]))*\s*"
                            r"(?:percent|pct|candles?|bars?|hours?|minutes?|mins?|periods?|times|sigma|sessions?|days?|ticks?)\b")
_NON_QTY_SUFFIX = frozenset({"%", "x", "h", "d", "w", "s", "hr", "hrs", "th", "st", "nd", "rd", "pct", "min", "mins"})
_BIG_WORDS = re.compile(r"(?<![a-z])(?:hundreds?|thousands?|millions?|billions?|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?![a-z])")
_ISO_TIME = re.compile(r"\d{4}-\d\d-\d\d(?:[t ][\d:.]+(?:z|[+-]\d\d:?\d\d)?)?|\d{1,2}:\d\d(?::\d\d(?:\.\d+)?)?", re.IGNORECASE)  # dates / clock times are not quantities
NUMBER_TOLERANCE = 0.002  # relative; models round (an absolute half-unit of the quoted last digit is also allowed)
_SCALE = {"k": 1e3, "m": 1e6, "b": 1e9}
_TIMEFRAME_MINUTES = frozenset({1, 2, 3, 5, 15, 30})


def _scan(text: str, *, quantity: bool = False, windows: frozenset[int] = frozenset()) -> list[tuple[float, float, str, int, int]]:
    """(value, tolerance, sign) per number: tolerance covers rounding to the digits actually quoted ('12.3' for 12.345, '1.23m' for 1,234,567); sign is '+', '-'
    or '' (explicit signs only: 'delta +12.3' must not match an input of -12.3). quantity=True (model text) drops non-quantities (percent, timeframes, durations);
    numbers followed by any other letters are still returned so a unit glued on cannot hide them."""
    out = []
    for m in _NUM.finditer(text):
        sign, whole, frac, exp, suffix, word = m.groups()
        currency = text[max(0, m.start() - 1):m.start()] == "$" or re.match(r"\s*(?:usd|usdt|btc|eth)", text[m.end():]) is not None
        attached = _STRICT_END.search(text[:m.start()]) is not None  # "volume 15m" is a size, never a timeframe
        is_timeframe = suffix in ("m", "h", "d") and not frac and not currency and whole.isdigit() and int(whole) in _TIMEFRAME_MINUTES and not (attached and suffix == "m")
        is_window = (quantity and suffix == "m" and whole.isdigit() and not (sign or frac or exp or currency or attached) and 0 < int(whole) <= 1440
                     and bool(_WINDOW_BEFORE.search(text[:m.start()]) or _WINDOW_AFTER.match(text, m.end())
                              or (int(whole) in windows and _DURATION_PREP.search(text[:m.start()]))))  # a packet window needs a duration cue too: "delta: 60m" is a size
        if quantity and (suffix in _NON_QTY_SUFFIX or is_timeframe or is_window or (_NON_QTY_AFTER.match(text, m.end()) and not suffix)):
            continue
        v = float(whole.replace(",", "").replace("_", "") + (frac or "") + (exp or ""))  # _NUM guarantees a float()-parsable shape (overflow gives inf, never an error)
        scale = _SCALE.get(suffix, 1.0) * {"thousand": 1e3, "million": 1e6, "billion": 1e9}.get(word or "", 1.0)
        v *= scale
        out.append((v, max(v * NUMBER_TOLERANCE, 0.5 * 10 ** -(len(frac or ".") - 1) * scale) + 0.005, sign if sign in ("+", "-") else "", m.start(), m.end()))
    return out


def _strip_dates(text: str) -> str:
    """Blank out dates ("11-24", "nov 25") unless a size word sits right before them ("volume 11-24" is a quantity, not a date)."""
    return _DATE.sub(lambda m: m.group() if _STRICT_END.search(text[:m.start()]) else " ", text)


def _is_count(cl: str, v: float, sign: str, start: int, end: int) -> bool:
    """Small whole numbers ("3 swings", "2 of 25 candles") are counts; with a unit, "$" or glued letters ("15 btc", "$15", "15btc") they are quantities."""
    return v <= 20 and v == int(v) and not sign and not _UNIT_OR_USD.match(cl, end) and cl[start - 1:start] != "$" and not re.search(r"[a-z%]", cl[start:end])


def _words_since_number(before: str) -> list[str]:
    """Up to 3 words directly before a number, not reaching back past an earlier number ("volume 1234.5 at 59050": 59050 is not attached to 'volume')."""
    out: list[str] = []
    for w in reversed(before.split()[-3:]):
        if any(ch.isdigit() for ch in w):
            break
        out.append(w)
    return out[::-1]


def _has(known: list[float], v: float, tol: float) -> bool:
    i = bisect_left(known, v - tol)
    return i < len(known) and known[i] <= v + tol


_NOT_A_QUANTITY_KEY = re.compile(r"_ms$|_time$|_minutes$|^age|^events$|gaps|buckets|^(?:verified|incomplete|unverified|partial)|count|version|^idx$")
_PRICE_KEY = re.compile(r"(?:^|_)(?:price|close|open|high|low|level|last|mark|index|best|stop|entry|take|target|invalidation|zone|support|resistance|swing|spread)|^forming_candle")
_POOLS = ("qty", "price", "liq_long", "liq_short", "liq_both", "minutes")


def _pool_of(path: tuple[str | int, ...]) -> str | None:
    """Which kind of evidence a numeric packet leaf is. Timestamps / counts / durations are in no pool, so they can never validate a claim."""
    keys = [k for k in path if isinstance(k, str)]
    key, idx = (keys[-1] if keys else ""), (path[-1] if path and isinstance(path[-1], int) else -1)
    if key == "lookback_minutes":  # the packet's own window: "60m" is 60 minutes when the packet says 60, never a quantity pool
        return "minutes"
    if "liquidations" in keys or key.startswith(("long_liq", "short_liq")) or key in ("liq", "liquidations"):
        return "liq_long" if "long" in key else "liq_short" if "short" in key else "liq_both" if key in ("liq", "liquidations") else None
    if "forming_candle_price_context_only" in keys:  # {tf: [o, h, l, c]}: prices, whatever the timeframe key is
        return "price"
    if _NOT_A_QUANTITY_KEY.search(key):
        return None
    if "closed_candles" in keys:  # [open_time, o, h, l, c, volume]
        return "price" if 1 <= idx <= 4 else "qty" if idx == 5 else None
    if key in ("best_bids", "best_asks", "bids", "asks", "top_levels"):  # [price, size, ...]
        return "price" if idx == 0 else "qty"
    return "price" if _PRICE_KEY.search(key) else "qty"


def _pools(input_text: str) -> dict[str, dict[str, list[float]]]:
    """Sorted numeric pools by evidence kind, built from the JSON values this agent was actually given (never from keys, so a "15m" key is not 15 million).
    Upstream agent prose (bull/bear/trader see analyst reports) contributes only the numbers in its own quantity sentences, which were already checked."""
    vals: dict[str, list[float]] = {p: [] for p in _POOLS}
    prose: list[str] = []

    def walk(x: Any, path: tuple[str | int, ...]) -> None:
        if isinstance(x, bool):
            return
        if isinstance(x, (int, float)):
            if (pool := _pool_of(path)) and math.isfinite(x):
                vals[pool].append(float(x))
        elif isinstance(x, str):
            for seg in _SENTENCE.split(_ABBREV.sub(r"\1", _clean(x))):
                if _QTY.search(seg) and not _LIQ.search(seg):  # liquidation totals come only from the packet's own fields, never laundered via prose
                    prose.append(_strip_dates(_ISO_TIME.sub(" ", seg)))
        elif isinstance(x, dict):
            for k, v in x.items():
                walk(v, (*path, str(k)))
        elif isinstance(x, (list, tuple)):
            for i, v in enumerate(x):
                walk(v, (*path, i))

    for line in input_text.splitlines():  # a packet is one JSON line; the researcher/trader digest adds "name: {json}" lines
        if (i := line.find("{")) >= 0:
            try:
                walk(json.loads(line[i:]), ())
            except ValueError:
                continue
    windows = frozenset(int(x) for x in vals["minutes"] if x == int(x))
    for seg in prose:  # after the walk, so the packet's own windows are known ("delta over 60m" must not pool 60 million)
        for v, _, sg, _, _ in _scan(seg, quantity=True, windows=windows):
            vals["qty"].append(-v if sg == "-" else v)
    out = {}
    for p, v in vals.items():
        out[p] = {"": sorted({abs(x) for x in v}), "+": sorted({x for x in v if x >= 0}), "-": sorted({-x for x in v if x < 0})}
    out["liq_long"] = {s: sorted({*out["liq_long"][s], *out["liq_both"][s]}) for s in ("", "+", "-")}
    out["liq_short"] = {s: sorted({*out["liq_short"][s], *out["liq_both"][s]}) for s in ("", "+", "-")}
    return out


def unsupported_number_hits(report: Strict, input_text: str) -> list[tuple[str, str]]:
    """(field path, sentence) for every quantity sentence quoting a number that is not in `input_text` (within NUMBER_TOLERANCE)."""
    pools = _pools(input_text)
    windows = frozenset(int(x) for x in pools["minutes"][""] if x == int(x))

    def supported(cl: str, v: float, tol: float, sign: str, start: int, end: int, liq_ctx: bool) -> bool:
        if not math.isfinite(v):
            return False
        words, strict, price_ok = _words_since_number(cl[:start]), False, False
        for w in reversed(words):  # nearest word first: "volume spike at 59999.9" is a price, "volume 59999.9" is a size
            if w in _PRICE_PREP:
                price_ok = True
                break
            if _STRICT_BEFORE.search(w):
                strict = True
                break
        bounds = [0, *(p for m in _CLAUSE.finditer(cl) for p in (m.start(), m.end())), len(cl)]
        lo, hi = max(b for b in bounds if b <= start), min(b for b in bounds if b >= end)  # this number's own clause
        clause = cl[lo:hi]
        rest = re.sub(r"(?<![a-z])usdt?(?![a-z])", " ", _SIDE.sub(" ", _LIQ.sub(" ", clause)))
        liq = not strict and bool(_LIQ.search(cl) or liq_ctx) and not _QTY.search(rest)  # a clause with another quantity word ("bid", "volume") is not about liquidations
        if liq:  # liquidation totals only, on the side named in the number's own clause (else the nearest side word before it, else either side)
            sides = {m.group(1) for m in _SIDE.finditer(clause)} or {m.group(1) for m in list(_SIDE.finditer(cl[:start]))[-1:]} or {"long", "short"}
            cats = [f"liq_{s}" for s in sides]
        elif strict or _UNIT_AFTER.match(cl, end):
            cats = ["qty"]  # directly attached to a size word / btc unit: never satisfied by a price
        else:
            cats = ["qty", "price"]
        return any(_has(pools[c][sign], v, tol) for c in cats)

    hits = []
    for path, text, _ in _walk(report.model_dump(mode="json")):
        prev_liq = False
        for seg in _SENTENCE.split(_ABBREV.sub(r"\1", _clean(text))):
            cl = _strip_dates(_ISO_TIME.sub(" ", seg))
            liq_ctx, prev_liq = prev_liq, bool(_LIQ.search(seg)) or prev_liq and bool(_SIDE.search(seg))  # "liquidations: long 1; short 2": 2nd sentence is still about liquidations
            liq_sent = bool(_LIQ.search(seg)) or liq_ctx
            if _QTY.search(seg) and (_BIG_WORDS.search(_NUM_WORD.sub(" ", seg)) or any(
                    not (_is_count(cl, v, sg, a, b) and not (v == 0 and liq_sent)) and not supported(cl, v, tol, sg, a, b, liq_ctx)  # a "0" liquidation total is never observed
                    for v, tol, sg, a, b in _scan(cl, quantity=True, windows=windows))):
                hits.append((path, seg))
                break
    return hits


MAX_LOGGED_EXCERPTS, MAX_EXCERPT_CHARS = 3, 120
LEVEL_TOLERANCE = 0.005  # a BOS level may sit marginally outside the breaking candle's high/low (gaps, tick rounding)


def _excerpt(text: str) -> str:
    """Whitespace-collapsed, length-bounded snippet. The ONLY model text that diagnostics may log."""
    s = " ".join(text.split())
    return s if len(s) <= MAX_EXCERPT_CHARS else s[:MAX_EXCERPT_CHARS - 3] + "..."


class GuardViolation(ValueError):
    """A schema-valid output broke a data-integrity rule. `str(e)` (-> API error_detail) holds only the rule and field paths; `excerpts` holds bounded model
    text for the service log only and must never be copied into an API-visible field."""

    def __init__(self, agent: str, rule: str, hits: list[tuple[str, str]]):
        self.agent, self.rule = agent, rule
        self.fields = tuple(dict.fromkeys(f for f, _ in hits))
        self.excerpts = tuple((f, _excerpt(t)) for f, t in hits[:MAX_LOGGED_EXCERPTS])
        super().__init__(f"{rule}: {', '.join(self.fields[:4])}"[:280])


def system_prompt(name: str) -> str:
    return f"ROLE:{name}\n{COMMON}{FIELDS[name]}"


# ---------- guards on parsed output ----------
def _evidence_fields(report: Strict) -> dict[str, tuple[Evidence, ...]]:
    return {n: v for n in type(report).model_fields if isinstance(v := getattr(report, n), tuple) and v and isinstance(v[0], Evidence)}


def metric_claim_hits(report: Strict) -> list[tuple[str, str]]:
    """(field path, offending normalised sentence) for every string that mentions an indicator / absorption the snapshot does not carry
    other than as a pure unavailable statement (metadata 'what is missing' fields included)."""
    return [(path, seg) for path, text, bare_ok in _walk(report.model_dump(mode="json")) if (seg := _first_unsupported_segment(text, bare_ok)) is not None]


def unsupported_metric_claims(report: Strict) -> list[str]:
    return [seg for _, seg in metric_claim_hits(report)]


def check_report(name: str, report: Strict, snap: MarketSnapshot, input_text: str | None = None) -> None:
    """Raises ValueError when the (schema-valid) output breaks a data-integrity rule."""
    ids = ev.role_source_ids(snap, name)  # exactly the ids this agent's own input carried
    extra = {"trend": set(), "structure": set(), "orderflow": set(), "momentum": set(), "bull": {f"analyst:{a}" for a in ("trend", "structure", "orderflow", "momentum")}}
    extra["bear"] = extra["bull"]
    extra["trader"] = extra["bull"] | {"researcher:bull", "researcher:bear"}
    for field, items in _evidence_fields(report).items():
        allowed = set(ids["reliable"]) | extra[name]
        if name == "orderflow" and field == "incomplete_evidence":
            allowed = set(ids["incomplete"])
        elif name == "orderflow" and field == "unverified_evidence":
            allowed = set(ids["unverified"])
        bad = [(f"{field}[{i}].source", e.source) for i, e in enumerate(items) if e.source not in allowed]
        if bad:
            raise GuardViolation(name, "source_not_permitted", bad)
    if hits := metric_claim_hits(report):
        raise GuardViolation(name, "metric_claim", hits)
    if input_text is not None and (hits := unsupported_number_hits(report, input_text)):  # run_agent always passes the exact input the agent saw
        raise GuardViolation(name, "unsupported_number", hits)
    if name == "orderflow" and isinstance(report, OrderflowReport) and report.directional_bias in ("bullish", "bearish"):
        if not any(e.source.startswith("fp_verified:") or e.source == "book" for e in report.reliable_evidence):
            raise ValueError("directional orderflow bias needs reliable fp_verified or book evidence")
    if isinstance(report, Thesis) and report.side != name:
        raise ValueError("thesis side does not match the agent role")
    if isinstance(report, StructureReport):
        # only candles the structure agent was actually shown (the last N closed candles of its plan timeframes) can be cited
        shown = {t.timeframe: {c.open_time: c for c in t.candles.candles[-ev.STRUCTURE_TFS[t.timeframe]:]} for t in snap.timeframes if t.timeframe in ev.STRUCTURE_TFS}
        for e in report.events:
            c = shown.get(e.timeframe, {}).get(e.candle_open_time)
            if c is None:
                raise ValueError(f"{e.kind} cites {e.timeframe} candle {e.candle_open_time:%Y-%m-%dT%H:%M:%SZ} that is not a confirmed candle shown to this agent")
            if not c.low * (1 - LEVEL_TOLERANCE) <= e.level <= c.high * (1 + LEVEL_TOLERANCE):  # a break level the cited candle's own range never touched is fabricated
                raise ValueError(f"{e.kind} level lies outside the range of the {e.timeframe} candle it cites")
        ref = snap.context.last_price.value
        zone_levels = [*report.invalidation_levels, *(v for z in report.zones for v in (z.low, z.high))]
        if zone_levels and ref is None:
            raise ValueError("no reference price to sanity-check structure levels")
        if any(abs(v / ref - 1) > 0.10 for v in zone_levels):  # type: ignore[operator]
            raise ValueError("a zone or invalidation level is more than 10% away from the last price")
        if any(z.timeframe not in ev.STRUCTURE_TFS for z in report.zones):
            raise ValueError("a zone cites a timeframe this agent was not shown")
    if isinstance(report, TraderProposal) and report.decision != "NO_TRADE":
        ref = snap.context.last_price.value
        if ref is None:
            raise ValueError("no reference price to sanity-check the proposal")
        levels = (report.entry_low, report.entry_high, report.stop_loss, *report.take_profits)
        if any(abs(v / ref - 1) > 0.10 for v in levels if v is not None):
            raise ValueError("a proposed price is more than 10% away from the last price")


# ---------- one bounded call ----------
@dataclass(frozen=True)
class AgentResult:
    execution: AgentExecution
    report: Strict | None


def _sanitised(e: ValidationError) -> str:
    return "; ".join(f"{'.'.join(map(str, x['loc']))}: {x['msg']}" for x in e.errors(include_url=False, include_input=False, include_context=False)[:3])[:300]


def run_agent(factory: Callable[[], LLMProvider], name: AgentName, snap: MarketSnapshot, user_text: str, deadline: float | None = None) -> AgentResult:
    """`deadline` is an absolute time.monotonic() value: the provider starts no attempt (first or retry) after it."""
    base: dict[str, Any] = {"agent": name, "snapshot_id": snap.snapshot_id, "schema_version": snap.schema_version, "decision_time": snap.decision_time}
    fail = lambda code, detail, **kw: AgentResult(AgentExecution(**base, status="failed", error_code=code, error_detail=detail[:300], **kw), None)  # noqa: E731
    try:
        resp = factory().generate(system=system_prompt(name), messages=[Message(role="user", text=user_text)], deadline=deadline)
    except ProviderError as e:
        d = getattr(e, "diagnostics", None) or {}  # InvalidResponseError only: safe non-content metadata, never response text
        extra = f" [{e.summary}]" if d else ""  # type: ignore[attr-defined]
        return fail(e.code, f"{e}{extra}", **{k: d[k] for k in ("input_tokens", "output_tokens") if d.get(k) is not None})
    except Exception:  # noqa: BLE001 - nothing from the SDK/prompt is surfaced
        log.warning("agent_call_unexpected_failure agent=%s", name)
        return fail("UNEXPECTED", "unexpected failure while calling the model")
    usage = dict(model_id=resp.model_id, input_tokens=resp.usage.input_tokens, output_tokens=resp.usage.output_tokens, latency_ms=resp.latency_ms)
    if resp.stop_reason == "max_tokens":
        return fail("TRUNCATED", "reply hit the output-token limit; truncated JSON is rejected", **usage)
    if resp.stop_reason not in ACCEPTED_STOP_REASONS:  # missing, filtered, guardrail, tool_use, malformed...: never trust the text even if it parses
        return fail("INVALID_STOP_REASON", "reply did not end normally (missing or unsupported stop reason); output rejected", **usage)
    text = re.sub(r"^```(?:json)?\s*|\s*```$", "", resp.text.strip())
    try:
        report = MODELS[name].model_validate_json(text)
        check_report(name, report, snap, user_text)
    except ValidationError as e:
        return fail("INVALID_OUTPUT", _sanitised(e), **usage)
    except GuardViolation as e:
        for field, excerpt in e.excerpts:  # bounded model text goes to the service log only; error_detail carries rule + field paths
            log.warning("guard_violation agent=%s rule=%s field=%s excerpt=%r", e.agent, e.rule, field, excerpt)
        return fail("GUARD_VIOLATION", str(e), **usage)
    except ValueError as e:
        return fail("GUARD_VIOLATION", str(e), **usage)
    return AgentResult(AgentExecution(**base, status="ok", **usage), report)
