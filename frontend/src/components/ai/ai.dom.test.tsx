// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../../test/dom";
import { AiError } from "../../lib/ai/client";
import { MOCK_LONG, MOCK_WAIT_GATED } from "../../lib/ai/fixtures";
import { useAi } from "../../lib/ai/store";
import type { AiHealth, AnalysisResult } from "../../lib/ai/types";
import AgentReport, { reportOf } from "./AgentReport";
import AnalysisView from "./AnalysisView";
import ConfirmRun from "./ConfirmRun";
import RunPanel from "./RunPanel";

const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
const H = (state: AiHealth["provider"]["state"]): AiHealth => ({ status: "ok", service: "s", execution_mode: "PAPER", symbol: "BTCUSDT", server_ms: 1, provider: { provider: "bedrock", state, detail: "" } });

describe("AgentReport", () => {
  it("reportOf picks an agent's report and maps absence to null", () => {
    expect(reportOf(MOCK_LONG, "trend")).toBe(MOCK_LONG.trend);
    expect(reportOf({ ...clone(MOCK_LONG), trend: null }, "trend")).toBeNull();
  });

  it("states that there is no report when the agent produced none", () => {
    render(<AgentReport name="bull" rep={null} />);
    expect(screen.getByText(/No report for bull/)).toBeTruthy();
  });

  it("shows headline, summary, data quality, evidence groups, lists and the raw JSON", () => {
    const rep = reportOf(MOCK_LONG, "orderflow")!;
    const { container } = render(<AgentReport name="orderflow" rep={{ ...rep, data_quality: { level: "good", issues: ["thin book"] }, missing_data: ["cvd"] }} />);
    expect(container.querySelector("b")?.textContent).toBe(String(rep.directional_bias));
    expect(screen.getByText("data quality: good")).toBeTruthy(); expect(screen.getByText("thin book")).toBeTruthy();
    expect(screen.getByText("Missing data")).toBeTruthy(); expect(screen.getByText("cvd")).toBeTruthy();
    expect(screen.getByText(String(rep.reasoning_summary))).toBeTruthy();
    expect(container.querySelector("pre")?.textContent).toContain('"directional_bias"');
  });

  it("derives the headline from side/conviction (+ decision), falling back to the agent name", () => {
    const a = render(<AgentReport name="bull" rep={{ side: "bull", conviction: "high", decision: "LONG", thesis: "because" }} />);
    expect(screen.getByText("bull: high conviction · LONG")).toBeTruthy(); expect(screen.getByText("because")).toBeTruthy(); a.unmount();
    const b = render(<AgentReport name="trader" rep={{ rationale: "why" }} />);
    expect(screen.getByText("trader", { selector: "b" })).toBeTruthy(); expect(screen.getByText("why")).toBeTruthy(); b.unmount();
    render(<AgentReport name="momentum" rep={{ momentum: "bullish" }} />);
    expect(screen.getByText("bullish", { selector: "b" })).toBeTruthy();
  });

  it("maps data-quality levels onto badge tones", () => {
    const tone = (level: string) => { const r = render(<AgentReport name="trend" rep={{ direction: "bullish", data_quality: { level, issues: [] } }} />); const c = screen.getByText(`data quality: ${level}`).className; r.unmount(); return c; };
    const [good, degraded, poor] = [tone("good"), tone("degraded"), tone("poor")];
    expect(new Set([good, degraded, poor]).size).toBe(3);
  });
});

