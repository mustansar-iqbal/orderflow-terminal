import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => { (globalThis as { localStorage?: unknown }).localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} }; });
import { chartColors, PALETTE, lwTheme, useChartColors, useTheme } from "./theme";

describe("theme chart helpers", () => {
  it("chartColors / useChartColors resolve against the active mode", () => {
    const expected = chartColors();
    expect(expected.border).toBe(PALETTE[useTheme.getState().mode].border);
    let seen: ReturnType<typeof useChartColors> | undefined;
    renderToString(createElement(() => { seen = useChartColors(); return null; }));
    expect(seen).toEqual(expected);
  });
  it("lwTheme maps colours onto lightweight-charts options", () => {
    const c = { bg: "#111111", grid: "#222222", border: "#333333", axis: "#444444" };
    expect(lwTheme(c)).toEqual({
      layout: { background: { color: "#111111" }, textColor: "#444444" },
      grid: { vertLines: { color: "#222222" }, horzLines: { color: "#222222" } },
      timeScale: { borderColor: "#333333" }, rightPriceScale: { borderColor: "#333333" },
    });
  });
});
