// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetStore } from "../../test/fixtures";
import "../../test/dom";
import { MOCK_LONG } from "../lib/ai/fixtures";
import { useAi } from "../lib/ai/store";
import type { AiHealth } from "../lib/ai/types";
import { useUi } from "../lib/ui";
import { useStore } from "../store";
import SettingsPage from "./SettingsPage";

const INITIAL_AI = useAi.getState();
const health = (over: Partial<AiHealth["provider"]> = {}): AiHealth => ({ status: "ok", service: "orderflow-ai", execution_mode: "PAPER", symbol: "BTCUSDT", server_ms: 1_700_000_000_000, provider: { provider: "bedrock", state: "disabled", detail: "off by default", ...over } });
const backend = { status: "ok", feed_ok: true, last_event_age_s: 1.23, active_symbols: ["BTCUSDT"], market_data: { status: "HEALTHY", reasons: ["a", "b"] } };
const reply = (body: unknown, ok = true, status = 200) => ({ ok, status, json: async () => body }) as Response;
const stat = (label: string) => screen.getByText(label).parentElement!.textContent!.slice(label.length);
const mount = async () => { const v = render(<SettingsPage />); await act(async () => {}); return v; };
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  resetStore(); useAi.setState(INITIAL_AI, true); useAi.setState({ runs: [], health: null, healthChecked: true, refreshHealth: vi.fn(async () => {}) });
  useUi.setState({ settings: false });
  fetchMock = vi.fn(async () => reply(backend)); vi.stubGlobal("fetch", fetchMock);
});

describe("SettingsPage: terminal backend", () => {
  it("shows the backend health once /api/health answers", async () => {
    useStore.setState({ ws: "open" }); await mount();
    expect(fetchMock).toHaveBeenCalledWith("/api/health", expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(stat("Status")).toBe("ok"); expect(stat("Feed OK")).toContain("true"); expect(stat("Market data")).toBe("HEALTHYa; b"); expect(stat("Last event age")).toBe("1.2s");
    expect(screen.getByText("WebSocket open").className).toContain("bg-up");
  });

  it("says it is checking until the answer arrives", () => {
    fetchMock.mockReturnValue(new Promise(() => {})); render(<SettingsPage />);
    expect(screen.getByText("Checking GET /api/health…")).toBeTruthy();
  });

  it("tolerates a backend that reports no market data and no event yet, and flags a closed socket", async () => {
    fetchMock.mockResolvedValue(reply({ ...backend, market_data: undefined, last_event_age_s: null })); useStore.setState({ ws: "closed" }); await mount();
    expect(stat("Market data")).toBe("—"); expect(stat("Last event age")).toBe("—"); expect(screen.getByText("WebSocket closed").className).toContain("bg-down");
  });

  it("reports a failing endpoint, whether by status or by network error (even one with no reason)", async () => {
    fetchMock.mockResolvedValue(reply({}, false, 503)); const a = await mount();
    expect(screen.getByText("GET /api/health failed.")).toBeTruthy(); a.unmount();
    fetchMock.mockRejectedValue(new TypeError("network")); const b = await mount(); expect(screen.getByText("GET /api/health failed.")).toBeTruthy(); b.unmount();
    fetchMock.mockRejectedValue(undefined); await mount(); expect(screen.getByText("GET /api/health failed.")).toBeTruthy();
  });

  it("aborts the request on unmount and does not report the abort as a failure", async () => {
    let signal!: AbortSignal; let rejectFetch!: (e: Error) => void;
    fetchMock.mockImplementation((_: string, init: RequestInit) => { signal = init.signal as AbortSignal; return new Promise((_, rej) => { rejectFetch = rej; }); });
    const view = render(<SettingsPage />); view.unmount(); expect(signal.aborted).toBe(true);
    await act(async () => { rejectFetch(Object.assign(new Error("aborted"), { name: "AbortError" })); });
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("SettingsPage: AI service", () => {
  it("waits for the first health check", async () => {
    useAi.setState({ healthChecked: false }); await mount(); expect(screen.getByText("Checking…")).toBeTruthy();
  });

  it("flags an unreachable AI service and is read-only about execution", async () => {
    await mount();
    expect(screen.getByText("Unreachable at /ai-api/health.")).toBeTruthy(); expect(stat("Execution mode")).toContain("—"); expect(stat("Symbol (AI service)")).toContain("—");
  });

  it("shows the provider state reported by /health without verifying anything", async () => {
    useAi.setState({ health: health({ state: "configured", detail: "region eu-west-1" }) }); await mount();
    expect(stat("Service")).toBe("orderflow-ai2023-11-14 22:13:20Z"); expect(stat("Provider")).toBe("bedrock · configured"); expect(stat("Bedrock")).toContain("enabled");
    expect(stat("Detail")).toBe("region eu-west-1"); expect(stat("Execution mode")).toContain("PAPER"); expect(stat("Symbol (AI service)")).toContain("BTCUSDT");
  });

  it("re-checks on demand", async () => {
    await mount(); fireEvent.click(screen.getByText("Re-check")); expect(useAi.getState().refreshHealth).toHaveBeenCalledTimes(1);
  });
});

describe("SettingsPage: frontend and local data", () => {
  it("shows the selected symbol and timeframe", async () => {
    useStore.setState({ symbol: "ETHUSDT", interval: "5m" }); await mount();
    expect(stat("Selected symbol")).toBe("ETHUSDTtimeframe 5m"); expect(stat("AI proxy base")).toContain("/ai-api"); expect(stat("Credentials in browser")).toContain("none");
  });

  it("opens the display-settings modal", async () => {
    await mount(); fireEvent.click(screen.getByText("Open chart / indicator / alert settings")); expect(useUi.getState().settings).toBe(true);
  });

  it("disables clearing when nothing is cached", async () => {
    await mount(); expect((screen.getByText("Clear cached AI runs (0)") as HTMLButtonElement).disabled).toBe(true);
  });

  it("clears cached runs only after confirmation", async () => {
    useAi.setState({ runs: [MOCK_LONG] }); const ask = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true); await mount();
    fireEvent.click(screen.getByText("Clear cached AI runs (1)")); expect(ask).toHaveBeenCalledWith("Remove locally cached AI runs from this browser?"); expect(useAi.getState().runs).toHaveLength(1);
    fireEvent.click(screen.getByText("Clear cached AI runs (1)")); expect(useAi.getState().runs).toHaveLength(0);
  });
});
