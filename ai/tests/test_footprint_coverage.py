"""Phase 2.1: footprint coverage is three-valued (verified / incomplete / unverified) and never inferred from `coverage_start` alone.
Offline: parser-level fixtures plus the fake terminal; conftest blocks sockets."""
from __future__ import annotations

import copy

import pytest
from pydantic import ValidationError

from orderflow_ai.collector import TIMEFRAMES
from orderflow_ai.parsers import VOLUME_ABS_TOL, VOLUME_REL_TOL, parse_footprint, volume_check
from orderflow_ai.schemas import INTERVAL_MS
from orderflow_ai.snapshot import FootprintCandle, FootprintSeries, MarketSnapshot
from tests.fake_terminal import NOW, Terminal, footprint, klines
from tests.test_collector import collect, tf_data

TF = "1m"
STEP = INTERVAL_MS[TF]


def kv(tf: str = TF, volume: float = 10.0) -> dict[int, float]:
    return {int(r[0]): r[5] for r in klines(tf, NOW, volume=volume)}  # fixture footprint candles hold 10.0 each


def payload(tf: str = TF, **over):
    """5 closed candles + 1 forming; coverage_start=1 so no candle is excluded by `coverage_start` unless a test says so."""
    return footprint(tf, NOW, **{"coverage_start_ms": 1, "gaps": 0, **over})


def parse(p, tf: str = TF, klines_vol="default"):
    return parse_footprint(p, tf, NOW, 60, kv(tf) if klines_vol == "default" else klines_vol)


def cov(fp: FootprintSeries) -> list[str]:
    return [c.coverage for c in fp.candles]


# 1. candle entirely before coverage start
def test_candle_before_coverage_start_is_incomplete() -> None:
    fp = parse(footprint(TF, NOW, cov_offset_candles=5, gaps=0))  # coverage starts 1 s into the oldest candle
    assert cov(fp) == ["incomplete", "verified", "verified", "verified", "verified"]
    assert "before the terminal began holding trades" in fp.candles[0].coverage_reason and not fp.candles[0].fully_covered and fp.partial
    late = parse(footprint(TF, NOW, cov_offset_candles=5, gaps=0, coverage_start_ms=NOW))  # whole window precedes coverage
    assert late.available and cov(late) == ["incomplete"] * 5


# 2. after coverage start, no evidence of internal gaps -> only now may it be verified (and series may be complete)
def test_candle_after_coverage_start_with_clean_evidence_is_verified() -> None:
    fp = parse(payload())
    assert cov(fp) == ["verified"] * 5 and all(c.fully_covered and c.volume_check == "consistent" for c in fp.candles)
    assert not fp.missing_intervals and fp.id_gaps == 0 and not fp.partial


# 3. known missing interval invalidates the affected (boundary) candles only
def test_known_missing_interval_invalidates_adjacent_candles() -> None:
    p = payload()
    del p["footprint"][2]
    fp = parse(p)
    assert len(fp.missing_intervals) == 1 and len(fp.candles) == 4
    assert cov(fp) == ["verified", "incomplete", "incomplete", "verified"]
    assert all("adjacent to a missing footprint bucket" in c.coverage_reason for c in fp.candles[1:3]) and fp.partial


# 4. material footprint-vs-kline mismatch
def test_material_volume_mismatch_is_incomplete_and_raw_values_are_kept() -> None:
    p = payload()
    p["footprint"][3]["levels"] = [[600000, 1.0, 0.5]]  # 1.5 captured of 10.0
    c = parse(p).candles[3]
    assert (c.coverage, c.volume_check, c.fully_covered) == ("incomplete", "footprint_lower", False)
    assert c.footprint_volume == 1.5 and c.kline_volume == 10.0  # raw, neither scaled nor topped up


# 5. matching volumes without independent proof of completeness
def test_matching_volume_alone_never_verifies() -> None:
    fp = parse(payload(gaps=None), klines_vol=kv())  # volumes agree, but the terminal gives no id-continuity evidence
    assert all(c.volume_check == "consistent" and c.coverage == "unverified" and not c.fully_covered for c in fp.candles) and fp.partial
    assert "id-gap counter" in fp.candles[0].coverage_reason


