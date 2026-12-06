import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MOCK_LONG } from "./fixtures";

const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s });
const HEALTH = { status: "ok", service: "orderflow-ai", execution_mode: "PAPER", symbol: "BTCUSDT", server_ms: 1, provider: { provider: "bedrock", state: "configured", detail: "" } };
const posts = (f: ReturnType<typeof vi.fn>) => f.mock.calls.filter((c) => c[1]?.method === "POST").length;
let mem: Map<string, string>, fetchMock: ReturnType<typeof vi.fn>;
const fresh = async () => { vi.resetModules(); return (await import("./store")).useAi; }; // = a page load that reads the same localStorage
beforeEach(() => {
  mem = new Map();
  vi.stubGlobal("localStorage", { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) });
  fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("POST /analysis outcome unknown (timeout / lost connection / gateway)", () => {
  it("timeout -> UNKNOWN; the service may still run, so a second run sends NO POST", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation((u: string, init: RequestInit) => String(u).endsWith("/health") ? Promise.resolve(json(HEALTH))
      : new Promise((_r, rej) => init.signal!.addEventListener("abort", () => rej(new DOMException("a", "AbortError")))));
    const useAi = await fresh();
    const p = useAi.getState().run(); await vi.advanceTimersByTimeAsync(300_001); await p;
    const s = useAi.getState();
    expect(s.runError?.kind).toBe("timeout"); expect(s.running).toBe(false);
    expect(s.pending).toMatchObject({ state: "unknown" });                       // pending is NOT cleared by the browser timeout
    expect(posts(fetchMock)).toBe(1);
    await useAi.getState().run(); await useAi.getState().run();
    expect(posts(fetchMock)).toBe(1);                                               // no automatic or repeated POST
  });

  it.each([["network failure", () => Promise.reject(new TypeError("Failed to fetch"))], ["HTTP 504", () => Promise.resolve(json({}, 504))],
    ["HTTP 502", () => Promise.resolve(json({}, 502))], ["HTTP 500 without a service detail (proxy)", () => Promise.resolve(new Response("", { status: 500 }))],
    ["HTTP 503 without a service detail (gateway)", () => Promise.resolve(new Response("<html>", { status: 503 }))],
    ["HTTP 524 (CDN timeout)", () => Promise.resolve(new Response("", { status: 524 }))], ["HTTP 408", () => Promise.resolve(new Response("", { status: 408 }))],
    ["HTTP 499", () => Promise.resolve(new Response("", { status: 499 }))], ["HTTP 200 with a non-JSON body (SPA fallback / truncated)", () => Promise.resolve(new Response("<html>", { status: 200 }))],
  ])("%s -> UNKNOWN and blocked", async (_n, reply) => {
    fetchMock.mockImplementation((u: string) => String(u).endsWith("/health") ? Promise.resolve(json(HEALTH)) : reply());
    const useAi = await fresh(); await useAi.getState().run();
    expect(useAi.getState().pending?.state).toBe("unknown");
    await useAi.getState().run(); expect(posts(fetchMock)).toBe(1);
  });

  it("the marker survives a page reload and still blocks (and an in-flight marker left by a closed page becomes unknown)", async () => {
    fetchMock.mockImplementation((u: string) => String(u).endsWith("/health") ? Promise.resolve(json(HEALTH)) : Promise.reject(new TypeError("x")));
    let useAi = await fresh(); await useAi.getState().run();
    useAi = await fresh();
    expect(useAi.getState().pending?.state).toBe("unknown");
    await useAi.getState().run(); expect(posts(fetchMock)).toBe(1);
    mem.set("ai.pending.v1", JSON.stringify({ startedAt: 1, state: "in_flight", reason: "" }));
    useAi = await fresh(); expect(useAi.getState().pending).toMatchObject({ state: "unknown", startedAt: 1 });
  });

  it("a marker written by another tab blocks this one even before its in-memory state updates", async () => {
    fetchMock.mockResolvedValue(json(HEALTH));
    const useAi = await fresh();
    mem.set("ai.pending.v1", JSON.stringify({ startedAt: Date.now(), state: "in_flight", reason: "" }));
    await useAi.getState().run(); expect(posts(fetchMock)).toBe(0);
  });

  it("only an explicit release clears it; the next run is then a normal single POST", async () => {
    fetchMock.mockImplementation((u: string, i?: RequestInit) => String(u).endsWith("/health") ? Promise.resolve(json(HEALTH)) : i?.method === "POST" && posts(fetchMock) === 1 ? Promise.reject(new TypeError("x")) : Promise.resolve(json(MOCK_LONG)));
    const useAi = await fresh(); await useAi.getState().run();
    expect(mem.has("ai.pending.v1")).toBe(true);
    useAi.getState().releasePending();
    expect(useAi.getState().pending).toBeNull(); expect(mem.has("ai.pending.v1")).toBe(false);
    await useAi.getState().run(); expect(posts(fetchMock)).toBe(2); expect(useAi.getState().pending).toBeNull();
  });
});

