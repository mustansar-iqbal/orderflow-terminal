import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// store.ts reads localStorage at import time; give the static import below a stand-in (tests re-stub per case).
vi.hoisted(() => { (globalThis as { localStorage?: unknown }).localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} }; });
import { DEFAULT_CHART_BG, DEFAULT_CHART_GRID, PALETTE, THEME_KEY, parsePref, resolveChart, resolveTheme } from "./theme";

import css from "../index.css?raw";
import tw from "../../tailwind.config.js?raw";
import html from "../../index.html?raw";
const components = import.meta.glob<string>("../components/*.tsx", { query: "?raw", import: "default", eager: true });

describe("theme resolution", () => {
  it("system follows the OS; explicit choices ignore it", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
  });
  it("parsePref falls back to system for anything unknown (corrupt storage)", () => {
    expect(parsePref("light")).toBe("light"); expect(parsePref("dark")).toBe("dark");
    for (const bad of [null, undefined, "", "Light", "auto", 1, {}]) expect(parsePref(bad)).toBe("system");
  });
});

describe("chart colours", () => {
  it("untouched chart settings follow the theme", () => {
    expect(resolveChart("light", DEFAULT_CHART_BG, DEFAULT_CHART_GRID)).toMatchObject({ bg: PALETTE.light.bg, grid: PALETTE.light.grid, border: PALETTE.light.border });
    expect(resolveChart("dark", DEFAULT_CHART_BG, DEFAULT_CHART_GRID)).toMatchObject({ bg: PALETTE.dark.bg, grid: PALETTE.dark.grid });
  });
  it("a deliberately customised colour wins in both themes", () => {
    for (const m of ["light", "dark"] as const) expect(resolveChart(m, "#123456", "#654321")).toMatchObject({ bg: "#123456", grid: "#654321" });
  });
  it("dark palette keeps the original look; light is actually light", () => {
    expect(PALETTE.dark.bg).toBe(DEFAULT_CHART_BG); expect(PALETTE.dark.grid).toBe(DEFAULT_CHART_GRID);
    const lum = (h: string) => parseInt(h.slice(1, 3), 16) + parseInt(h.slice(3, 5), 16) + parseInt(h.slice(5, 7), 16);
    expect(lum(PALETTE.light.bg)).toBeGreaterThan(600); expect(lum(PALETTE.dark.bg)).toBeLessThan(100);
    expect(lum(PALETTE.light.text)).toBeLessThan(lum(PALETTE.light.bg)); // text stays readable on the light background
  });
  it("both palettes define the same keys", () => expect(Object.keys(PALETTE.light).sort()).toEqual(Object.keys(PALETTE.dark).sort()));
});

describe("css / tailwind wiring", () => {
  const vars = (block: RegExp) => new Set([...(css.match(block)?.[0].matchAll(/--c-[a-z0-9-]+/g) ?? [])].map((m) => m[0]));
  it("light overrides every colour variable dark defines (no half-themed UI)", () => {
    const dark = vars(/:root \{[^}]*\}/), light = vars(/:root\[data-theme="light"\] \{[^}]*\}/);
    expect(dark.size).toBeGreaterThan(8);
    expect([...dark].filter((v) => !light.has(v))).toEqual([]);
  });
  it("every variable tailwind reads exists in the css", () => {
    for (const [, v] of tw.matchAll(/v\("(c-[a-z]+)"\)/g)) expect(css).toContain(`--${v}:`);
    for (const n of [100, 200, 300, 400, 500, 600, 700]) expect(css).toContain(`--c-slate-${n}:`);
  });
  it("index.html applies the saved theme before first paint, with the same storage key", () => {
    expect(html).toContain(THEME_KEY); expect(html).toContain("prefers-color-scheme");
  });
});

describe("useTheme store", () => {
  const store = new Map<string, string>(); let listener: (() => void) | null = null, osDark = false;
  beforeEach(() => {
    vi.resetModules(); store.clear(); listener = null; osDark = false;
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
    vi.stubGlobal("matchMedia", () => ({ get matches() { return osDark; }, addEventListener: (_: string, f: () => void) => { listener = f; } }));
    vi.stubGlobal("document", { documentElement: { dataset: {} as Record<string, string>, style: {} as Record<string, string> } });
  });
  afterEach(() => vi.unstubAllGlobals());
  const load = () => import("./theme");

  it("defaults to system and follows the OS, including live OS changes", async () => {
    osDark = true; const { useTheme } = await load();
    expect(useTheme.getState()).toMatchObject({ pref: "system", mode: "dark" });
    expect(document.documentElement.dataset.theme).toBe("dark");
    osDark = false; listener!();
    expect(useTheme.getState().mode).toBe("light"); expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.documentElement.style["colorScheme"]).toBe("light");
  });
  it("an explicit choice ignores OS changes and persists across reloads", async () => {
    const a = await load(); a.useTheme.getState().setPref("dark");
    expect(store.get(THEME_KEY)).toBe("dark");
    osDark = false; listener!();
    expect(a.useTheme.getState().mode).toBe("dark");
    vi.resetModules(); const b = await load();
    expect(b.useTheme.getState()).toMatchObject({ pref: "dark", mode: "dark" });
  });
  it("cycle goes system → light → dark → system", async () => {
    const { useTheme } = await load(); const seen = [useTheme.getState().pref];
    for (let i = 0; i < 3; i++) { useTheme.getState().cycle(); seen.push(useTheme.getState().pref); }
    expect(seen).toEqual(["system", "light", "dark", "system"]);
  });
  it("survives blocked storage (still switches, does not throw)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal("localStorage", { getItem: (k: string) => { if (k === THEME_KEY) throw new Error("blocked"); return null; }, setItem: () => { throw new Error("blocked"); } });
    const { useTheme } = await load();
    expect(useTheme.getState().pref).toBe("system");
    expect(() => useTheme.getState().setPref("light")).not.toThrow();
    expect(useTheme.getState().mode).toBe("light"); expect(warn).toHaveBeenCalled();
  });
  it("pal() tracks the active mode for canvas code", async () => {
    const { useTheme, pal, PALETTE: P } = await load(); useTheme.getState().setPref("light");
    expect(pal()).toBe(P.light); useTheme.getState().setPref("dark"); expect(pal()).toBe(P.dark);
  });
});

describe("no hard-coded dark surfaces left in canvas code", () => {
  it.each(["FootprintCanvas", "FootprintLayer", "LevelsLayer", "ProfileLayer", "SrOverlay", "LiqOverlay", "LiqHeatmap", "DrawingCanvas"])("%s uses the palette", (f) => {
    const src = components[`../components/${f}.tsx`];
    expect(src).toBeTruthy();
    expect(src).not.toMatch(/"#0b0e11"|"rgba\(11,14,17/);
  });
});