describe("AnalysisView", () => {
  it("renders the real fixture: decision, ids, model, tokens, levels, executions and the mode from /health", () => {
    render(<AnalysisView r={MOCK_LONG} mode="PAPER" />);
    expect(screen.getByTestId("analysis-view")).toBeTruthy();
    expect(screen.getByText("from service /health (not part of the result)")).toBeTruthy();
    expect(screen.getByText(MOCK_LONG.analysis_run_id)).toBeTruthy();
    expect(screen.getByText("Trader proposal (actionable)")).toBeTruthy();
    expect(screen.getByText("Entry zone")).toBeTruthy(); expect(screen.getByText("Risk / reward")).toBeTruthy();
  });

  it("says the service health is unavailable when no mode is given", () => {
    render(<AnalysisView r={MOCK_LONG} />);
    expect(screen.getByText("service health unavailable")).toBeTruthy();
  });

  it("WAIT with a withheld proposal lists the reasons and flags the audit-only copy", () => {
    render(<AnalysisView r={MOCK_WAIT_GATED} />);
    expect(screen.getByText("Why WAIT")).toBeTruthy(); expect(screen.getByText("Withheld proposal (audit only)")).toBeTruthy();
    expect(screen.getByText(/must not be traded/)).toBeTruthy();
  });

  it("marks a non-actionable trader proposal and renders NO_TRADE without levels", () => {
    const r = clone(MOCK_LONG); r.status = "WAIT"; r.trader = { ...r.trader!, decision: "LONG", stop_loss: null };
    const a = render(<AnalysisView r={r} />);
    expect(screen.getByText(/NOT actionable/)).toBeTruthy(); a.unmount();
    const n = clone(MOCK_LONG); n.trader = { ...n.trader!, decision: "NO_TRADE", no_trade_reason: "choppy" };
    render(<AnalysisView r={n} />);
    expect(screen.getByText("NO_TRADE: choppy")).toBeTruthy(); expect(screen.queryByText("Entry zone")).toBeNull();
  });

  it("falls back to dashes for missing optional numbers, a singular model call and no take-profits", () => {
    const r: AnalysisResult = clone(MOCK_LONG);
    r.model_id = null; r.model_calls = 1; r.total_input_tokens = null; r.total_output_tokens = null;
    r.trader = { ...r.trader!, decision: "LONG", take_profits: [], setup_expiry_minutes: null, missing_data_and_limitations: ["no cvd"] };
    r.debate = { ...r.debate!, shared_limitations: ["shared"] };
    r.executions = [
      { ...r.executions[0], status: "ok", input_tokens: null, output_tokens: null, latency_ms: null, error_code: null, error_detail: null },
      { ...r.executions[0], agent: "bull", status: "failed", latency_ms: 1500, error_code: "E1", error_detail: null },
      { ...r.executions[0], agent: "bear", status: "not_run", error_code: "E2", error_detail: "why" },
    ];
    r.bull = null;
    render(<AnalysisView r={r} />);
    expect(screen.getByText("1 model call")).toBeTruthy(); expect(screen.getByText("— / —")).toBeTruthy();
    expect(screen.getByText("— min")).toBeTruthy(); expect(screen.getByText("no cvd")).toBeTruthy(); expect(screen.getByText("shared")).toBeTruthy();
    expect(screen.getByText("E1")).toBeTruthy(); expect(screen.getByText("E2: why")).toBeTruthy(); expect(screen.getByText("1.5s")).toBeTruthy();
    expect(screen.getByText("no report")).toBeTruthy();
  });

  it("renders every data-quality flag in both states", () => {
    const bad = clone(MOCK_LONG);
    bad.data_quality = { ...bad.data_quality, last_price_available: false, order_book_available: false, liquidations_available: false, feed_ok: false, snapshot_errors: ["snap err"], notes: ["a note"],
      timeframes: [{ ...bad.data_quality.timeframes[0], candles_complete: false, candles_stale: true, footprint_incomplete: 2, footprint_unverified: 3, footprint_id_gaps: null }] };
    const a = render(<AnalysisView r={bad} />);
    expect(screen.getByText("last price missing")).toBeTruthy(); expect(screen.getByText("order book unavailable")).toBeTruthy();
    expect(screen.getByText("liquidations unavailable")).toBeTruthy(); expect(screen.getByText("feed not ok")).toBeTruthy();
    expect(screen.getByText("snap err")).toBeTruthy(); expect(screen.getByText("a note")).toBeTruthy(); a.unmount();

    const unk = clone(MOCK_LONG);
    unk.data_quality = { ...unk.data_quality, last_price_available: true, order_book_available: true, liquidations_available: true, feed_ok: null,
      timeframes: [{ ...unk.data_quality.timeframes[0], candles_complete: true, candles_stale: false, footprint_incomplete: 0, footprint_unverified: 0, footprint_id_gaps: 4 }] };
    const b = render(<AnalysisView r={unk} />);
    expect(screen.getByText("feed unknown")).toBeTruthy(); expect(screen.getByText("last price ok")).toBeTruthy(); b.unmount();

    const ok = clone(MOCK_LONG); ok.data_quality = { ...ok.data_quality, feed_ok: true };
    render(<AnalysisView r={ok} />);
    expect(screen.getByText("feed ok")).toBeTruthy();
  });

  it("badges a COMPLETE result and a WAIT result differently", () => {
    const a = render(<AnalysisView r={MOCK_LONG} />); const complete = screen.getByText("COMPLETE").className; a.unmount();
    render(<AnalysisView r={{ ...clone(MOCK_LONG), status: "WAIT", wait_reasons: ["x"], trader: null }} />);
    expect(screen.getByText("WAIT", { selector: "span" }).className).not.toBe(complete);
  });
});

