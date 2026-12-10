import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, filterTrades, NO_FILTER, waitJob, type Job, type Trade } from "./api";

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
const job = (state: Job["state"]): Job => ({ id: "j", kind: "run", state, stage: "", progress: 0, error: null });
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => { fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("api endpoints", () => {
  it("each call hits its path with the right method / body", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(json({})));
    await api.strategies(); await api.start({ a: 1 }); await api.job("j"); await api.job("j", false); await api.cancel("j"); await api.save("j", "n");
    await api.runs(); await api.run("r"); await api.remove("r"); await api.candles("BTCUSDT", "1m", 1, 2);
    expect(fetchMock.mock.calls.map((c) => [c[0], c[1]?.method, c[1]?.body, c[1]?.headers])).toEqual([
      ["/api/bt/strategies", undefined, undefined, undefined],
      ["/api/bt/jobs", "POST", '{"a":1}', { "content-type": "application/json" }],
      ["/api/bt/jobs/j?result=true", undefined, undefined, undefined],
      ["/api/bt/jobs/j?result=false", undefined, undefined, undefined],
      ["/api/bt/jobs/j", "DELETE", undefined, undefined],
      ["/api/bt/runs", "POST", '{"job_id":"j","name":"n"}', { "content-type": "application/json" }],
      ["/api/bt/runs", undefined, undefined, undefined],
      ["/api/bt/runs/r", undefined, undefined, undefined],
      ["/api/bt/runs/r", "DELETE", undefined, undefined],
      ["/api/bt/candles?symbol=BTCUSDT&interval=1m&start=1&end=2", undefined, undefined, undefined],
    ]);
  });
  it("errors use a string detail, a validation list, or the HTTP status", async () => {
    fetchMock.mockResolvedValueOnce(json({ detail: "bad" }, 400));
    await expect(api.strategies()).rejects.toThrow("bad");
    fetchMock.mockResolvedValueOnce(json({ detail: [{ loc: ["body", "cfg", "x"], msg: "required" }, { msg: "oops" }] }, 422));
    await expect(api.strategies()).rejects.toThrow("cfg.x: required; : oops");
    fetchMock.mockResolvedValueOnce(json({ detail: 5 }, 500));
    await expect(api.strategies()).rejects.toThrow("HTTP 500");
    fetchMock.mockResolvedValueOnce(new Response("<html>", { status: 502 }));
    await expect(api.strategies()).rejects.toThrow("HTTP 502");
  });
});

describe("waitJob", () => {
  it("polls until done, then fetches the full result", async () => {
    vi.useFakeTimers();
    const states: Job[] = [job("queued"), job("running"), job("done")];
    const spy = vi.spyOn(api, "job").mockImplementation((_id, result) => Promise.resolve(result ? { ...job("done"), stage: "full" } : states.shift()!));
    const ticks: string[] = [];
    const p = waitJob("j", (j) => ticks.push(j.state), new AbortController().signal);
    await vi.advanceTimersByTimeAsync(800);
    await expect(p).resolves.toMatchObject({ stage: "full" });
    expect(ticks).toEqual(["queued", "running", "done"]); expect(spy).toHaveBeenLastCalledWith("j", true);
    spy.mockRestore();
  });
  it("returns terminal error states as-is and throws once aborted", async () => {
    const spy = vi.spyOn(api, "job").mockResolvedValue(job("error"));
    await expect(waitJob("j", () => undefined, new AbortController().signal)).resolves.toMatchObject({ state: "error" });
    const ctl = new AbortController(); ctl.abort();
    await expect(waitJob("j", () => undefined, ctl.signal)).rejects.toThrow("aborted");
    spy.mockRestore();
  });
});

describe("filterTrades", () => {
  const t = (id: number, net_pnl: number) => ({ id, net_pnl, side: "long", exit_reason: "tp", session: "asia" }) as Trade;
  it("splits wins from losses (break-even counts as a loss)", () => {
    const ts = [t(1, 5), t(2, -1), t(3, 0)];
    expect(filterTrades(ts, { ...NO_FILTER, result: "win" }).map((x) => x.id)).toEqual([1]);
    expect(filterTrades(ts, { ...NO_FILTER, result: "loss" }).map((x) => x.id)).toEqual([2, 3]);
  });
});
