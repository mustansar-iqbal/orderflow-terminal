"""Guards the roadmap: requirement IDs may not be silently dropped, and Phase 4-7 features must not exist before approval."""
from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ROADMAP = (ROOT / "ARCHITECTURE_ROADMAP.md").read_text()
REQUIRED = {"HV": 6, "RM": 7, "PS": 5, "EP": 4, "PM": 3, "PE": 4}
FUTURE_MODULE_WORDS = ("risk", "sizing", "position", "validation", "montecarlo", "monte_carlo", "backtest", "paper", "monitor", "performance", "planner", "broker", "execution")


def test_every_requirement_id_is_documented_in_body_and_traceability() -> None:
    for prefix, n in REQUIRED.items():
        for i in range(1, n + 1):
            assert len(re.findall(rf"\*\*{prefix}-{i}\*\*", ROADMAP)) == 1, f"{prefix}-{i} missing from requirement list"
        assert f"{prefix}-1 … {prefix}-{n}" in ROADMAP, f"{prefix} missing from traceability table"


def test_roadmap_keeps_the_hard_boundaries() -> None:
    for phrase in ("PAPER only", "No broker integration", "fails closed", "UNVALIDATED", "Not adopted", "No code is copied", "separate"):
        assert phrase in ROADMAP, phrase


def test_future_phase_features_are_not_implemented_yet() -> None:
    """Phase 2 scope: remove an entry here only when its phase is explicitly approved."""
    names = [p.stem.lower() for p in (ROOT / "orderflow_ai").rglob("*.py")]
    assert [n for n in names if any(w in n for w in FUTURE_MODULE_WORDS)] == []


def test_phase3_is_documented_as_opinion_only_and_later_phases_stay_unstarted() -> None:
    assert "opinions, not trade approvals" in ROADMAP and "NOT live-verified" in ROADMAP
    assert ROADMAP.count("not started") >= 6  # Phases 4-7 are untouched
