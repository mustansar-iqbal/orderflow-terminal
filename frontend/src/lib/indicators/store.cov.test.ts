import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeBackup } from "../backup";

vi.mock("../backup", () => ({ makeBackup: vi.fn() }));

let mem: Map<string, string>, failWrites: boolean;
const fresh = async () => { vi.resetModules(); const [S, L, X] = await Promise.all([import("./store"), import("./layout"), import(".")]); return { useIndicators: S.useIndicators, useIndLayout: L.useIndLayout, newInstance: X.newInstance }; };

beforeEach(() => {
  mem = new Map(); failWrites = false;
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { if (failWrites) throw new Error("quota"); mem.set(k, v); },
    removeItem: (k: string) => void mem.delete(k),
  });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("indicator list storage", () => {
  it("a stored value that is not an array loads as an empty list", async () => {
    mem.set("of.indicators.v1", JSON.stringify({ not: "a list" }));
    expect((await fresh()).useIndicators.getState().list).toEqual([]);
  });
  it("a failing write is reported and the in-memory list still updates", async () => {
    const { useIndicators } = await fresh(); failWrites = true;
    useIndicators.getState().add("ema");
    expect(useIndicators.getState().list).toHaveLength(1); expect(console.warn).toHaveBeenCalledWith("indicators: persist failed", expect.any(Error));
  });
  it("deleteTemplate removes a saved template after taking a backup", async () => {
    const { useIndicators } = await fresh(); const s = () => useIndicators.getState();
    s().add("ema"); s().saveTemplate("mine"); expect(Object.keys(s().templates)).toEqual(["mine"]);
    s().deleteTemplate("mine"); expect(s().templates).toEqual({}); expect(JSON.parse(mem.get("of.indicators.v1.tpl")!)).toEqual({});
  });
});

describe("template loading", () => {
  it("applying a template replaces the list after taking a backup; an unknown template is a no-op", async () => {
    const { useIndicators } = await fresh(); const s = () => useIndicators.getState();
    s().add("ema"); s().saveTemplate("one"); s().add("rsi"); expect(s().list).toHaveLength(2);
    s().loadTemplate("missing"); expect(s().list).toHaveLength(2); expect(makeBackup).not.toHaveBeenCalled();
    s().loadTemplate("one"); expect(makeBackup).toHaveBeenCalledWith('before applying template "one"');
    expect(s().list.map((i) => i.id)).toEqual(["ema"]);
  });
});

describe("list edge cases", () => {
  it("duplicating an unknown uid, or saving an unnamed / empty template, is a no-op", async () => {
    const { useIndicators } = await fresh(); const s = () => useIndicators.getState();
    s().duplicate("missing"); expect(s().list).toEqual([]);
    s().saveTemplate("named"); expect(s().templates).toEqual({}); // empty list
    s().add("ema"); s().saveTemplate("   "); expect(s().templates).toEqual({});
  });
});

describe("pane layout storage", () => {
  it("restores collapsed panes from storage and drops non-true flags", async () => {
    mem.set("of.indlayout.v1", JSON.stringify({ collapsed: { a: true, b: false }, hidden: { c: true }, h: { a: 90 }, custom: ["c-1", "bad id!"] }));
    const { useIndLayout } = await fresh();
    expect(useIndLayout.getState()).toMatchObject({ collapsed: { a: true }, hidden: { c: true }, h: { a: 90 }, custom: ["c-1"] });
  });
  it("toggling a pane flag twice switches it on and then off again", async () => {
    const { useIndLayout } = await fresh(); const l = () => useIndLayout.getState();
    l().toggle("p"); expect(l().collapsed).toEqual({ p: true }); l().toggle("p"); expect(l().collapsed).toEqual({});
    l().toggleHidden("p"); expect(l().hidden).toEqual({ p: true }); l().toggleHidden("p"); expect(l().hidden).toEqual({});
  });
  it("a failing write is reported but the layout still changes", async () => {
    const { useIndLayout } = await fresh(); failWrites = true;
    useIndLayout.getState().setH("p", 80);
    expect(useIndLayout.getState().h.p).toBe(80); expect(console.warn).toHaveBeenCalledWith("indicator layout: persist failed", expect.any(Error));
  });
});
