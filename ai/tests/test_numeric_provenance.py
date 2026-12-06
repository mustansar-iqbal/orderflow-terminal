"""Phase 3.15 P1 fixes: per-evidence-kind numeric pools, date/duration normalization, word-boundary quantity words, liquidation policy. Offline only."""
from __future__ import annotations

import json

import pytest

from orderflow_ai import evidence as evd
from orderflow_ai.agents import _DATE, _QTY, _pools, unsupported_number_hits
from tests.analysis_helpers import Scripted, ev, run, snap_with
from tests.test_analysis import failed
from tests.test_diagnostics import momentum

PKT = json.dumps({
    "timeframes": {"15m": 1, "5m": 1},  # keys / counts must never become numbers in a pool
    "closed_candles": {"15m": [["2026-11-25T01:00:00Z", 59000.0, 59100.0, 58920.0, 59050.0, 1234.5]]},
    "live_context": {"best_bid": 59049.0, "liquidations": {"observed_only": True, "lookback_minutes": 60, "events": 3,
                                                           "long_liquidated_usd": 35491, "short_liquidated_usd": 9486}},
    "footprint": {"delta_buy_minus_sell": -812.3, "total": 4500.2}})


def bad(text: str) -> bool:
    return bool(unsupported_number_hits(momentum(reasoning_summary=text), PKT))


@pytest.mark.parametrize("text", [
    "volume expanded 11-20 to 11-24 with delta -812.3", "volume 4500.2 on nov 25", "volume 4500.2 on Nov 25th and 24 Nov", "delta -812.3 over the last 60m",
    "liquidations over the last 60m: long 35491 usd vs short 9486 usd", "liquidations lean long (35491 usd vs 9486 usd short)", "volume contraction with delta -812.3",
    "volume 1234.5 at 59050", "volume 1234.5 near the 58920-59000 lows", "delta -812.3 in the 60m window", "volume 4500.2 in the last 45m"])
def test_honest_claims_are_accepted(text: str) -> None:
    assert not bad(text), text


@pytest.mark.parametrize("text", [
    "short liquidations 35491 usd", "long liquidations 9486 usd", "long liquidated 9486 usd and short liquidated 35491 usd",  # sides swapped
    "volume 59050", "delta 59000 btc", "bought 59049 btc",  # price passed off as a size
    "volume 35491", "delta 9486 btc", "bought 35491 btc",  # liquidation total passed off as volume/delta
    "volume 15000000", "volume 5000000 btc", "volume 60m", "liquidated 60m usd", "volume 1.5m",  # no "15m" key poisoning; "60m" only a window with window words
    "total liquidations 44977 usd", "liquidated 25 btc", "volume 800-900",  # derived / invented
    "delta +812.3", "volume rose by 4500.2 vs 4600.2 on nov 25"])
def test_unsupported_or_misattributed_numbers_are_rejected(text: str) -> None:
    assert bad(text), text


def test_non_quantity_words_do_not_trigger_the_quantity_guard() -> None:
    for w in ("contraction", "longer", "shorter", "liquidity", "oil", "asking", "ethereum", "sizeable", "buyback"):
        assert not _QTY.search(w), w
    assert not unsupported_number_hits(momentum(reasoning_summary="contraction in the last 24 bars; longer wicks near 58920 and 22 liquidity pockets"), PKT)


def test_dates_are_exempt_but_units_and_ranges_are_not() -> None:
    assert _DATE.sub(" ", "11-24 and nov 25 and 2/3").split() == ["and", "and"]
    assert _DATE.search("volume 5-24 btc") is None and _DATE.search("volume 800-900") is None and _DATE.search("may 900") is None


def test_pools_come_from_values_not_keys_or_counts() -> None:
    pools = _pools(PKT)
    flat = {x for k, p in pools.items() if k != "minutes" for s in p.values() for x in s}
    assert 1.5e7 not in flat and 5e6 not in flat and 60.0 not in flat and 3.0 not in flat and 60.0 in pools["minutes"][""]  # key "15m"/"5m", events never; lookback_minutes only as a window
    assert 35491.0 in pools["liq_long"][""] and 35491.0 not in pools["liq_short"][""] and 9486.0 in pools["liq_short"][""]
    assert 59050.0 in pools["price"][""] and 59050.0 not in pools["qty"][""] and 1234.5 in pools["qty"][""] and 812.3 in pools["qty"]["-"]


