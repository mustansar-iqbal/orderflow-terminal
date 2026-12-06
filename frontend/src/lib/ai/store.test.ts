import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MOCK_LONG, MOCK_SHORT } from "./fixtures";
import { addRun, useAi } from "./store";

const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s });
const HEALTH = { status: "ok", service: "orderflow-ai", execution_mode: "PAPER", symbol: "BTCUSDT", server_ms: 1, provider: { provider: "bedrock", state: "configured", detail: "" } };
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  const mem = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) });
  fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
  useAi.setState({ runs: [], selectedId: null, running: false, runError: null });
});
afterEach(() => vi.unstubAllGlobals());

describe("useAi.run", () => {
  it("double click while pending -> still exactly one POST /analysis", async () => {
    let done!: (r: Response) => void;
    fetchMock.mockImplementation((u: string) => (u.endsWith("/analysis") ? new Promise<Response>((r) => { done = r; }) : Promise.resolve(json(HEALTH))));
    const a = useAi.getState().run(); const b = useAi.getState().run();
    expect(useAi.getState().running).toBe(true);
    done(json(MOCK_LONG)); await Promise.all([a, b]);
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).endsWith("/analysis") && c[1]?.method === "POST")).toHaveLength(1);
    expect(useAi.getState().running).toBe(false);
    expect(useAi.getState().selectedId).toBe(MOCK_LONG.analysis_run_id);
  });

  it("failure stores the error, does not retry, only refreshes GET /health", async () => {
    fetchMock.mockImplementation((u: string) => Promise.resolve(String(u).endsWith("/analysis") ? json({ detail: "Bedrock is disabled" }, 503) : json(HEALTH)));
    await useAi.getState().run();
    expect(useAi.getState().runError?.kind).toBe("disabled");
    expect(fetchMock.mock.calls.filter((c) => c[1]?.method === "POST")).toHaveLength(1);
  });

  it("history browsing never POSTs: fetchById is a GET; 404 gives the in-memory explanation", async () => {
    fetchMock.mockResolvedValue(json({ detail: "nf" }, 404));
    await useAi.getState().fetchById("x");
    expect(fetchMock.mock.calls.every((c) => c[1]?.method !== "POST")).toBe(true);
    expect(useAi.getState().fetchError).toContain("in-memory");
  });
});

describe("addRun cache", () => {
  it("newest first, de-duplicated by id, capped at 10", () => {
    const mk = (i: number) => ({ ...MOCK_LONG, analysis_run_id: `r${i}` });
    let runs = [MOCK_SHORT]; for (let i = 0; i < 12; i++) runs = addRun(runs, mk(i));
    expect(runs).toHaveLength(10); expect(runs[0].analysis_run_id).toBe("r11");
    expect(addRun(runs, mk(5)).filter((r) => r.analysis_run_id === "r5")).toHaveLength(1); expect(addRun(runs, mk(5))[0].analysis_run_id).toBe("r5");
  });
});
