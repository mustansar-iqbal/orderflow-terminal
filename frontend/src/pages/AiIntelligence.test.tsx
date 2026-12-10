// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../../test/dom";
import { MOCK_LONG, MOCK_WAIT_GATED } from "../lib/ai/fixtures";
import { useAi } from "../lib/ai/store";
import type { AiHealth } from "../lib/ai/types";
import AiIntelligence from "./AiIntelligence";

vi.mock("../components/ai/RunPanel", () => ({ default: () => <div>run-panel</div> }));
vi.mock("../components/ai/AnalysisView", () => ({ default: ({ r, mode }: { r: { analysis_run_id: string }; mode?: string }) => <div>{`analysis:${r.analysis_run_id}:${mode ?? "no-mode"}`}</div> }));

const INITIAL_AI = useAi.getState();
const health = (over: Partial<AiHealth["provider"]> = {}): AiHealth => ({ status: "ok", service: "orderflow-ai", execution_mode: "PAPER", symbol: "BTCUSDT", server_ms: 1, provider: { provider: "bedrock", state: "disabled", detail: "off by default", ...over } });
const stat = (label: string) => screen.getByText(label).parentElement!.textContent!.slice(label.length);
const show = (state: Partial<ReturnType<typeof useAi.getState>>) => { useAi.setState({ ...INITIAL_AI, refreshHealth: vi.fn(async () => {}), healthChecked: true, runs: [], ...state }); return render(<AiIntelligence />); };

beforeEach(() => useAi.setState(INITIAL_AI, true));

describe("AiIntelligence service status", () => {
  it("shows that the first health check is still running", () => {
    show({ healthChecked: false }); expect(screen.getByText("Checking…")).toBeTruthy();
  });

  it("says the service is unreachable, with the reason and the time of the last check", () => {
    show({ health: null, healthError: "connection refused", healthAt: Date.UTC(2024, 0, 2, 3, 4, 5) });
    expect(screen.getByRole("alert").textContent).toBe("AI service unreachable: connection refused. Start it on port 8100 (the dev server proxies it at /ai-api). Last check 2024-01-02 03:04:05Z.");
  });

  it("omits the reason when there is none", () => {
    show({ health: null, healthError: null }); expect(screen.getByRole("alert").textContent).toContain("AI service unreachable. Start it");
  });

  it("reports provider and Bedrock state exactly as /health gives them, and that nothing can be changed here", () => {
    show({ health: health({ state: "configured", detail: "region x" }) });
    expect(stat("Service")).toBe("reachableorderflow-ai · symbol BTCUSDT"); expect(stat("Execution mode")).toBe("PAPERlive trading does not exist");
    expect(stat("Provider")).toBe("bedrock · configuredregion x"); expect(stat("Bedrock")).toContain("enabled"); expect(screen.getByText("enabled").className).toContain("bg-up");
    expect(stat("Retry configuration")).toContain("not exposed");
  });

  it.each([["disabled", "bg-amber-500"], ["not_configured", "bg-down"]] as const)("tones the Bedrock badge for %s", (state, cls) => {
    show({ health: health({ state }) }); expect(screen.getByText(state === "disabled" ? "disabled" : "not_configured", { selector: "span.inline-block" }).className).toContain(cls);
  });

  it("re-checks the service on request without a model call", () => {
    const refreshHealth = vi.fn(async () => {}); show({ refreshHealth }); fireEvent.click(screen.getByText("Re-check (GET /health, no model call)")); expect(refreshHealth).toHaveBeenCalledTimes(1);
  });
});

describe("AiIntelligence runs", () => {
  it("links to the workflow and hosts the run panel", () => {
    show({}); expect(screen.getByText("Open Agent Workflow →").getAttribute("href")).toBe("/workflow"); expect(screen.getByText("run-panel")).toBeTruthy();
  });

  it("invites a first run, pointing at the history, while nothing is cached", () => {
    show({ health: health() }); expect(screen.getByText(/No analysis result yet/)).toBeTruthy(); expect(screen.getByText("Analysis History").getAttribute("href")).toBe("/history");
    expect(stat("Last analysis (this browser)")).toBe("none yetthe service keeps results in memory only");
  });

  it("shows the current result with the mode from /health and the last run's status", () => {
    show({ runs: [MOCK_WAIT_GATED, MOCK_LONG], health: health() });
    expect(screen.getByText(`analysis:${MOCK_WAIT_GATED.analysis_run_id}:PAPER`)).toBeTruthy(); expect(screen.queryByText(/No analysis result yet/)).toBeNull();
    expect(stat("Last analysis (this browser)")).toBe("WAIT2026-11-25 19:44:04Z");
  });

  it("passes no mode when the service is unreachable", () => {
    show({ runs: [MOCK_LONG], health: null }); expect(screen.getByText(`analysis:${MOCK_LONG.analysis_run_id}:no-mode`)).toBeTruthy();
  });
});