def test_unparseable_input_supports_nothing() -> None:
    assert unsupported_number_hits(momentum(reasoning_summary="volume 4500.2"), "volume is 4500.2") and unsupported_number_hits(momentum(reasoning_summary="volume 4500.2"), "{}")


def test_upstream_analyst_quantities_are_available_to_downstream_agents_only_as_quoted() -> None:
    digest = 'SNAPSHOT_DIGEST:\n{"x":1}\nANALYST_REPORTS:\norderflow: {"reasoning_summary": "delta -812.3 on the 15m candle", "data_quality": "ok"}'
    assert not unsupported_number_hits(momentum(reasoning_summary="orderflow reported delta -812.3"), digest)
    assert unsupported_number_hits(momentum(reasoning_summary="orderflow reported delta -900.3"), digest)


# ---------- liquidation policy: observed-only evidence is informational, never reliable ----------
def test_liquidations_are_never_reliable_and_missing_totals_are_not_zero() -> None:
    snap = snap_with()
    ids = evd.source_ids(snap)
    assert "liquidations" not in ids["reliable"] and "liquidations" in ids["incomplete"]
    assert "INFORMATIONAL" in evd.live_context(snap)["liquidations"]["evidence_status"]
    empty = snap.model_copy(update={"context": snap.context.model_copy(update={"liquidations": snap.context.liquidations.model_copy(update={"events": ()})})})
    liq = evd.live_context(empty)["liquidations"]
    assert liq["long_liquidated_usd"] is None and liq["short_liquidated_usd"] is None and "liquidations" not in {s for g in evd.source_ids(empty).values() for s in g}


def test_liquidations_cannot_carry_a_directional_orderflow_bias_or_be_cited_by_other_agents() -> None:
    snap = snap_with()
    res = run(snap, Scripted({"orderflow": {"directional_bias": "bullish", "reliable_evidence": [ev("liquidations", "short liquidations observed")]}}))
    assert failed(res, "orderflow") == "GUARD_VIOLATION" and res.status == "WAIT"
    res = run(snap, Scripted({"momentum": {"supporting_evidence": [ev("liquidations", "long liquidations observed")]}}))
    assert failed(res, "momentum") == "GUARD_VIOLATION" and res.status == "WAIT"


# ---------- review cycle 1 findings ----------
DIGEST = ("SNAPSHOT_DIGEST:\n" + json.dumps({"live_context": {"best_bid": 59999.9, "best_ask": 60000.1, "order_book": {"best_bids": [[59999.9, 1.0]], "best_asks": [[60000.1, 2.5]]},
                                                          "liquidations": {"lookback_minutes": 60, "events": 2, "long_liquidated_usd": 35491, "short_liquidated_usd": None}}})
          + '\nANALYST_REPORTS:\nstructure: {"invalidation_levels": [59800.0], "zones": [{"low": 59700.0, "high": 59750.0}]}\n'
            'momentum: {"reasoning_summary": "long liquidations of 35491 usd; volume 4500.2 btc"}')


def bad2(text: str) -> bool:
    return bool(unsupported_number_hits(momentum(reasoning_summary=text), DIGEST))


@pytest.mark.parametrize("text", [
    "best bid 59999.9", "best ask 60000.1", "bid at 59999.9", "bids stacked near 59999.9", "bid 1.0 btc at 59999.9", "bid 59999.9 (1.0 btc)", "asks above 60000.1", "traded at 60000.1",
    "volume spike at 59999.9", "volume 4500.2 btc with bid 59999.9",
    "long liquidations of 35491 usd", "liquidated 35491 usd long, none short", "liquidations: long 35491 usd; shorts unknown",
    "long liquidated 35491 usd, short liquidated none", "liquidated longs 35491"])
def test_review1_honest_price_and_liquidation_phrases_are_accepted(text: str) -> None:
    assert not bad2(text), text


@pytest.mark.parametrize("text", [
    "liquidations are quiet, volume 35491 btc", "longs liquidated while volume 35491", "volume 59800", "delta 59700 btc",  # liquidation total / structure level passed off as a size
    "long liquidations of 35491 usd; volume 35491",
    "volume of about 500m", "traded roughly 900m", "sold over 100m", "volume for 800m", "bought in 700m", "volume over 90m", "volume 900m ago", "volume 15m", "delta 5m",  # NNm
    "delta 12-25", "volume 11-24", "7 contracts", "bought 15 btc", "sold 20 contracts", "volume $15", "liquidated 18 usd",  # dates / small ints with a unit
    "liquidated 9999 usd short", "short liquidations 0 usd", "short liquidated 9486 usd"])  # short side is None (not observed), never zero
