import { describe, expect, it } from "vitest";
import { decisionOf, riskReward, summarize, workflowNodes } from "./derive";
import { MOCK_LONG, MOCK_SHORT, MOCK_WAIT_GATED } from "./fixtures";
import type { AnalysisResult } from "./types";

describe("decision", () => {
  it("LONG / SHORT come only from a COMPLETE trader proposal", () => {
    expect(decisionOf(MOCK_LONG)).toBe("LONG"); expect(decisionOf(MOCK_SHORT)).toBe("SHORT");
  });
  it("a gate-withheld proposal is WAIT, never its direction", () => {
    expect(MOCK_WAIT_GATED.withheld_trader_proposal_audit_only).not.toBeNull();
    expect(MOCK_WAIT_GATED.trader).toBeNull();
    expect(decisionOf(MOCK_WAIT_GATED)).toBe("WAIT");
  });
  it("COMPLETE + NO_TRADE displays as WAIT", () => {
    const r = { ...MOCK_LONG, trader: { ...MOCK_LONG.trader!, decision: "NO_TRADE" as const } };
    expect(decisionOf(r)).toBe("WAIT");
  });
});

describe("riskReward (derived, labelled as such in the UI)", () => {
  it("risk = |entry mid - stop|, rr per target", () => {
    const rr = riskReward({ ...MOCK_LONG.trader!, entry_low: 100, entry_high: 102, stop_loss: 96, take_profits: [111, 121] })!;
    expect(rr.risk).toBe(5); expect(rr.rewards.map((x) => x.rr)).toEqual([2, 4]);
  });
  it("is null for NO_TRADE / missing levels / zero risk (never a fake number)", () => {
    expect(riskReward(null)).toBeNull();
    expect(riskReward({ ...MOCK_LONG.trader!, decision: "NO_TRADE", entry_low: null, entry_high: null, stop_loss: null, take_profits: [] })).toBeNull();
    expect(riskReward({ ...MOCK_LONG.trader!, entry_low: 100, entry_high: 100, stop_loss: 100 })).toBeNull();
  });
  it("fixture levels give a positive R:R", () => { expect(riskReward(MOCK_LONG.trader)!.rewards[0].rr).toBeGreaterThan(0); });
});

describe("workflowNodes", () => {
  const by = (r: AnalysisResult | null) => Object.fromEntries(workflowNodes(r).map((n) => [n.id, n]));
  it("no result: everything pending, nothing running", () => {
    const n = workflowNodes(null); expect(n.every((x) => x.state === "pending")).toBe(true); expect(n).toHaveLength(10);
  });
  it("COMPLETE run: all completed; analysts share a column, researchers share a column", () => {
    const n = by(MOCK_LONG); expect(Object.values(n).every((x) => x.state === "completed")).toBe(true);
    expect(new Set(["trend", "structure", "orderflow", "momentum"].map((k) => n[k].column))).toEqual(new Set([1]));
    expect(n.bull.column).toBe(n.bear.column); expect(n.bull.deps).toEqual(["trend", "structure", "orderflow", "momentum"]);
    expect(n.debate.deps).toEqual(["bull", "bear"]);
  });
  it("gated run: trader failed with the gate note, final blocked", () => {
    const n = by(MOCK_WAIT_GATED); expect(n.trader.state).toBe("failed"); expect(n.trader.note).toContain("directional gate"); expect(n.final.state).toBe("blocked");
  });
  it("not_run agents are blocked, failed stay failed", () => {
    const r = { ...MOCK_LONG, status: "WAIT" as const, trader: null, debate: null, wait_reasons: ["x"], executions: MOCK_LONG.executions.map((e) => (e.agent === "bull" ? { ...e, status: "failed" as const, error_code: "TIMEOUT" } : e.agent === "bear" || e.agent === "trader" ? { ...e, status: "not_run" as const } : e)) };
    const n = by(r); expect(n.bull.state).toBe("failed"); expect(n.bear.state).toBe("blocked"); expect(n.debate.state).toBe("blocked");
  });
  it("summarize keeps real fields only", () => { expect(summarize(MOCK_LONG)).toMatchObject({ id: MOCK_LONG.analysis_run_id, status: "COMPLETE", decision: "LONG", calls: 7 }); });
});
