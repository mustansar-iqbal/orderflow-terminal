import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RawTrade } from "./lib/footprint";

let S: typeof import("./store");
const load = async (ls: Record<string, string>) => {
  vi.stubGlobal("localStorage", { getItem: (k: string) => ls[k] ?? null, setItem: () => undefined });
  vi.resetModules();
  S = await import("./store");
};
beforeEach(() => vi.stubGlobal("requestAnimationFrame", (f: () => void) => f()));
afterEach(() => vi.unstubAllGlobals());

describe("persisted overlay preferences", () => {
  it("merge stored values over the defaults", async () => {
    await load({ srOverlays: JSON.stringify({ trades: true }) });
    expect(S.useStore.getState().srOverlays).toEqual({ zones: true, walls: true, trades: true });
  });
  it("fall back to the defaults when the stored JSON is corrupt", async () => {
    await load({ srOverlays: "{bad", liqOverlays: "{bad" });
    expect(S.useStore.getState().srOverlays).toEqual({ zones: true, walls: true, trades: false });
    expect(S.useStore.getState().liqOverlays).toEqual({ markers: true, large: true, zones: false, clusters: true });
  });
});

describe("applyBatchTrades", () => {
  it("applies only trades newer than the last aggregate id and advances it", async () => {
    await load({});
    const t = (id: number): RawTrade => [id, 1_000 + id, 100, 1, 0, 100];
    expect(S.applyBatchTrades([t(5), t(6)], "1m", 1)).toBe(2); expect(S.live.lastAggId).toBe(6);
    expect(S.applyBatchTrades([t(6), t(4), t(7)], "1m", 1)).toBe(1); expect(S.live.lastAggId).toBe(7);
  });
});

describe("scheduleBump", () => {
  it("coalesces bursts into one revision bump", async () => {
    await load({});
    let run: () => void = () => undefined; vi.stubGlobal("requestAnimationFrame", (f: () => void) => { run = f; });
    const rev = S.useStore.getState().rev;
    S.scheduleBump(); S.scheduleBump(); run();
    expect(S.useStore.getState().rev).toBe(rev + 1);
  });
});
