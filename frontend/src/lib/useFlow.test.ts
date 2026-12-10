import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Kline } from "../store";

vi.hoisted(() => { (globalThis as { localStorage?: unknown }).localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} }; });

function render<T>(hook: () => T): T {
  let out!: T;
  renderToString(createElement(() => { out = hook(); return null; }));
  return out;
}
const bars = (n: number): Kline[] => Array.from({ length: n }, (_, i) => [i * 60e3, 100, 101 + (i % 3), 99, 100 + (i % 2), 10 + i, 5]);

/** renderToString reads zustand's INITIAL state (server snapshot), so seed those objects in place as well as the live state. */
const seedSettings = (k: string, v: boolean) => { St.useSettings.getState().set(k, v); Object.assign(St.useSettings.getInitialState().values, { [k]: v }); };

let F: typeof import("./useFlow"), S: typeof import("../store"), St: typeof import("./settings/store"), O: typeof import("./orderflow");
beforeAll(async () => { F = await import("./useFlow"); S = await import("../store"); St = await import("./settings/store"); O = await import("./orderflow"); });
beforeEach(() => { seedSettings("abs.calc", true); seedSettings("div.calc", true); S.live.klines = []; S.live.gen++; });

describe("flowCfg", () => {
  it("maps settings onto the detector config", () => {
    St.useSettings.getState().set("abs.lookback", 33); St.useSettings.getState().set("div.minCvd", 7);
    expect(F.flowCfg()).toMatchObject({ ...O.DEFAULT_FLOW, lookback: 33, minCvdPct: 7, absorb: true, diverge: true });
  });
});

describe("useFlowSignals", () => {
  it("handles empty history, caches per key, recomputes on new candles, and skips detection when both detectors are off", () => {
    expect(render(F.useFlowSignals)).toEqual([]); // empty klines
    S.live.klines = bars(200);
    const a = render(F.useFlowSignals);
    expect(render(F.useFlowSignals)).toBe(a); // same key: cached object
    S.live.klines = bars(201);
    expect(render(F.useFlowSignals)).not.toBe(a);
    seedSettings("abs.calc", false); // diverge still on
    expect(Array.isArray(render(F.useFlowSignals))).toBe(true);
    seedSettings("div.calc", false);
    expect(render(F.useFlowSignals)).toEqual([]);
  });
});
