"""Offline demo builder. Runs mock claims through the REAL numeric guard (imported read-only) and writes dist/dashboard.html.

Run with the AI venv:  PYTHONDONTWRITEBYTECODE=1 ai/.venv/bin/python demo/ai-guard-demo/build.py
No file under ai/, backend/, frontend/ is written; sockets are blocked so nothing can reach Bedrock/AWS/markets.
"""
from __future__ import annotations

import json
import socket
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.dont_write_bytecode = True
sys.path.insert(0, str(HERE.parents[1] / "ai"))


def _blocked(*a: object, **k: object) -> None:
    raise RuntimeError("network disabled in demo")


for _n in ("connect", "connect_ex", "bind", "sendto"):
    setattr(socket.socket, _n, _blocked)
socket.create_connection = socket.getaddrinfo = _blocked  # type: ignore[assignment]

from orderflow_ai import evidence as evd  # noqa: E402
from orderflow_ai.agents import _pools, unsupported_number_hits  # noqa: E402
from tests.analysis_helpers import snap_with  # noqa: E402
from tests.test_diagnostics import momentum  # noqa: E402
from tests.test_numeric_provenance import DIGEST, PKT  # noqa: E402

PACKETS = {"analyst": PKT, "digest": DIGEST}
# (packet, group, expected_ok, claims)
SETS = [
    ("analyst", "Dates & windows are not quantities", True, [
        "volume expanded 11-20 to 11-24 with delta -812.3", "volume 4500.2 on nov 25", "volume 4500.2 on Nov 25th and 24 Nov", "delta -812.3 over the last 60m",
        "delta -812.3 in the 60m window", "volume 4500.2 in the last 45m", "liquidations over 60m: longs 35491 usd", "volume 4500.2 within 60m"]),
    ("analyst", "Non-quantity words do not trigger the guard", True, [
        "volume contraction with delta -812.3", "contraction in the last 24 bars; longer wicks near 58920 and 22 liquidity pockets"]),
    ("analyst", "Prices may be quoted as prices", True, ["volume 1234.5 at 59050", "volume 1234.5 near the 58920-59000 lows"]),
    ("analyst", "Honest two-sided liquidations", True, [
        "liquidations over the last 60m: long 35491 usd vs short 9486 usd", "liquidations lean long (35491 usd vs 9486 usd short)",
        "long liquidations of 35491 usd outweigh short liquidations of 9486 usd", "liquidations: long 35491 usd; short 9486 usd", "liquidated longs 35491, shorts 9486"]),
    ("analyst", "Swapped liquidation sides are caught", False, [
        "short liquidations 35491 usd", "long liquidations 9486 usd", "long liquidated 9486 usd and short liquidated 35491 usd",
        "long liquidations of 9486 usd outweigh short liquidations of 35491 usd", "liquidations: long 9486 usd; short 35491 usd"]),
    ("analyst", "Price passed off as a size is caught", False, ["volume 59050", "delta 59000 btc", "bought 59049 btc"]),
    ("analyst", "Liquidation total passed off as volume is caught", False, ["volume 35491", "delta 9486 btc", "bought 35491 btc"]),
    ("analyst", "Invented or derived numbers are caught", False, [
        "total liquidations 44977 usd", "liquidated 25 btc", "volume 800-900", "delta +812.3", "volume rose by 4500.2 vs 4600.2 on nov 25"]),
    ("analyst", "'NNm' is a duration only with a duration cue", False, [
        "volume 60m", "liquidated 60m usd", "volume over 90m", "delta: 60m", "bought a net 60m", "bid wall 60m"]),
    ("digest", "Honest price / liquidation phrases (digest packet)", True, [
        "best bid 59999.9", "bids stacked near 59999.9", "bid 1.0 btc at 59999.9", "volume spike at 59999.9", "long liquidations of 35491 usd",
        "liquidations: long 35491 usd; shorts unknown", "long liquidated 35491 usd, short liquidated none"]),
    ("digest", "Unobserved side is null, never zero", False, ["short liquidations 0 usd", "longs liquidated 35491 usd, shorts 0", "short liquidated 9486 usd", "liquidated 9999 usd short"]),
    ("digest", "Structure levels / dates / units passed off as sizes", False, [
        "volume 59800", "delta 59700 btc", "delta 12-25", "7 contracts", "bought 15 btc", "volume $15", "volume 15btc"]),
]


def run(packet: str, text: str) -> dict:
    hits = unsupported_number_hits(momentum(reasoning_summary=text), PACKETS[packet])
    return {"accepted": not hits, "hit": hits[0][1] if hits else None}


def main() -> None:
    scenarios = []
    for packet, group, expected_ok, claims in SETS:
        for t in claims:
            r = run(packet, t)
            scenarios.append({"id": len(scenarios), "packet": packet, "group": group, "claim": t, "expected": "accept" if expected_ok else "reject",
                              "verdict": "accept" if r["accepted"] else "reject", "flagged": r["hit"]})
    pools = {k: {s: v for s, v in p.items() if v and s != "+"} for k, p in _pools(PKT).items()}  # "+" duplicates "" for the dashboard's purposes
    liq = evd.live_context(snap_with())["liquidations"]
    data = {"scenarios": scenarios, "packets": PACKETS, "pools": pools, "liquidation_policy": liq,
            "guard_ok": sum(s["expected"] == s["verdict"] for s in scenarios)}
    out = HERE / "dist"
    out.mkdir(exist_ok=True)
    html = (HERE / "dashboard.template.html").read_text().replace("/*DATA*/null", json.dumps(data, default=str, indent=1))
    (out / "dashboard.html").write_text(html)
    print(f"{data['guard_ok']}/{len(scenarios)} scenarios behave as expected")
    assert data["guard_ok"] == len(scenarios), [s for s in scenarios if s["expected"] != s["verdict"]]


if __name__ == "__main__":
    main()
