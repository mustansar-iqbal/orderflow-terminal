import { beforeAll, describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const mem = new Map<string, string>();
Object.assign(globalThis, { window: { setTimeout, clearTimeout, addEventListener() {}, removeEventListener() {} }, localStorage: { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) } });

let Toolbar: typeof import("./DrawingToolbar").default, T: typeof import("../lib/drawings/tools"), ui: typeof import("../lib/drawings/ui");
beforeAll(async () => { Toolbar = (await import("./DrawingToolbar")).default; T = await import("../lib/drawings/tools"); ui = await import("../lib/drawings/ui"); });

const render = () => renderToStaticMarkup(createElement(Toolbar));

describe("DrawingToolbar rail", () => {
  it("is always rendered (no show/hide setting) with the cursor and every tool category", () => {
    const h = render();
    expect(h).toContain("Cursor"); expect(h).toContain('title="Cursor');
    for (const c of T.CATS) expect(h, c).toContain(`title="${c}"`);
    expect(T.CATS).toHaveLength(5);
  });
  it("flyouts and the sets row are closed by default, so the chart is not covered", () => {
    const h = render();
    for (const t of T.TOOLS) expect(h, t.id).not.toContain(`>${t.label}`); // no tool list is open
    expect(h).not.toContain("in set"); expect(h).not.toContain("Export");
  });
  it("quick actions are present; destructive/selection ones are disabled with nothing selected", () => {
    const h = render();
    for (const t of ["Magnet", "Lock every drawing", "Hide/show all", "Remove selected"]) expect(h).toContain(t);
    expect(h).toMatch(/title="Remove selected \(Del\)" disabled/);
  });
  it("the Cursor button is highlighted only while no tool is active", () => {
    ui.useTool.setState({ tool: null }); Object.assign(ui.useTool.getInitialState(), { tool: null });
    expect(render()).toMatch(/bg-line text-accent[^"]*"[^>]*title="Cursor/);
    expect(render()).not.toContain("Drawing:");
  });
  it("every tool is reachable from exactly one category and ids are unique", () => {
    const ids = T.TOOLS.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const t of T.TOOLS) expect(T.CATS, t.id).toContain(t.cat);
    for (const c of T.CATS) expect(T.TOOLS.some((t) => t.cat === c), c).toBe(true);
  });
});

describe("removed draw.toolbar setting", () => {
  it("is gone from the definitions and presets, and no preset can reference it", async () => {
    const { DEF_BY_KEY } = await import("../lib/settings/defs");
    const { BUILTIN_PRESETS } = await import("../lib/settings/store");
    expect(DEF_BY_KEY["draw.toolbar"]).toBeUndefined();
    for (const [n, p] of Object.entries(BUILTIN_PRESETS)) expect(Object.keys(p.values), n).not.toContain("draw.toolbar");
  });
  it("an old saved settings blob that still has draw.toolbar loads cleanly (unknown key dropped, others kept)", async () => {
    const { useSettings, getS } = await import("../lib/settings/store");
    const r = useSettings.getState().importJson(JSON.stringify({ kind: "of-settings", values: { "draw.toolbar": false, "draw.width": 3 } }));
    expect(r.ok).toBe(true); expect(getS("draw.width")).toBe(3);
    expect(() => getS("draw.toolbar")).toThrow();
  });
});
