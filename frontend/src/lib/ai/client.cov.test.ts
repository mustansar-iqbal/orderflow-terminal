import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AiError, explainRunError, getAnalysis, getHealth, outcomeUnknown, parseAnalysis, parseHealth, type AiErrorKind } from "./client";
import { MOCK_LONG } from "./fixtures";

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });
const text = (body: string, status: number) => new Response(body, { status });
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => { fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("HTTP failure mapping", () => {
  it.each([
    [409, "busy", "an analysis is already running on the service"], [404, "not_found", "not found"], [429, "rate_limited", "analysis rate limit"],
    [400, "server", "AI service returned HTTP 400"],
  ])("HTTP %i without a detail body uses the default message", async (status, kind, message) => {
    fetchMock.mockResolvedValue(text("not json", status));
    await expect(getAnalysis("x")).rejects.toMatchObject({ kind, message, status });
  });
  it("a non-string detail is treated as missing; 5xx without a detail is a gateway error", async () => {
    fetchMock.mockResolvedValue(json({ detail: { nested: true } }, 500));
    await expect(getAnalysis("x")).rejects.toMatchObject({ kind: "unreachable" });
  });
  it("404 keeps the service's detail; 429 honours a positive Retry-After only", async () => {
    fetchMock.mockResolvedValue(json({ detail: "no such run" }, 404));
    await expect(getAnalysis("x")).rejects.toMatchObject({ kind: "not_found", message: "no such run" });
    fetchMock.mockResolvedValue(json({ detail: "slow down" }, 429, { "Retry-After": "30" }));
    await expect(getAnalysis("x")).rejects.toMatchObject({ kind: "rate_limited", retryAfterS: 30 });
    fetchMock.mockResolvedValue(json({ detail: "slow down" }, 429, { "Retry-After": "0" }));
    await expect(getAnalysis("x")).rejects.toMatchObject({ kind: "rate_limited", retryAfterS: undefined });
  });
});

describe("request lifecycle", () => {
  it("a caller abort surfaces as an AbortError, not an AiError", async () => {
    const ctl = new AbortController();
    fetchMock.mockImplementation((_u: string, init: RequestInit) => new Promise((_res, rej) => init.signal!.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError")))));
    const p = getHealth(ctl.signal); ctl.abort();
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
  });
  it("times out as an AiError(timeout), and a network failure is unreachable", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation((_u: string, init: RequestInit) => new Promise((_res, rej) => init.signal!.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError")))));
    const p = getHealth(); const assertion = expect(p).rejects.toMatchObject({ kind: "timeout", message: "no response within 5s" });
    await vi.advanceTimersByTimeAsync(5_000); await assertion;
    vi.useRealTimers();
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(getHealth()).rejects.toMatchObject({ kind: "unreachable", message: "AI service unreachable" });
  });
  it("outcomeUnknown is true only for timeout / unreachable AiErrors", () => {
    expect(outcomeUnknown(new AiError("timeout", "t"))).toBe(true); expect(outcomeUnknown(new AiError("unreachable", "u"))).toBe(true);
    expect(outcomeUnknown(new AiError("busy", "b"))).toBe(false); expect(outcomeUnknown(new Error("x"))).toBe(false);
  });
});

describe("response validation", () => {
  const good = () => JSON.parse(JSON.stringify(MOCK_LONG)) as Record<string, unknown>;
  it("parseHealth rejects non-objects, wrong mode and a missing provider state", () => {
    expect(() => parseHealth(null)).toThrow(AiError);
    expect(() => parseHealth({ status: "ok", execution_mode: "LIVE", provider: { state: "x" } })).toThrow("unexpected /health response");
    expect(() => parseHealth({ status: "ok", execution_mode: "PAPER", provider: {} })).toThrow(AiError);
  });
  it("parseAnalysis accepts WAIT results and fills defaults for missing optional lists", () => {
    const a = good(); a.status = "WAIT"; delete a.wait_reasons; delete a.limitations; a.data_quality = { timeframes: [] };
    const r = parseAnalysis(a);
    expect(r.wait_reasons).toEqual([]); expect(r.limitations).toEqual([]); expect(r.data_quality.snapshot_errors).toEqual([]);
  });
  it("parseAnalysis rejects an unknown status, missing executions / timeframes / ids, and a trader without take_profits", () => {
    const bad = (m: (a: Record<string, unknown>) => void) => { const a = good(); m(a); expect(() => parseAnalysis(a)).toThrow(AiError); };
    bad((a) => { a.status = "RUNNING"; }); bad((a) => { delete a.executions; }); bad((a) => { a.data_quality = {}; });
    bad((a) => { a.snapshot_id = 1; }); bad((a) => { a.analysis_run_id = 1; }); bad((a) => { a.trader = { decision: "LONG" }; });
    expect(() => parseAnalysis(undefined)).toThrow(AiError);
  });
});

describe("explainRunError", () => {
  const e = (kind: AiErrorKind, message = "msg", status?: number, retry?: number) => explainRunError(new AiError(kind, message, status, retry));
  it("has an operator message for every kind", () => {
    expect(e("disabled")).toMatch(/disabled \(HTTP 503\)/); expect(e("busy")).toMatch(/already running/);
    expect(e("rate_limited", "m", 429, 12)).toContain("retry after about 12s"); expect(e("rate_limited")).not.toContain("retry after");
    expect(e("timeout")).toMatch(/Outcome UNKNOWN/); expect(e("unreachable", "gateway")).toMatch(/^gateway\. The request may have reached/);
    expect(e("duplicate")).toMatch(/already in progress/); expect(e("invalid", "bad")).toMatch(/^bad\. The response was not shown/);
    expect(e("server", "oops", 500)).toBe("oops (HTTP 500). The request was not retried."); expect(e("not_found", "gone")).toBe("gone. The request was not retried.");
  });
});