def test_volume_check_tolerance_edges() -> None:
    assert volume_check(100.0, 100.0 + VOLUME_REL_TOL * 100.0 * 0.99) == "consistent"  # float / finalisation noise
    assert volume_check(100.0, 100.0 + VOLUME_REL_TOL * 100.0 * 1.5) == "footprint_lower"
    assert volume_check(100.15, 100.0) == "footprint_higher"
    assert volume_check(0.0005, 0.0) == "consistent" and volume_check(0.0, 0.5) == "footprint_lower"  # absolute floor for tiny volumes
    assert volume_check(1.0, None) == "kline_missing" and VOLUME_ABS_TOL > 0


def test_footprint_volume_above_kline_is_unverified_not_incomplete() -> None:
    p = payload()
    p["footprint"][1]["levels"] = [[600000, 30.0, 30.0]]
    c = parse(p).candles[1]
    assert (c.coverage, c.volume_check) == ("unverified", "footprint_higher") and "disagree" in c.coverage_reason


# 6. session-wide gap counter with no per-candle attribution
def test_session_gap_counter_makes_everything_unverified_not_verified() -> None:
    fp = parse(payload(gaps=3))
    assert cov(fp) == ["unverified"] * 5 and fp.id_gaps == 3 and fp.partial
    assert "3 session-wide" in fp.candles[0].coverage_reason and any("cannot be attributed" in w for w in fp.warnings)
    mixed = payload(gaps=3)
    mixed["footprint"][0]["levels"] = [[600000, 1.0, 0.0]]
    assert parse(mixed).candles[0].coverage == "incomplete"  # known loss is still reported as such, not downgraded to "unknown"


# 7. missing kline counterpart
@pytest.mark.parametrize("vols", [None, {}, {k: v for k, v in kv().items() if k % (5 * STEP) == 0}])
def test_missing_kline_counterpart_is_unverified(vols) -> None:
    fp = parse(payload(), klines_vol=vols)
    missing = [c for c in fp.candles if c.kline_volume is None]
    assert missing and all(c.coverage == "unverified" and c.volume_check == "kline_missing" for c in missing)
    assert all(c.coverage == "verified" for c in fp.candles if c.kline_volume is not None)


# 8. missing footprint bucket
def test_missing_footprint_bucket_is_never_complete() -> None:
    p = payload()
    del p["footprint"][3]
    fp = parse(p)
    (gap,) = fp.missing_intervals
    assert gap.missing_count == 1 and fp.partial
    assert not any(c.open_time == gap.start for c in fp.candles)  # nothing fabricated for the hole


# 9. several timeframes, different coverage boundaries
def test_timeframes_with_different_coverage_boundaries() -> None:
    term = Terminal()
    offsets = {"1m": 5, "2m": 3, "3m": 2, "5m": 4, "15m": 1, "1h": 2, "4h": 1}
    for tf, off in offsets.items():
        term.overrides[("/api/footprint", tf)] = _json(footprint(tf, NOW, cov_offset_candles=off))
    snap = collect(term)
    for tf, off in offsets.items():
        fp = tf_data(snap, tf).footprint
        assert fp.available and fp.partial
        assert fp.candles[0].coverage == "incomplete" and [c.coverage for c in fp.candles[1:]] == ["verified"] * (len(fp.candles) - 1)
        assert len(fp.candles) == off  # the forming candle is excluded; boundary differs per timeframe
    assert set(offsets) == set(TIMEFRAMES)


def _json(body):
    import httpx
    return httpx.Response(200, json=body)


# 10. series-level partial stays consistent with per-candle coverage
@pytest.mark.parametrize("make", [lambda: payload(), lambda: payload(gaps=2), lambda: payload(gaps=None), lambda: footprint(TF, NOW, gaps=0),
                                  lambda: _holed()])
def test_series_partial_matches_candle_coverage(make) -> None:
    fp = parse(make())
    all_verified = all(c.coverage == "verified" for c in fp.candles)
    assert fp.partial == (not all_verified or bool(fp.missing_intervals) or fp.id_gaps != 0)


def _holed():
    p = payload()
    del p["footprint"][1]
    return p


def test_model_rejects_inconsistent_partial_and_coverage_states() -> None:
    fp = parse(payload(gaps=3))
    with pytest.raises(ValidationError, match="partial=False"):
        FootprintSeries.model_validate({**fp.model_dump(), "partial": False})  # unverified candles cannot sit in a "complete" series
    c = parse(payload()).candles[0].model_dump()
    with pytest.raises(ValidationError, match="fully_covered"):
        FootprintCandle.model_validate({**c, "coverage": "unverified"})  # bool and tri-state must agree
    with pytest.raises(ValidationError, match="consistent kline volume"):
        FootprintCandle.model_validate({**c, "volume_check": "kline_missing"})  # verified needs the cross-check
    with pytest.raises(ValidationError):
        FootprintCandle.model_validate({**c, "coverage": "mostly"})


