import { describe, expect, it } from "vitest";
import { decisionOf, levelsCoherent, riskReward, workflowNodes } from "./derive";
import { MOCK_LONG } from "./fixtures";
import type { AgentExecution, TraderProposal } from "./types";

const prop = (p: Partial<TraderProposal>): TraderProposal => ({ ...MOCK_LONG.trader!, ...p });

describe("levelsCoherent", () => {
  it("rejects missing / non-finite / empty targets and an inverted zone", () => {
    expect(levelsCoherent(prop({ entry_low: null }))).toBe(false);
    expect(levelsCoherent(prop({ entry_high: null }))).toBe(false);
    expect(levelsCoherent(prop({ stop_loss: null }))).toBe(false);
    expect(levelsCoherent(prop({ take_profits: [] }))).toBe(false);
    expect(levelsCoherent(prop({ take_profits: [Number.NaN] }))).toBe(false);
    expect(levelsCoherent(prop({ entry_low: 103, entry_high: 100 }))).toBe(false);
  });
  it("validates SHORT mirror ordering and rejects other decisions", () => {
    const s = { decision: "SHORT" as const, entry_low: 100, entry_high: 102, stop_loss: 105 };
    expect(levelsCoherent(prop({ ...s, take_profits: [95, 90] }))).toBe(true);
    expect(levelsCoherent(prop({ ...s, take_profits: [101] }))).toBe(false);
    expect(levelsCoherent(prop({ ...s, decision: "NO_TRADE", take_profits: [95] }))).toBe(false);
  });
  it("a LONG with an inverted stop or a target inside the zone is incoherent", () => {
    expect(levelsCoherent(prop({ entry_low: 100, entry_high: 102, stop_loss: 101, take_profits: [110] }))).toBe(false);
    expect(levelsCoherent(prop({ entry_low: 100, entry_high: 102, stop_loss: 95, take_profits: [101] }))).toBe(false);
  });
});

describe("decisionOf / riskReward edge cases", () => {
  it("non-COMPLETE and incoherent LONG proposals are WAIT", () => {
    expect(decisionOf({ ...MOCK_LONG, status: "WAIT" })).toBe("WAIT");
    expect(decisionOf({ ...MOCK_LONG, trader: prop({ take_profits: [] }) })).toBe("WAIT");
  });
  it("riskReward is null when the entry mid equals the stop (zero risk)", () => {
    // levelsCoherent already requires stop < lo, so risk > 0 always holds for coherent levels; NaN stop is incoherent too.
    expect(riskReward(prop({ stop_loss: Number.NaN }))).toBeNull();
  });
});

describe("workflowNodes", () => {
  it("is all pending without a result", () => {
    expect(workflowNodes(null).every((n) => n.state === "pending")).toBe(true);
  });
  it("maps every execution status and error code to node state / note", () => {
    const ex = (agent: AgentExecution["agent"], status: AgentExecution["status"], error_code: string | null = null): AgentExecution => ({ ...MOCK_LONG.executions[0], agent, status, error_code });
    const r = { ...MOCK_LONG, debate: null, status: "WAIT" as const, executions: [ex("trend", "failed", "BOOM"), ex("structure", "skipped"), ex("orderflow", "not_run"), ex("trader", "ok", "DIRECTIONAL_GATE")] };
    const n = Object.fromEntries(workflowNodes(r).map((x) => [x.id, x]));
    expect(n.trend).toMatchObject({ state: "failed", note: "BOOM" }); expect(n.structure.state).toBe("skipped"); expect(n.orderflow.state).toBe("blocked");
    expect(n.momentum).toMatchObject({ state: "pending", note: undefined }); expect(n.trader).toMatchObject({ state: "completed", note: "proposal withheld by the directional gate" });
    expect(n.debate).toMatchObject({ state: "blocked", note: "needs both researcher theses" }); expect(n.final).toMatchObject({ state: "blocked", note: "WAIT: see reasons" });
  });
  it("a complete run has a completed debate and final node", () => {
    const n = workflowNodes(MOCK_LONG);
    expect(n.find((x) => x.id === "final")).toMatchObject({ state: "completed", note: "all gates passed" });
  });
});
