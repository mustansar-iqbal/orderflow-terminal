import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AiError, explainRunError, getAnalysis, getHealth, postAnalysis } from "./client";
import { MOCK_LONG } from "./fixtures";

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });
const HEALTH = { status: "ok", service: "orderflow-ai", execution_mode: "PAPER", symbol: "BTCUSDT", server_ms: 1, provider: { provider: "bedrock", state: "disabled", detail: "off" } };
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => { fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("POST /analysis", () => {
  it("sends exactly one POST and returns the validated result", async () => {
    fetchMock.mockResolvedValue(json(MOCK_LONG));
    const r = await postAnalysis();
    expect(r.analysis_run_id).toBe(MOCK_LONG.analysis_run_id);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("/ai-api/analysis");
    expect(fetchMock.mock.calls[0][1].method).toBe("POST");
  });

  it("refuses a second request while one is pending (no second fetch)", async () => {
    let done!: (r: Response) => void;
    fetchMock.mockReturnValue(new Promise<Response>((res) => { done = res; }));
    const first = postAnalysis();
    await expect(postAnalysis()).rejects.toMatchObject({ kind: "duplicate" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    done(json(MOCK_LONG)); await first;
    fetchMock.mockResolvedValue(json(MOCK_LONG));
    await postAnalysis(); // the guard is released after completion
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    [503, { detail: "Bedrock is disabled" }, "disabled"], [409, { detail: "an analysis is already running" }, "busy"], [429, { detail: "rate limit" }, "rate_limited"],
    [500, { detail: "boom" }, "server"], [502, {}, "unreachable"], [504, {}, "unreachable"],
  ])("HTTP %i maps to %s and is NEVER retried", async (status, body, kind) => {
    fetchMock.mockResolvedValue(json(body, status as number));
    await expect(postAnalysis()).rejects.toMatchObject({ kind, status });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reads Retry-After on 429", async () => {
    fetchMock.mockResolvedValue(json({ detail: "x" }, 429, { "Retry-After": "42" }));
    await expect(postAnalysis()).rejects.toMatchObject({ kind: "rate_limited", retryAfterS: 42 });
    expect(explainRunError(new AiError("rate_limited", "x", 429, 42))).toContain("42s");
  });

  it("network failure -> unreachable, one attempt", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(postAnalysis()).rejects.toMatchObject({ kind: "unreachable" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("timeout aborts the request, reports timeout and does not retry", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation((_u: string, init: RequestInit) => new Promise((_res, rej) => init.signal!.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError")))));
    const p = postAnalysis(); const assertion = expect(p).rejects.toMatchObject({ kind: "timeout" });
    await vi.advanceTimersByTimeAsync(300_001); await assertion;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(explainRunError(new AiError("timeout", "t"))).toContain("may still be running");
  });

  it("rejects a response that is not an AnalysisResult", async () => {
    fetchMock.mockResolvedValue(json({ hello: "world" }));
    await expect(postAnalysis()).rejects.toMatchObject({ kind: "invalid" });
  });

  it("explains 503 without suggesting this app can enable Bedrock", () => {
    const m = explainRunError(new AiError("disabled", "x", 503));
    expect(m).toContain("separately authorised"); expect(m).toContain("never does that");
  });
});

describe("GET endpoints", () => {
  it("health parses the real schema and uses GET only", async () => {
    fetchMock.mockResolvedValue(json(HEALTH));
    expect((await getHealth()).provider.state).toBe("disabled");
    expect(fetchMock.mock.calls[0][1].method).toBeUndefined();
  });
  it("unexpected health body is invalid, not trusted", async () => {
    fetchMock.mockResolvedValue(json({ status: "ok" }));
    await expect(getHealth()).rejects.toMatchObject({ kind: "invalid" });
  });
  it("health with a non-PAPER execution mode is not trusted", async () => {
    fetchMock.mockResolvedValue(json({ ...HEALTH, execution_mode: "LIVE" }));
    await expect(getHealth()).rejects.toMatchObject({ kind: "invalid" });
  });
  it("analysis missing snapshot_id or with a malformed trader is invalid; absent snapshot_errors default to []", async () => {
    const { snapshot_id: _s, ...noSnap } = MOCK_LONG;
    fetchMock.mockResolvedValue(json(noSnap)); await expect(getAnalysis("x")).rejects.toMatchObject({ kind: "invalid" });
    fetchMock.mockResolvedValue(json({ ...MOCK_LONG, trader: { decision: "LONG" } })); await expect(getAnalysis("x")).rejects.toMatchObject({ kind: "invalid" });
    fetchMock.mockResolvedValue(json({ ...MOCK_LONG, data_quality: { ...MOCK_LONG.data_quality, snapshot_errors: undefined } }));
    expect((await getAnalysis("x")).data_quality.snapshot_errors).toEqual([]);
  });
  it("GET /analysis/{id} encodes the id; 404 -> not_found", async () => {
    fetchMock.mockResolvedValue(json({ detail: "analysis not found" }, 404));
    await expect(getAnalysis("a/b")).rejects.toMatchObject({ kind: "not_found" });
    expect(fetchMock.mock.calls[0][0]).toBe("/ai-api/analysis/a%2Fb");
  });
  it("caller cancellation is not reported as an error kind", async () => {
    const ctl = new AbortController();
    fetchMock.mockImplementation((_u: string, init: RequestInit) => new Promise((_r, rej) => init.signal!.addEventListener("abort", () => rej(new DOMException("a", "AbortError")))));
    const p = getHealth(ctl.signal); ctl.abort();
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
  });
});
