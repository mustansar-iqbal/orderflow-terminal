import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Def } from "./defs";

vi.mock("../backup", () => ({ makeBackup: vi.fn() }));

let mem: Map<string, string>, failWrites: boolean;
const fresh = async () => {
  vi.resetModules();
  const [S, D, M] = await Promise.all([import("./store"), import("./defs"), import("../../store")]);
  return { ...S, D, M };
};
const def = (o: Partial<Def>): Def => ({ key: "k", cat: "Chart Settings", stage: "Data", label: "k", type: "bool", def: false, ...o });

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

describe("coerce", () => {
  it("accepts only booleans for bool", async () => {
    const { coerce } = await fresh();
    expect(coerce(def({}), true)).toBe(true); expect(coerce(def({}), "true")).toBeUndefined();
  });
  it("num without bounds is unclamped; non-finite is rejected", async () => {
    const { coerce } = await fresh();
    expect(coerce(def({ type: "num" }), "1e9")).toBe(1e9); expect(coerce(def({ type: "range", min: 0, max: 5 }), 9)).toBe(5); expect(coerce(def({ type: "num" }), "abc")).toBeUndefined();
    expect(coerce(def({ type: "num", min: 2 }), -4)).toBe(2); expect(coerce(def({ type: "num", max: 2 }), 4)).toBe(2);
  });
  it("select matches options by string value and returns the typed option value", async () => {
    const { coerce } = await fresh(); const d = def({ type: "select", options: [{ v: 1, l: "one" }, { v: "b", l: "b" }] });
    expect(coerce(d, "1")).toBe(1); expect(coerce(d, "zzz")).toBeUndefined(); expect(coerce(def({ type: "select" }), "x")).toBeUndefined();
  });
  it("multi filters to known options and rejects non-arrays", async () => {
    const { coerce } = await fresh(); const d = def({ type: "multi", options: [{ v: "a", l: "a" }] });
    expect(coerce(d, ["a", "x"])).toEqual(["a"]); expect(coerce(d, "a")).toBeUndefined(); expect(coerce(def({ type: "multi" }), ["a"])).toEqual([]);
  });
});

describe("settings storage", () => {
  it("falls back to defaults when stored JSON is corrupt", async () => {
    mem.set("of.settings.v1", "{bad");
    const { useSettings } = await fresh();
    expect(useSettings.getState()).toMatchObject({ values: {}, presets: {}, activePreset: "" });
  });
  it("restores stored values / presets / active preset and drops unknown keys", async () => {
    mem.set("of.settings.v1", JSON.stringify({ values: { "draw.width": 3, nope: 1 }, presets: { mine: { values: {} } }, activePreset: "mine" }));
    const { useSettings } = await fresh();
    expect(useSettings.getState()).toMatchObject({ values: { "draw.width": 3 }, presets: { mine: { values: {} } }, activePreset: "mine" });
    mem.set("of.settings.v1", JSON.stringify({ presets: "oops" }));
    expect((await fresh()).useSettings.getState().presets).toEqual({});
  });
  it("a failing write is reported while the value still applies", async () => {
    const { useSettings, getS } = await fresh(); failWrites = true;
    useSettings.getState().set("draw.width", 4);
    expect(getS("draw.width")).toBe(4); expect(console.warn).toHaveBeenCalledWith("settings: persist failed", expect.any(Error));
  });
  it("set ignores unknown keys and rejects bad values; getS throws for unknown keys", async () => {
    const { useSettings, getS } = await fresh();
    useSettings.getState().set("nope", 1); useSettings.getState().set("draw.width", "abc");
    expect(mem.has("of.settings.v1")).toBe(false); expect(() => getS("nope")).toThrow("unknown setting nope");
  });
});

describe("import / presets", () => {
  it("importJson reports non-Error throws generically", async () => {
    const { useSettings } = await fresh();
    vi.spyOn(JSON, "parse").mockImplementation(() => { throw "weird"; });
    expect(useSettings.getState().importJson("{}")).toEqual({ ok: false, error: "invalid JSON" });
  });
  it("importJson tolerates exports without indicators / presets", async () => {
    const { useSettings, getS } = await fresh();
    expect(useSettings.getState().importJson(JSON.stringify({ kind: "of-settings", values: { "draw.width": 2 } }))).toEqual({ ok: true });
    expect(getS("draw.width")).toBe(2);
    expect(useSettings.getState().importJson("{bad").ok).toBe(false);
  });
  it("applyPreset ignores unknown presets", async () => {
    const { useSettings } = await fresh();
    useSettings.getState().applyPreset("does not exist"); expect(useSettings.getState().activePreset).toBe("");
  });
  it("savePreset ignores blank names; deletePreset keeps another preset active", async () => {
    const { useSettings } = await fresh(); const s = () => useSettings.getState();
    s().savePreset("   "); expect(s().presets).toEqual({});
    s().savePreset("one"); s().savePreset("two"); expect(s().activePreset).toBe("two");
    s().deletePreset("one"); expect(s().activePreset).toBe("two"); expect(Object.keys(s().presets)).toEqual(["two"]);
    s().resetPreset("two"); expect(s().activePreset).toBe("");
  });
});

describe("useSetting", () => {
  it("reads own values, defaults, and bridged state", async () => {
    const { useSetting, useSettings, getS, D, M } = await fresh();
    const View = ({ k }: { k: string }) => createElement("i", null, String(useSetting(k)));
    const render = (k: string) => renderToString(createElement(View, { k }));
    expect(render("draw.width")).toContain(String(D.DEF_BY_KEY["draw.width"].def));
    const vals = { ...useSettings.getState().values, "draw.width": 5 };
    useSettings.setState({ values: vals }); Object.assign(useSettings.getInitialState(), { values: vals });
    expect(render("draw.width")).toContain("5");
    M.useStore.setState({ liqMax: 321 }); Object.assign(M.useStore.getInitialState(), { liqMax: 321 });
    expect(render("data.liqHistory")).toContain("321"); expect(getS("data.liqHistory")).toBe(321);
  });
});