describe("marker integrity", () => {
  const ok = () => fetchMock.mockImplementation((u: string) => Promise.resolve(json(String(u).endsWith("/health") ? HEALTH : MOCK_LONG)));
  it("an unreadable marker blocks (fail-closed) and can be released", async () => {
    ok(); mem.set("ai.pending.v1", "{not json");
    const useAi = await fresh(); expect(useAi.getState().pending).toMatchObject({ state: "unknown" });
    await useAi.getState().run(); expect(posts(fetchMock)).toBe(0);
    useAi.getState().releasePending(); await useAi.getState().run(); expect(posts(fetchMock)).toBe(1);
  });
  it("release is refused while another tab has an open request", async () => {
    ok(); const useAi = await fresh();
    mem.set("ai.pending.v1", JSON.stringify({ startedAt: 5, state: "in_flight", reason: "" })); useAi.setState({ pending: { startedAt: 5, state: "in_flight", reason: "" } });
    useAi.getState().releasePending(); expect(mem.has("ai.pending.v1")).toBe(true); await useAi.getState().run(); expect(posts(fetchMock)).toBe(0);
  });
  it("storage that cannot persist the marker -> the run is NOT started", async () => {
    ok(); const useAi = await fresh();
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => { throw new Error("quota"); }, removeItem: () => undefined });
    await useAi.getState().run(); expect(posts(fetchMock)).toBe(0); expect(useAi.getState().running).toBe(false); expect(useAi.getState().runError?.message).toContain("NOT started");
  });
  it("a finishing request never erases a marker that another tab/run now owns", async () => {
    let finish!: () => void;
    fetchMock.mockImplementation((u: string) => String(u).endsWith("/health") ? Promise.resolve(json(HEALTH)) : new Promise((r) => { finish = () => r(json(MOCK_LONG)); }));
    const useAi = await fresh(); const p = useAi.getState().run();
    mem.set("ai.pending.v1", JSON.stringify({ startedAt: 42, state: "in_flight", reason: "" }));
    finish(); await p; expect(JSON.parse(mem.get("ai.pending.v1")!).startedAt).toBe(42);
  });
  it("window events: another tab's marker is adopted as stored; closing the page turns our open request into unknown", async () => {
    const h: Record<string, (e: unknown) => void> = {}; vi.stubGlobal("window", { addEventListener: (t: string, f: (e: unknown) => void) => { h[t] = f; } });
    let finish!: () => void;
    fetchMock.mockImplementation((u: string) => String(u).endsWith("/health") ? Promise.resolve(json(HEALTH)) : new Promise((r) => { finish = () => r(json(MOCK_LONG)); }));
    const useAi = await fresh();
    mem.set("ai.pending.v1", JSON.stringify({ startedAt: 7, state: "in_flight", reason: "" })); h.storage({ key: "ai.pending.v1" });
    expect(useAi.getState().pending).toMatchObject({ startedAt: 7, state: "in_flight" });     // not relabelled: that request is still open in the other tab
    mem.delete("ai.pending.v1"); h.storage({ key: "ai.pending.v1" }); expect(useAi.getState().pending).toBeNull();
    const p = useAi.getState().run(); h.pagehide({});
    expect(JSON.parse(mem.get("ai.pending.v1")!).state).toBe("unknown"); finish(); await p;
  });
});

describe("definitive answers do not leave a block", () => {
  it.each([[503, { detail: "Bedrock disabled" }], [409, { detail: "busy" }], [429, { detail: "rl" }], [500, { detail: "boom" }]])("HTTP %i clears the marker (the service answered)", async (status, body) => {
    fetchMock.mockImplementation((u: string) => Promise.resolve(String(u).endsWith("/health") ? json(HEALTH) : json(body, status as number)));
    const useAi = await fresh(); await useAi.getState().run();
    expect(useAi.getState().pending).toBeNull(); expect(mem.has("ai.pending.v1")).toBe(false);
  });
  it("success clears it and stores the run", async () => {
    fetchMock.mockImplementation((u: string) => Promise.resolve(String(u).endsWith("/health") ? json(HEALTH) : json(MOCK_LONG)));
    const useAi = await fresh(); await useAi.getState().run();
    expect(useAi.getState().pending).toBeNull(); expect(useAi.getState().runs[0].analysis_run_id).toBe(MOCK_LONG.analysis_run_id);
  });
});