describe("ConfirmRun", () => {
  it("focuses Cancel, confirms through the explicit button and warns when Bedrock is not enabled", () => {
    const onConfirm = vi.fn(), onCancel = vi.fn();
    render(<ConfirmRun health={H("disabled")} onConfirm={onConfirm} onCancel={onCancel} />);
    expect(document.activeElement).toBe(screen.getByText("Cancel"));
    expect(screen.getByText(/separately authorised/)).toBeTruthy();
    fireEvent.click(screen.getByText(/Confirm and run/)); expect(onConfirm).toHaveBeenCalledTimes(1); expect(onCancel).not.toHaveBeenCalled();
  });

  it("shows unknown values when the service is unreachable and no Bedrock warning when enabled", () => {
    const a = render(<ConfirmRun health={null} onConfirm={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByText("service unreachable")).toBeTruthy(); expect(screen.getAllByText("unknown", { selector: "b" })).toHaveLength(2); a.unmount();
    render(<ConfirmRun health={H("configured")} onConfirm={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.queryByText(/separately authorised/)).toBeNull(); expect(screen.getByText("PAPER")).toBeTruthy();
  });

  it("cancels on Escape and on a backdrop press, but not on a press inside the dialog", () => {
    const onCancel = vi.fn();
    render(<ConfirmRun health={H("configured")} onConfirm={vi.fn()} onCancel={onCancel} />);
    fireEvent.keyDown(window, { key: "a" }); expect(onCancel).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "Escape" }); expect(onCancel).toHaveBeenCalledTimes(1);
    fireEvent.mouseDown(screen.getByRole("alertdialog")); expect(onCancel).toHaveBeenCalledTimes(1);
    fireEvent.mouseDown(screen.getByRole("alertdialog").parentElement!); expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it("keeps Tab focus inside the dialog in both directions and restores focus on close", () => {
    const opener = document.createElement("button"); document.body.append(opener); opener.focus();
    const { unmount } = render(<ConfirmRun health={H("configured")} onConfirm={vi.fn()} onCancel={vi.fn()} />);
    const cancel = screen.getByText("Cancel"), confirm = screen.getByText(/Confirm and run/);
    fireEvent.keyDown(window, { key: "Tab", shiftKey: true }); expect(document.activeElement).toBe(confirm);
    fireEvent.keyDown(window, { key: "Tab" }); expect(document.activeElement).toBe(cancel);
    fireEvent.keyDown(window, { key: "Tab" }); expect(document.activeElement).toBe(cancel); // mid-dialog Tab is left to the browser
    confirm.focus(); const prevent = fireEvent.keyDown(window, { key: "Tab", shiftKey: true }); expect(prevent).toBe(true); // not on the first element: untouched
    unmount(); expect(document.activeElement).toBe(opener); opener.remove();
  });

  it("ignores Tab when the dialog has no enabled buttons", () => {
    render(<ConfirmRun health={H("configured")} onConfirm={vi.fn()} onCancel={vi.fn()} />);
    screen.getByText("Cancel").setAttribute("disabled", ""); screen.getByText(/Confirm and run/).setAttribute("disabled", "");
    expect(fireEvent.keyDown(window, { key: "Tab" })).toBe(true);
  });
});

describe("RunPanel", () => {
  const initial = useAi.getState();
  const run = vi.fn(async () => {}), releasePending = vi.fn();
  const set = (p: Partial<ReturnType<typeof useAi.getState>>) => act(() => { useAi.setState(p); });
  beforeEach(() => {
    run.mockClear(); releasePending.mockClear();
    useAi.setState({ ...initial, health: H("configured"), healthChecked: true, running: false, runStartedAt: 0, runError: null, pending: null, run, releasePending });
  });
  afterEach(() => { vi.useRealTimers(); useAi.setState(initial); });
  const runBtn = () => screen.getByRole("button", { name: /Run Analysis|Analysis in progress/ });

  it("asks for confirmation before running, and Cancel sends nothing", () => {
    render(<RunPanel />);
    expect((runBtn() as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(runBtn()); expect(screen.getByRole("alertdialog")).toBeTruthy();
    fireEvent.click(screen.getByText("Cancel")); expect(screen.queryByRole("alertdialog")).toBeNull(); expect(run).not.toHaveBeenCalled();
    fireEvent.click(runBtn()); fireEvent.click(screen.getByText(/Confirm and run/));
    expect(run).toHaveBeenCalledTimes(1); expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it.each([
    ["checking", { healthChecked: false, health: null }, "Checking the AI service…"],
    ["unreachable", { health: null }, "AI service unreachable: cannot run."],
    ["disabled", { health: H("disabled") }, /Bedrock is disabled/],
    ["not configured", { health: H("not_configured") }, "Bedrock settings are incomplete on the service."],
    ["open in another tab", { pending: { startedAt: 1, state: "in_flight" as const, reason: "" } }, /open in another browser tab/],
  ])("blocks the run while %s", (_n, patch, hint) => {
    set(patch); render(<RunPanel />);
    expect((runBtn() as HTMLButtonElement).disabled).toBe(true); expect(screen.getByText(hint)).toBeTruthy();
  });

  it("shows the running state with elapsed seconds and closes an open dialog when a run starts", () => {
    vi.useFakeTimers(); vi.setSystemTime(100_000);
    render(<RunPanel />);
    fireEvent.click(runBtn()); expect(screen.getByRole("alertdialog")).toBeTruthy();
    set({ running: true, runStartedAt: 100_000 });
    expect(screen.queryByRole("alertdialog")).toBeNull(); expect((runBtn() as HTMLButtonElement).disabled).toBe(true);
    act(() => { vi.advanceTimersByTime(5000); });
    expect(screen.getByText(/POST \/analysis sent 5s ago/)).toBeTruthy(); expect(screen.getByText("Analysis in progress…")).toBeTruthy();
  });

  it("explains an unknown outcome and only releases the block after the acknowledgement", () => {
    set({ pending: { startedAt: 0, state: "unknown", reason: "" }, runError: new AiError("timeout", "slow") });
    render(<RunPanel />);
    expect(screen.getByText(/UNKNOWN \/ POSSIBLY STILL RUNNING/)).toBeTruthy(); expect(screen.getByText(/connection lost/)).toBeTruthy();
    expect(screen.getByText(/Blocked: the outcome of the previous analysis request is UNKNOWN/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Analysis History" }).getAttribute("href")).toBe("/history");
    expect(screen.getAllByRole("alert")).toHaveLength(1); // the run error is not repeated while unknown
    const release = screen.getByText(/Release block/) as HTMLButtonElement, ack = screen.getByRole("checkbox") as HTMLInputElement;
    expect(release.disabled).toBe(true);
    fireEvent.click(ack); expect(release.disabled).toBe(false);
    fireEvent.click(release); expect(releasePending).toHaveBeenCalledTimes(1); expect(ack.checked).toBe(false);
  });

  it("includes the stored reason of an unknown outcome", () => {
    set({ pending: { startedAt: 0, state: "unknown", reason: "tab closed" } }); render(<RunPanel />);
    expect(screen.getByText(/tab closed/)).toBeTruthy();
  });

  it("explains a definitive run error", () => {
    set({ runError: new AiError("busy", "x", 409) }); render(<RunPanel />);
    expect(screen.getByRole("alert").textContent).toContain("Another analysis is already running");
  });
});
