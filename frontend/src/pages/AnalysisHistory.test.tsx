// @vitest-environment jsdom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../../test/dom";
import { MOCK_LONG, MOCK_SHORT, MOCK_WAIT_GATED } from "../lib/ai/fixtures";
import { useAi } from "../lib/ai/store";
import type { AiHealth, AnalysisResult } from "../lib/ai/types";
import AnalysisHistory from "./AnalysisHistory";

vi.mock("../components/ai/AnalysisView", () => ({ default: ({ r, mode }: { r: { analysis_run_id: string }; mode?: string }) => <div>{`analysis:${r.analysis_run_id}:${mode ?? "no-mode"}`}</div> }));

const INITIAL_AI = useAi.getState();
const health: AiHealth = { status: "ok", service: "s", execution_mode: "PAPER", symbol: "BTCUSDT", server_ms: 1, provider: { provider: "bedrock", state: "disabled", detail: "" } };
const clone = (r: AnalysisResult): AnalysisResult => JSON.parse(JSON.stringify(r));
const show = (state: Partial<ReturnType<typeof useAi.getState>> = {}) => { useAi.setState({ ...INITIAL_AI, runs: [MOCK_LONG, MOCK_SHORT, MOCK_WAIT_GATED], ...state }); return render(<AnalysisHistory />); };
const rows = () => within(screen.getByText(/^Runs \(/).closest("section")!).getAllByRole("row").slice(1);
const cells = (row: HTMLElement) => within(row).getAllByRole("cell").map((c) => c.textContent);

beforeEach(() => useAi.setState(INITIAL_AI, true));

describe("AnalysisHistory table", () => {
  it("explains that nothing is cached yet and links to where runs come from", () => {
    show({ runs: [] });
    expect(screen.getByText(/No runs cached in this browser yet/)).toBeTruthy(); expect(screen.getByText("AI Intelligence").getAttribute("href")).toBe("/ai-intelligence");
    expect((screen.getByText("Clear local cache") as HTMLButtonElement).disabled).toBe(true); expect(screen.queryByText(/^Runs \(/)).toBeNull();
  });

  it("lists each cached run with its decision, status, model and token usage, taking the symbol and mode from /health", () => {
    show({ health });
    expect(screen.getByText("Runs (3)")).toBeTruthy(); const [long, short, wait] = rows().map(cells);
    expect(long.slice(0, 2)).toEqual([`${MOCK_LONG.analysis_run_id.slice(0, 12)}…`, "2026-11-25 19:44:04Z"]); expect(long.slice(2, 5)).toEqual(["BTCUSDT", "LONG", "COMPLETE"]);
    expect(short[3]).toBe("SHORT"); expect(wait.slice(3, 5)).toEqual(["WAIT", "WAIT"]); expect(long[5]).toBe("mock-deterministic-v1 (NOT a real model)"); expect(long[7]).toBe("PAPER");
    expect(rows()[0].querySelector("td:nth-child(4)")!.className).toContain("text-up"); expect(rows()[1].querySelector("td:nth-child(4)")!.className).toContain("text-down"); expect(rows()[2].querySelector("td:nth-child(4)")!.className).toContain("text-amber-400");
  });

  it("shows dashes where the service gave no health, model or tokens", () => {
    const r = clone(MOCK_LONG); r.model_id = null; r.total_input_tokens = null; r.total_output_tokens = null; show({ runs: [r] });
    const c = cells(rows()[0]); expect([c[2], c[5], c[6], c[7]]).toEqual(["—", "—", "— / —", "—"]);
  });

  it("filters by any text in the row, says when nothing matches and counts the filtered rows", () => {
    show(); const search = screen.getByLabelText("Search runs");
    fireEvent.change(search, { target: { value: "  SHORT " } }); expect(rows()).toHaveLength(1); expect(screen.getByText("Runs (1 of 3)")).toBeTruthy(); expect(cells(rows()[0])[3]).toBe("SHORT");
    fireEvent.change(search, { target: { value: MOCK_WAIT_GATED.snapshot_id.slice(0, 8) } }); expect(rows()).toHaveLength(1);
    fireEvent.change(search, { target: { value: "no-such-run" } }); expect(rows()).toHaveLength(0); expect(screen.getByText("No run matches the search.")).toBeTruthy();
    fireEvent.change(search, { target: { value: "   " } }); expect(rows()).toHaveLength(3);
  });

  it("matches a run whose model is unknown", () => {
    const r = clone(MOCK_LONG); r.model_id = null; show({ runs: [r] }); fireEvent.change(screen.getByLabelText("Search runs"), { target: { value: "complete" } }); expect(rows()).toHaveLength(1);
  });
});

describe("AnalysisHistory selection", () => {
  it("opens the cached copy of a clicked or keyboard-activated row", () => {
    show({ health }); expect(screen.queryByText(/^analysis:/)).toBeNull(); expect(screen.queryByText("showing the cached copy")).toBeNull();
    fireEvent.click(rows()[1]); expect(screen.getByText(`analysis:${MOCK_SHORT.analysis_run_id}:PAPER`)).toBeTruthy(); expect(rows()[1].getAttribute("aria-selected")).toBe("true"); expect(rows()[1].className).toContain("bg-line/40");
    expect(rows()[0].getAttribute("aria-selected")).toBe("false"); expect(screen.getByText("showing the cached copy")).toBeTruthy(); expect(screen.getByText("View in Agent Workflow →").getAttribute("href")).toBe("/workflow");
    fireEvent.keyDown(rows()[2], { key: "Enter" }); expect(screen.getByText(new RegExp(`analysis:${MOCK_WAIT_GATED.analysis_run_id}`))).toBeTruthy();
    fireEvent.keyDown(rows()[0], { key: " " }); expect(screen.getByText(new RegExp(`analysis:${MOCK_LONG.analysis_run_id}`))).toBeTruthy();
    fireEvent.keyDown(rows()[1], { key: "a" }); expect(screen.getByText(new RegExp(`analysis:${MOCK_LONG.analysis_run_id}`))).toBeTruthy(); // other keys do nothing
  });

  it("passes no mode while the service health is unknown", () => {
    show({ selectedId: MOCK_LONG.analysis_run_id }); expect(screen.getByText(`analysis:${MOCK_LONG.analysis_run_id}:no-mode`)).toBeTruthy();
  });

  it("re-fetches the selected run from the service on request", () => {
    const fetchById = vi.fn(async () => {}); show({ selectedId: MOCK_LONG.analysis_run_id, fetchById }); fireEvent.click(screen.getByText("Re-fetch from service")); expect(fetchById).toHaveBeenCalledWith(MOCK_LONG.analysis_run_id);
  });
});

describe("AnalysisHistory fetch by id", () => {
  it("keeps Fetch disabled until an id is typed, then fetches the trimmed id on submit", () => {
    const fetchById = vi.fn(async () => {}); show({ fetchById }); const btn = screen.getByText("Fetch") as HTMLButtonElement, input = screen.getByLabelText("Run id to fetch");
    expect(btn.disabled).toBe(true); fireEvent.change(input, { target: { value: "  abc123 " } }); expect(btn.disabled).toBe(false);
    fireEvent.submit(input.closest("form")!); expect(fetchById).toHaveBeenCalledWith("abc123");
  });

  it("does not fetch a blank id", () => {
    const fetchById = vi.fn(async () => {}); show({ fetchById }); const input = screen.getByLabelText("Run id to fetch"); fireEvent.change(input, { target: { value: "   " } }); fireEvent.submit(input.closest("form")!);
    expect(fetchById).not.toHaveBeenCalled();
  });

  it("shows the service's refusal", () => {
    show({ fetchError: "Not found on the service" }); expect(screen.getByRole("alert").textContent).toBe("Not found on the service");
  });
});

describe("AnalysisHistory clearing", () => {
  it("clears the local cache only after confirmation", () => {
    const clearRuns = vi.fn(), ask = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true); show({ clearRuns });
    fireEvent.click(screen.getByText("Clear local cache")); expect(ask).toHaveBeenCalledWith("Remove the locally cached runs from this browser? The service is not affected."); expect(clearRuns).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Clear local cache")); expect(clearRuns).toHaveBeenCalledTimes(1);
  });
});
