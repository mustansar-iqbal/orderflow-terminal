// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../../test/dom";
import { MOCK_LONG, MOCK_WAIT_GATED } from "../lib/ai/fixtures";
import { useAi } from "../lib/ai/store";
import type { AnalysisResult } from "../lib/ai/types";
import AgentWorkflow from "./AgentWorkflow";

vi.mock("../components/ai/AgentReport", async (orig) => ({ ...(await orig<typeof import("../components/ai/AgentReport")>()), default: ({ name, rep }: { name: string; rep: unknown }) => <div>{`report:${name}:${rep === null ? "none" : "present"}`}</div> }));

const INITIAL_AI = useAi.getState();
const clone = (r: AnalysisResult): AnalysisResult => JSON.parse(JSON.stringify(r));
const node = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}:`) });
const show = (r: AnalysisResult | null, extra: Partial<ReturnType<typeof useAi.getState>> = {}) => { useAi.setState({ ...INITIAL_AI, runs: r ? [r] : [], selectedId: null, ...extra }); return render(<AgentWorkflow />); };
const card = () => screen.getByText(/Starts after/).closest("section")!;

beforeEach(() => { useAi.setState(INITIAL_AI, true); });

describe("AgentWorkflow without a result", () => {
  it("shows every stage as awaiting a result and points to where a run can be started", () => {
    show(null);
    expect(screen.getAllByText("awaiting result").length).toBe(11); // 10 nodes + the detail card badge
    expect(screen.getByText(/No analysis loaded: every stage is pending/)).toBeTruthy();
    expect(screen.getByText("AI Intelligence", { selector: "a" }).getAttribute("href")).toBe("/ai-intelligence"); expect(screen.getByText("Analysis History").getAttribute("href")).toBe("/history");
    expect(screen.getByText("Nothing to show until a result exists.")).toBeTruthy(); expect(screen.queryByText(/^run /)).toBeNull();
    expect(node("Trader").getAttribute("aria-pressed")).toBe("true"); expect(node("Trader").textContent).not.toContain("tok");
  });

  it("warns about an unknown outcome and about a request in flight", () => {
    show(null, { pending: { startedAt: 1, state: "unknown", reason: "x" }, running: true });
    expect(screen.getByText(/UNKNOWN outcome/).getAttribute("role")).toBe("alert"); expect(screen.getByText(/A real analysis request is in flight/)).toBeTruthy();
  });

  it("does not warn when a pending marker is merely in flight", () => {
    show(null, { pending: { startedAt: 1, state: "in_flight", reason: "" } }); expect(screen.queryByText(/UNKNOWN outcome/)).toBeNull();
  });

  it("describes the entry node and the dependencies of the others when selected", () => {
    show(null);
    fireEvent.click(node("Market Snapshot")); expect(screen.getByText(/Starts after: nothing \(entry point\)\./)).toBeTruthy();
    fireEvent.click(node("Debate")); expect(screen.getByText(/Starts after: bull, bear\./)).toBeTruthy();
    expect(node("Debate").getAttribute("aria-pressed")).toBe("true"); expect(node("Trader").getAttribute("aria-pressed")).toBe("false");
  });
});

describe("AgentWorkflow with a run", () => {
  it("identifies the run and renders per-node state and cost from the persisted executions", () => {
    show(MOCK_LONG);
    expect(screen.getByText(MOCK_LONG.analysis_run_id)).toBeTruthy(); expect(node("Trend Analyst").textContent).toContain("1.4s · 1532/");
    expect(node("Trend Analyst").getAttribute("aria-label")).toBe("Trend Analyst: completed"); expect(node("Final Decision").getAttribute("aria-label")).toBe("Final Decision: completed");
    expect(node("Market Snapshot").textContent).not.toContain("tok");
  });

  it("selecting an agent shows its execution facts and its report, with a note on the missing prompt", () => {
    show(MOCK_LONG); fireEvent.click(node("Orderflow Analyst"));
    const c = card(); expect(c.textContent).toContain("status: ok"); expect(c.textContent).toContain("duration: 1.33s"); expect(c.textContent).toContain("model: mock-deterministic-v1");
    expect(within(c).getByText("report:orderflow:present")).toBeTruthy(); expect(within(c).getByText(/Input summary: not recorded/)).toBeTruthy(); expect(c.textContent).toContain("Starts after: snapshot.");
  });

  it("falls back to dashes for unrecorded latency, tokens and model", () => {
    const r = clone(MOCK_LONG); Object.assign(r.executions[0], { latency_ms: null, input_tokens: null, output_tokens: null, model_id: null }); show(r);
    expect(node("Trend Analyst").textContent).toContain("— · —/— tok");
    fireEvent.click(node("Trend Analyst")); const c = card(); expect(c.textContent).toContain("duration: not recorded"); expect(c.textContent).toContain("tokens in/out: — / —"); expect(c.textContent).toContain("model: —");
  });

  it("surfaces an execution error code with and without detail", () => {
    const bare = clone(MOCK_WAIT_GATED); bare.executions.find((e) => e.agent === "trader")!.error_detail = null; const a = show(bare); fireEvent.click(node("Trader"));
    expect(within(card()).getByText("DIRECTIONAL_GATE").getAttribute("role")).toBe("alert"); expect(card().textContent).toContain("proposal withheld by the directional gate.");
    expect(node("Trader").getAttribute("aria-label")).toBe("Trader: failed"); a.unmount();
    const d = clone(MOCK_WAIT_GATED); d.executions.find((e) => e.agent === "trader")!.error_detail = "orderflow is insufficient"; show(d); fireEvent.click(node("Trader"));
    expect(within(card()).getByText("DIRECTIONAL_GATE: orderflow is insufficient")).toBeTruthy();
  });

  it("shows the debate JSON when computed, or says why there is none", () => {
    const { unmount } = show(MOCK_LONG); fireEvent.click(node("Debate")); expect(card().querySelector("pre")!.textContent).toBe(JSON.stringify(MOCK_LONG.debate, null, 2)); unmount();
    const r = clone(MOCK_LONG); r.debate = null; show(r); fireEvent.click(node("Debate")); expect(screen.getByText("No debate: it needs both validated researcher theses.")).toBeTruthy();
    expect(node("Debate").getAttribute("aria-label")).toBe("Debate: blocked");
  });

  it("states the final status, with the wait reasons when the run was gated", () => {
    const a = show(MOCK_LONG); fireEvent.click(node("Final Decision")); expect(card().querySelector("p.text-slate-200")!.textContent).toBe("Status COMPLETE"); a.unmount();
    show(MOCK_WAIT_GATED); fireEvent.click(node("Final Decision")); expect(card().querySelector("p.text-slate-200")!.textContent).toBe(`Status WAIT: ${MOCK_WAIT_GATED.wait_reasons.join("; ")}`);
    expect(node("Final Decision").getAttribute("aria-label")).toBe("Final Decision: blocked");
  });

  it("passes no report for an agent the run did not produce", () => {
    const r = clone(MOCK_LONG); r.bull = null; show(r); fireEvent.click(node("Bull Researcher")); expect(screen.getByText("report:bull:none")).toBeTruthy();
  });

  it("marks agents without an execution as pending, skipped and blocked states by their execution status", () => {
    const r = clone(MOCK_LONG); r.executions = r.executions.filter((e) => e.agent !== "trend"); r.executions.find((e) => e.agent === "structure")!.status = "skipped"; r.executions.find((e) => e.agent === "momentum")!.status = "not_run"; show(r);
    expect(node("Trend Analyst").getAttribute("aria-label")).toBe("Trend Analyst: pending"); expect(node("Structure Analyst").getAttribute("aria-label")).toBe("Structure Analyst: skipped"); expect(node("Momentum Analyst").getAttribute("aria-label")).toBe("Momentum Analyst: blocked");
  });
});

describe("AgentWorkflow selection of the run", () => {
  it("follows the run selected elsewhere", () => {
    const other = clone(MOCK_LONG); other.analysis_run_id = "other-run"; useAi.setState({ ...INITIAL_AI, runs: [MOCK_LONG, other], selectedId: "other-run" }); render(<AgentWorkflow />);
    expect(screen.getByText("other-run")).toBeTruthy(); act(() => useAi.getState().select(MOCK_LONG.analysis_run_id)); expect(screen.getByText(MOCK_LONG.analysis_run_id)).toBeTruthy();
  });
});
