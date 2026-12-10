import { create } from "zustand";
import { getS, useSetting } from "./settings/store";
import { useStore } from "../store";

/** Appearance: "system" follows the OS (default), or force light / dark. Persisted on its own key (not a workspace setting: presets and backups never flip the theme). */
export type ThemePref = "system" | "light" | "dark";
export type Mode = "light" | "dark";
export const THEME_KEY = "of.theme.v1";
export const THEME_PREFS: ThemePref[] = ["system", "light", "dark"];

export const resolveTheme = (pref: ThemePref, systemDark: boolean): Mode => (pref === "system" ? (systemDark ? "dark" : "light") : pref);
export const parsePref = (v: unknown): ThemePref => (v === "light" || v === "dark" ? v : "system");

/** Colours that canvas / lightweight-charts code needs as literals (CSS variables cannot reach a canvas). Tailwind classes use the CSS variables in index.css instead. */
export interface Palette {
  bg: string; grid: string; border: string; axis: string; text: string; textDim: string; textStrong: string; rowAlt: string;
  /** translucent plates behind canvas labels */ label: string; labelStrong: string;
}
export const PALETTE: Record<Mode, Palette> = {
  dark: { bg: "#0b0e11", grid: "#1c2128", border: "#2b3139", axis: "#848e9c", text: "#e6edf3", textDim: "#cbd5e1", textStrong: "#ffffff", rowAlt: "#0e1217", label: "rgba(11,14,17,0.8)", labelStrong: "rgba(11,14,17,0.94)" },
  light: { bg: "#ffffff", grid: "#eceff3", border: "#d5dbe3", axis: "#5b6472", text: "#1f2933", textDim: "#475569", textStrong: "#000000", rowAlt: "#f6f8fa", label: "rgba(255,255,255,0.85)", labelStrong: "rgba(255,255,255,0.95)" },
};

const systemQuery = () => (typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null);
const systemDark = () => systemQuery()?.matches ?? true; // no matchMedia (tests / very old browsers) = the original dark look

const loadPref = (): ThemePref => { try { return parsePref(localStorage.getItem(THEME_KEY)); } catch (e) { console.warn("theme: read failed", e); return "system"; } };
const apply = (mode: Mode) => {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.theme = mode; // index.css swaps its CSS variables on this attribute
  document.documentElement.style.colorScheme = mode; // native controls, scrollbars
};

interface ThemeState { pref: ThemePref; mode: Mode; setPref: (p: ThemePref) => void; cycle: () => void }
export const useTheme = create<ThemeState>((set, get) => {
  const pref = loadPref(), mode = resolveTheme(pref, systemDark());
  apply(mode);
  const commit = (p: ThemePref) => {
    const m = resolveTheme(p, systemDark());
    apply(m); set({ pref: p, mode: m });
    useStore.getState().bump(); // canvas layers repaint with the new palette
  };
  systemQuery()?.addEventListener("change", () => { if (get().pref === "system") commit("system"); });
  return {
    pref, mode,
    setPref: (p) => { try { localStorage.setItem(THEME_KEY, p); } catch (e) { console.warn("theme: persist failed", e); } commit(p); },
    cycle: () => get().setPref(THEME_PREFS[(THEME_PREFS.indexOf(get().pref) + 1) % THEME_PREFS.length]),
  };
});

/** Palette of the active mode, for non-React canvas code. */
export const pal = (): Palette => PALETTE[useTheme.getState().mode];

/** The shipped (dark) values of chart.bg / chart.gridColor. A user who never changed them gets the theme's colour; a deliberate custom colour always wins. */
export const DEFAULT_CHART_BG = "#0b0e11", DEFAULT_CHART_GRID = "#1c2128";
export interface ChartColors { bg: string; grid: string; border: string; axis: string }
export const resolveChart = (mode: Mode, bg: string, grid: string): ChartColors => {
  const p = PALETTE[mode];
  return { bg: bg === DEFAULT_CHART_BG ? p.bg : bg, grid: grid === DEFAULT_CHART_GRID ? p.grid : grid, border: p.border, axis: p.axis };
};
export const useChartColors = (): ChartColors => resolveChart(useTheme((s) => s.mode), useSetting<string>("chart.bg"), useSetting<string>("chart.gridColor"));

/** Non-hook twin of useChartColors for chart construction inside effects. */
export const chartColors = (): ChartColors => resolveChart(useTheme.getState().mode, getS<string>("chart.bg"), getS<string>("chart.gridColor"));
/** Theme-owned slice of lightweight-charts options (apply with applyOptions, or deep-merge into createChart options). */
export const lwTheme = (c: ChartColors) => ({
  layout: { background: { color: c.bg }, textColor: c.axis },
  grid: { vertLines: { color: c.grid }, horzLines: { color: c.grid } },
  timeScale: { borderColor: c.border }, rightPriceScale: { borderColor: c.border },
});