# 11. nothing fabricated, reconstructed or scaled
def test_no_volume_is_fabricated_or_reconstructed() -> None:
    p = payload(gaps=3)
    p["footprint"][2]["levels"] = [[600000, 1.0, 0.5]]
    before = copy.deepcopy(p)
    fp = parse(p)
    assert p == before  # input untouched
    for raw, c in zip([r for r in before["footprint"] if r["t"] < NOW - NOW % STEP], fp.candles):
        assert [(lv.bid_volume, lv.ask_volume) for lv in c.levels] == [(b, a) for _, b, a in raw["levels"]]  # levels exactly as received
        assert c.footprint_volume == sum(b + a for _, b, a in raw["levels"]) and c.trades == raw["trades"]
    assert fp.candles[2].footprint_volume == 1.5 and fp.candles[2].kline_volume == 10.0  # shortfall is reported, never filled


# 12. snapshot serialization / validation of the coverage state
def test_snapshot_roundtrip_preserves_coverage_state() -> None:
    term = Terminal()
    term.overrides[("/api/footprint", "1m")] = _json(footprint("1m", NOW, gaps=4))
    snap = collect(term)
    again = MarketSnapshot.model_validate_json(snap.model_dump_json())
    assert again == snap
    fp = tf_data(again, "1m").footprint
    assert {c.coverage for c in fp.candles} <= {"incomplete", "unverified"} and fp.partial and fp.id_gaps == 4
    clean = tf_data(collect(), "1m").footprint  # fixture terminal: gaps=0, klines present -> verified after the boundary candle
    assert [c.coverage for c in clean.candles] == ["incomplete", "verified", "verified", "verified", "verified"]
    with pytest.raises(ValidationError):
        d = again.model_dump()
        d["timeframes"][0]["footprint"]["candles"][0]["coverage"] = "verified"  # tampering breaks the invariant
        MarketSnapshot.model_validate(d)


def test_schema_version_is_2_and_v1_snapshots_are_rejected() -> None:
    snap = collect()
    d = snap.model_dump(mode="json")
    assert snap.schema_version == "2" and d["schema_version"] == "2" and '"schema_version":"2"' in snap.model_dump_json()
    with pytest.raises(ValidationError, match="schema_version"):
        MarketSnapshot.model_validate({**d, "schema_version": "1"})  # never silently read as v2
    v1 = copy.deepcopy(d)
    v1["schema_version"] = "1"
    for tf in v1["timeframes"]:
        for c in tf["footprint"]["candles"]:
            for k in ("coverage", "coverage_reason", "footprint_volume", "kline_volume", "volume_check"):
                c.pop(k)
    with pytest.raises(ValidationError):
        MarketSnapshot.model_validate(v1)


# ---------- Phase 3.7: per-candle verification against terminal-confirmed gap windows ----------
LO = NOW - NOW % STEP  # open of the forming candle; closed candles open at LO-5S .. LO-S


def win(prev: int, nxt: int, ts_certain: bool = True, first_id: int = 10, last_id: int = 20) -> dict:
    return {"first_id": first_id, "last_id": last_id, "prev_ts": prev, "next_ts": nxt, "ts_certain": ts_certain}


def gapped(*windows: dict, complete=True, gaps=None, **over):
    return payload(gaps=len(windows) if gaps is None else gaps, gap_windows=list(windows), gap_windows_complete=complete, **over)


def opens_cov(fp: FootprintSeries) -> dict[int, str]:
    return {int(c.open_time.timestamp() * 1000) - LO: c.coverage for c in fp.candles}  # key: offset from LO


def test_single_gap_only_overlapping_candles_are_incomplete_and_later_ones_verify() -> None:
    fp = parse(gapped(win(LO - 3 * STEP + 30_000, LO - 2 * STEP + 10_000)))  # prev in candle -3, next in candle -2
    assert opens_cov(fp) == {-5 * STEP: "verified", -4 * STEP: "verified", -3 * STEP: "incomplete", -2 * STEP: "incomplete", -STEP: "verified"}
    assert fp.partial and fp.id_gaps == 1 and "historical-gap" not in "".join(fp.warnings)
    assert "overlaps a historical aggTrade id-gap window" in fp.candles[2].coverage_reason
    assert fp.candles[0].fully_covered and "none overlapping" in fp.candles[0].coverage_reason


