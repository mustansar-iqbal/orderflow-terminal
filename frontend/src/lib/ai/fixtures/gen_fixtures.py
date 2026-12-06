"""Regenerates the *.json fixtures next to this file: real AnalysisResult objects produced by the real pipeline (run_analysis) driven by the
OFFLINE synthetic MockProvider and a fake terminal. No network, no AWS, no Bedrock (the demo runner blocks sockets and asserts boto3 is not imported).
These are SYNTHETIC and used only by tests/screenshots; they are never bundled into the app.
Run:  ai/.venv/bin/python frontend/src/lib/ai/fixtures/gen_fixtures.py"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[5]
sys.dont_write_bytecode = True
sys.path[:0] = [str(ROOT / "ai" / "demo"), str(ROOT / "ai")]
import runner  # noqa: E402,F401  (installs the socket block)
import mock_provider as mp  # noqa: E402
import synth  # noqa: E402
from orderflow_ai.analysis import run_analysis  # noqa: E402
from orderflow_ai.config import Settings  # noqa: E402
from tests.test_collector import collect  # noqa: E402

for key, sc in synth.SCENARIOS.items():
    prov = mp.MockProvider(trader_overreach=sc.overreaching_trader)
    res = run_analysis(collect(synth.demo_terminal(sc)), lambda: prov, Settings(), agent_timeout=30)
    (Path(__file__).parent / f"mock_{key}.json").write_text(res.model_dump_json(indent=1) + "\n")
    print(key, sc.title, res.status, res.trader.decision if res.trader else None, "withheld" if res.withheld_trader_proposal_audit_only else "")
assert not any(runner.COUNTERS.values()), runner.COUNTERS