def test_review1_false_accepts_are_rejected(text: str) -> None:
    assert bad2(text), text


def test_review1_one_sided_liquidations_report_null_not_zero_for_the_unobserved_side() -> None:
    liq = evd.live_context(snap_with())["liquidations"]
    assert liq["long_liquidated_usd"] and liq["short_liquidated_usd"] is None


@pytest.mark.parametrize("text", [
    "long liquidations of 35491 usd outweigh short liquidations of 9486 usd", "liquidated 35491 usd long, 9486 usd short", "long liquidated 35491 usd, short liquidated 9486 usd",
    "liquidations: long 35491 usd; short 9486 usd", "short liquidated 9486 usd, long 35491", "liquidated longs 35491, shorts 9486"])
def test_review1_honest_two_sided_liquidation_sentences_are_accepted(text: str) -> None:
    assert not bad(text), text


@pytest.mark.parametrize("text", ["long liquidations of 9486 usd outweigh short liquidations of 35491 usd", "liquidations: long 9486 usd; short 35491 usd", "short liquidated 35491 usd, long 9486"])
def test_review1_swapped_two_sided_liquidation_sentences_are_rejected(text: str) -> None:
    assert bad(text), text


# ---------- review cycle 2 findings ----------
def test_review2_digest_forming_candle_prices_are_not_sizes() -> None:
    from orderflow_ai.evidence import digest_packet
    dg, snap = digest_packet(snap_with()), snap_with()
    forming = [p for t in snap.timeframes if t.candles.provisional for p in (t.candles.provisional.high, t.candles.provisional.close)]
    assert forming and not any(unsupported_number_hits(momentum(reasoning_summary=f"volume at {p}"), dg) for p in forming)  # as a price (preposition): fine
    assert all(unsupported_number_hits(momentum(reasoning_summary=f"volume {p}"), dg) for p in forming)  # as a size: not


@pytest.mark.parametrize("text", ["longs liquidated 35491 usd, shorts 0", "short liquidations 0", "0 short liquidations", "volume 15btc", "volume 15usd", "sold 9eth", "sold at 60001 btc",
                                  "bid at 59999.9 btc", "volume 7 contracts", "net 99999 on the tape", "outflow 99999", "vol 99999", "qty 99999", "dumped 99999"])
def test_review2_zero_liquidation_glued_unit_and_vocabulary_holes_are_closed(text: str) -> None:
    assert bad2(text), text


def test_review2_packet_window_minutes_make_nnm_a_duration_only_when_the_packet_says_so() -> None:
    assert not bad("observed liquidations over 60m lean long: 35491 usd long") and not bad("liquidations in 60m: long 35491 usd")
    assert bad("volume 60m") and bad("liquidated 60m usd") and bad("volume over 90m") and bad("delta over 500m") and bad("bought 60m")


@pytest.mark.parametrize("text", ["delta: 60m", "volume of 60m", "volume was 60m", "buy volume of 60m", "delta printed 60m", "delta of -60m", "bought a net 60m", "net buying 60m",
                                  "liquidations 60m", "longs liquidated 60m", "liquidations: long 60m", "volume at 60m", "60m contracts", "buyers 60m", "bid wall 60m"])
def test_review3_bare_packet_window_number_is_still_a_size_without_a_duration_cue(text: str) -> None:
    assert bad(text), text


@pytest.mark.parametrize("text", ["liquidations over 60m: longs 35491 usd", "1 liquidation event in the 60m lookback", "delta -812.3 over the last 60m", "volume 4500.2 within 60m"])
def test_review3_honest_duration_sentences_are_accepted(text: str) -> None:
    assert not bad(text), text


def test_review3_prose_duration_does_not_pool_millions() -> None:
    d = 'SNAPSHOT_DIGEST:\n{"live_context":{"liquidations":{"lookback_minutes":60}}}\nANALYST_REPORTS:\nmomentum: {"reasoning_summary": "delta over 60m: 5.0"}'
    assert 6e7 not in _pools(d)["qty"][""] and unsupported_number_hits(momentum(reasoning_summary="delta 60000000"), d)