def test_candle_before_and_after_gap_verify_and_gap_inside_one_candle_hits_only_it() -> None:
    fp = parse(gapped(win(LO - 3 * STEP + 5_000, LO - 3 * STEP + 6_000)))
    assert opens_cov(fp) == {-5 * STEP: "verified", -4 * STEP: "verified", -3 * STEP: "incomplete", -2 * STEP: "verified", -STEP: "verified"}


def test_multiple_gap_windows() -> None:
    fp = parse(gapped(win(LO - 5 * STEP + 1_000, LO - 5 * STEP + 2_000), win(LO - STEP + 1_000, LO - STEP + 2_000)))
    assert opens_cov(fp) == {-5 * STEP: "incomplete", -4 * STEP: "verified", -3 * STEP: "verified", -2 * STEP: "verified", -STEP: "incomplete"}


def test_gap_spanning_several_candles_marks_all_of_them_including_those_between() -> None:
    fp = parse(gapped(win(LO - 5 * STEP + 1_000, LO - STEP + 1_000)))
    assert set(cov(fp)) == {"incomplete"}


def test_boundary_timestamps_are_conservative_on_both_ends() -> None:
    # next_ts == candle open: the trade at that instant belongs to the candle, missing trades may share its timestamp -> incomplete
    assert opens_cov(parse(gapped(win(LO - 4 * STEP + 5_000, LO - 2 * STEP))))[-2 * STEP] == "incomplete"
    # prev_ts == candle close == next candle's open: that last observed trade is in the NEXT candle, so the earlier candle is untouched
    got = opens_cov(parse(gapped(win(LO - 3 * STEP, LO - 3 * STEP + 5_000))))
    assert got[-4 * STEP] == "verified" and got[-3 * STEP] == "incomplete"
    # prev_ts one ms before candle close lies inside it
    assert opens_cov(parse(gapped(win(LO - 3 * STEP - 1, LO - 3 * STEP + 5_000))))[-4 * STEP] == "incomplete"
    # equal timestamps: zero-width window still hits its candle only
    got = opens_cov(parse(gapped(win(LO - 3 * STEP + 7_000, LO - 3 * STEP + 7_000))))
    assert got[-3 * STEP] == "incomplete" and got[-4 * STEP] == got[-2 * STEP] == "verified"


@pytest.mark.parametrize("bad", [
    win(LO - 2 * STEP + 9_000, LO - 2 * STEP + 1_000),  # out-of-order: next before prev, even if the backend claims certainty
    win(LO - 2 * STEP, LO - 2 * STEP + 1, ts_certain=False),  # backend flagged uncertain
    {**win(1, 2), "ts_certain": "yes"}, {**win(1, 2), "prev_ts": None}, {**win(1, 2), "prev_ts": 0}, {**win(1, 2), "next_ts": 2.5},
    {**win(1, 2), "first_id": True}, {**win(1, 2), "first_id": 30, "last_id": 20}, {"first_id": 1, "last_id": 2}, "garbage", None, [1, 2],
])
def test_uncertain_or_malformed_window_fails_closed_for_every_candle(bad) -> None:
    fp = parse(payload(gaps=1, gap_windows=[bad], gap_windows_complete=True))
    assert cov(fp) == ["unverified"] * 5 and fp.partial


def test_missing_truncated_or_inconsistent_window_metadata_fails_closed() -> None:
    w = win(LO - 3 * STEP, LO - 3 * STEP + 1)
    for p in (payload(gaps=1),  # an old terminal: counter only
              payload(gaps=1, gap_windows=[w]),  # completeness not asserted
              payload(gaps=1, gap_windows=[w], gap_windows_complete=False),  # truncated history
              payload(gaps=1, gap_windows=[w], gap_windows_complete="true"),
              payload(gaps=1, gap_windows=None, gap_windows_complete=True),
              payload(gaps=1, gap_windows="x", gap_windows_complete=True),
              payload(gaps=1, gap_windows=[], gap_windows_complete=True),  # counter says a gap exists, list is empty: not proof of anything
              payload(gaps=2, gap_windows=[w], gap_windows_complete=True),  # fewer windows than counted gaps
              payload(gaps=1, gap_windows=[w, w], gap_windows_complete=True)):
        fp = parse(p)
        assert cov(fp) == ["unverified"] * 5 and "cannot attribute" in fp.candles[0].coverage_reason, p
    trunc = parse(payload(gaps=3, gap_windows=[w], gap_windows_complete=False))
    assert "not confirmed complete" in trunc.candles[0].coverage_reason and any("cannot be attributed" in x for x in trunc.warnings)


