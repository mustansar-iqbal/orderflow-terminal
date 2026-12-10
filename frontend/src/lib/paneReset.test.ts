import { beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => { (globalThis as { localStorage?: unknown }).localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {}, key: () => null, length: 0 }; });

let P: typeof import("./paneReset"), D: typeof import("./settings/defs"), S: typeof import("./settings/store");
beforeAll(async () => { P = await import("./paneReset"); D = await import("./settings/defs"); S = await import("./settings/store"); });

describe("resetPaneLayout", () => {
  it("restores the CVD / pane-stack settings to their defaults", () => {
    S.useSettings.getState().set("cvd.height", 300); S.useSettings.getState().set("ind.panesMaxPct", 60);
    P.resetPaneLayout();
    expect(S.getS("cvd.height")).toBe(160); expect(S.getS("ind.panesMaxPct")).toBe(30);
  });
  it("skips a key that has no definition instead of throwing", () => {
    const i = D.DEFS.findIndex((d) => d.key === "cvd.collapsed"), [removed] = D.DEFS.splice(i, 1);
    try { expect(() => P.resetPaneLayout()).not.toThrow(); } finally { D.DEFS.splice(i, 0, removed); }
  });
});
