import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AnalysisResult } from "./types";
import { MOCK_LONG, MOCK_SHORT } from "./fixtures";

type Handler = (e: { key: string | null }) => void;
const HEALTH = { status: "ok", service: "orderflow-ai", execution_mode: "PAPER", symbol: "BTCUSDT", server_ms: 1, provider: { provider: "bedrock", state: "configured", detail: "" } };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s });
let mem: Map<string, string>, handlers: Record<string, Handler>, fetchMock: ReturnType<typeof vi.fn>;

const fresh = async () => { vi.resetModules(); return import("./store"); };
beforeEach(() => {
  mem = new Map(); handlers = {};
  vi.stubGlobal("localStorage", { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) });
  vi.stubGlobal("window", { addEventListener: (t: string, f: Handler) => { handlers[t] = f; } });
  fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => { vi.doUnmock("./client"); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("storage loading", () => {
  it("a stored marker without a reason defaults to an empty one", async () => {
    mem.set("ai.pending.v1", JSON.stringify({ startedAt: 5, state: "unknown" }));
    expect((await fresh()).useAi.getState().pending).toEqual({ startedAt: 5, state: "unknown", reason: "" });
  });
  it("drops cached runs that fail validation and ignores a non-array / unparsable cache", async () => {
    mem.set("ai.runs.v1", JSON.stringify([MOCK_LONG, { junk: true }]));
    expect((await fresh()).useAi.getState().runs.map((r) => r.analysis_run_id)).toEqual([MOCK_LONG.analysis_run_id]);
    mem.set("ai.runs.v1", "{not json");
    expect((await fresh()).useAi.getState().runs).toEqual([]);
    mem.set("ai.runs.v1", JSON.stringify({ not: "an array" }));
    expect((await fresh()).useAi.getState().runs).toEqual([]);
  });
  it("select / clearRuns / fetchById success update the cache", async () => {
    const { useAi } = await fresh();
    useAi.getState().select("abc"); expect(useAi.getState().selectedId).toBe("abc");
    fetchMock.mockResolvedValue(json(MOCK_SHORT));
    await useAi.getState().fetchById("x");
    expect(useAi.getState().selectedId).toBe(MOCK_SHORT.analysis_run_id); expect(JSON.parse(mem.get("ai.runs.v1")!)).toHaveLength(1);
    useAi.getState().clearRuns();
    expect(useAi.getState().runs).toEqual([]); expect(useAi.getState().selectedId).toBeNull(); expect(mem.get("ai.runs.v1")).toBe("[]");
  });
  it("fetchById reports a plain message for other errors", async () => {
    const { useAi } = await fresh();
    fetchMock.mockResolvedValue(json({ detail: "boom" }, 500));
    await useAi.getState().fetchById("x");
    expect(useAi.getState().fetchError).toBe("boom");
  });
});

describe("refreshHealth", () => {
  it("stores health on success and the message on failure", async () => {
    const { useAi } = await fresh();
    fetchMock.mockResolvedValue(json(HEALTH)); await useAi.getState().refreshHealth();
    expect(useAi.getState()).toMatchObject({ healthError: null, healthChecked: true }); expect(useAi.getState().health).not.toBeNull();
    fetchMock.mockRejectedValue(new TypeError("x")); await useAi.getState().refreshHealth();
    expect(useAi.getState()).toMatchObject({ health: null, healthError: "AI service unreachable" });
  });
});

describe("run edge cases", () => {
  it("a result that cannot be cached still completes the run", async () => {
    const { useAi } = await fresh();
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: (k: string) => { if (k === "ai.runs.v1") throw new Error("quota"); }, removeItem: () => undefined });
    fetchMock.mockImplementation((u: string) => Promise.resolve(u.endsWith("/analysis") ? json(MOCK_LONG) : json(HEALTH)));
    await useAi.getState().run();
    expect(useAi.getState().runs).toHaveLength(1); expect(console.warn).toHaveBeenCalled();
  });
  it("a non-AiError rejection (caller abort) is wrapped as a server error with its message", async () => {
    const { useAi } = await fresh();
    fetchMock.mockImplementation((u: string) => (u.endsWith("/analysis") ? Promise.reject(new DOMException("cancelled", "AbortError")) : Promise.resolve(json(HEALTH))));
    await useAi.getState().run();
    expect(useAi.getState().runError).toMatchObject({ kind: "server", message: "cancelled" });
  });
  it("non-Error throwables get generic messages", async () => {
    vi.doMock("./client", async (orig) => ({ ...(await orig<typeof import("./client")>()), postAnalysis: () => Promise.reject("nope"), getAnalysis: () => Promise.reject("nope"), getHealth: () => Promise.reject("nope") }));
    const { useAi } = await fresh();
    await useAi.getState().run();
    expect(useAi.getState().runError).toMatchObject({ kind: "server", message: "unknown error" });
    await useAi.getState().fetchById("x"); expect(useAi.getState().fetchError).toBe("failed");
    await useAi.getState().refreshHealth(); expect(useAi.getState().healthError).toBe("unreachable");
  });
});

describe("window events", () => {
  it("storage events for other keys are ignored, a null key re-reads the marker, pagehide without a run is a no-op", async () => {
    const { useAi } = await fresh();
    mem.set("ai.pending.v1", JSON.stringify({ startedAt: 9, state: "unknown", reason: "r" }));
    handlers.storage({ key: "other" }); expect(useAi.getState().pending).toBeNull();
    handlers.storage({ key: null }); expect(useAi.getState().pending?.startedAt).toBe(9);
    const before = mem.get("ai.pending.v1"); handlers.pagehide({ key: null }); expect(mem.get("ai.pending.v1")).toBe(before);
  });
});

describe("useCurrentRun", () => {
  it("shows the selected run, else the newest, else null", async () => {
    const { useAi, useCurrentRun } = await fresh();
    const View = () => createElement("i", null, useCurrentRun()?.analysis_run_id ?? "none");
    const render = () => renderToString(createElement(View));
    const sync = (s: Partial<ReturnType<typeof useAi.getState>>) => { useAi.setState(s); Object.assign(useAi.getInitialState(), s); };
    expect(render()).toContain("none");
    const runs: AnalysisResult[] = [MOCK_LONG, MOCK_SHORT];
    sync({ runs, selectedId: null }); expect(render()).toContain(MOCK_LONG.analysis_run_id);
    sync({ selectedId: MOCK_SHORT.analysis_run_id }); expect(render()).toContain(MOCK_SHORT.analysis_run_id);
  });
});