def test_truncated_history_cannot_hide_a_dropped_window_even_for_candles_outside_the_listed_ones() -> None:
    fp = parse(payload(gaps=60, gap_windows=[win(LO - 3 * STEP, LO - 3 * STEP + 1)] * 50, gap_windows_complete=False))
    assert cov(fp) == ["unverified"] * 5


def test_empty_complete_window_list_is_trusted_only_together_with_zero_gap_counter() -> None:
    assert cov(parse(payload(gaps=0, gap_windows=[], gap_windows_complete=True))) == ["verified"] * 5
    assert cov(parse(payload(gaps=0))) == ["verified"] * 5  # unchanged legacy behaviour
    assert cov(parse(payload(gaps=None, gap_windows=[], gap_windows_complete=True))) == ["unverified"] * 5  # no counter: still no proof


def test_existing_vetoes_still_apply_to_candles_outside_every_gap_window() -> None:
    w = win(LO - 3 * STEP + 5_000, LO - 3 * STEP + 6_000)
    low = gapped(w)
    low["footprint"][4]["levels"] = [[600000, 1.0, 0.5]]  # candle -1: material volume shortfall
    assert opens_cov(parse(low))[-STEP] == "incomplete"
    high = gapped(w)
    high["footprint"][4]["levels"] = [[600000, 30.0, 30.0]]
    assert opens_cov(parse(high))[-STEP] == "unverified"
    assert opens_cov(parse(gapped(w), klines_vol={}))[-STEP] == "unverified"  # no kline to cross-check
    holed = gapped(win(LO - 5 * STEP + 5_000, LO - 5 * STEP + 6_000))
    del holed["footprint"][3]  # missing bucket at offset -2: both neighbours are boundary candles
    assert opens_cov(parse(holed)) == {-5 * STEP: "incomplete", -4 * STEP: "verified", -3 * STEP: "incomplete", -STEP: "incomplete"}
    assert opens_cov(parse(gapped(w, recovery_ok=False)))[-STEP] == "unverified"  # failed REST recovery
    assert opens_cov(parse(gapped(w, backfill_ok=False)))[-STEP] == "unverified"


def test_coverage_start_veto_applies_before_gap_windows() -> None:
    p = gapped(win(LO - 2 * STEP + 5_000, LO - 2 * STEP + 6_000), coverage_start_ms=LO - 3 * STEP + 1)
    assert opens_cov(parse(p)) == {-5 * STEP: "incomplete", -4 * STEP: "incomplete", -3 * STEP: "incomplete", -2 * STEP: "incomplete", -STEP: "verified"}
    assert "before the terminal began holding trades" in parse(p).candles[0].coverage_reason
    clean = parse(gapped(win(LO - 5 * STEP - 9_000, LO - 5 * STEP - 8_000), coverage_start_ms=LO - 5 * STEP + 1))  # gap wholly before every candle
    assert cov(clean)[1:] == ["verified"] * 4


def test_window_wholly_outside_returned_candles_leaves_them_verified_but_series_stays_partial() -> None:
    fp = parse(gapped(win(LO - 50 * STEP, LO - 49 * STEP)))
    assert cov(fp) == ["verified"] * 5 and fp.partial and fp.id_gaps == 1  # series-level partial keeps the session counter


def test_model_still_rejects_complete_series_with_id_gaps() -> None:
    fp = parse(gapped(win(LO - 3 * STEP, LO - 3 * STEP + 1)))
    with pytest.raises(ValidationError, match="partial=False"):
        FootprintSeries.model_validate({**fp.model_dump(), "partial": False})


def test_gap_window_payload_is_not_mutated_and_roundtrips_via_collector() -> None:
    p = gapped(win(LO - 3 * STEP + 5_000, LO - 3 * STEP + 6_000))
    before = copy.deepcopy(p)
    parse(p)
    assert p == before
    term = Terminal()
    term.overrides[("/api/footprint", "1m")] = _json(footprint("1m", NOW, coverage_start_ms=1, gaps=1, gap_windows_complete=True,
                                                               gap_windows=[win(LO - 3 * STEP + 5_000, LO - 3 * STEP + 6_000)]))
    snap = collect(term)
    again = MarketSnapshot.model_validate_json(snap.model_dump_json())
    assert again == snap and cov(tf_data(again, "1m").footprint) == ["verified", "verified", "incomplete", "verified", "verified"]
