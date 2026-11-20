import { create } from "zustand";
import { makeBackup } from "../backup";
import { canOverlay, newInstance, ownPane, type IndicatorInstance } from "../indicators";
import { useIndLayout } from "../indicators/layout";
import { useIndicators } from "../indicators/store";
import { useStore } from "../../store";
import { DEFS, DEF_BY_KEY, type Cat, type Def, type V } from "./defs";

const KEY = "of.settings.v1";
export interface Preset { values: Record<string, V>; indIds?: string[]; inds?: IndicatorInstance[]; paneLayout?: unknown; builtin?: boolean }

/** Keys a built-in preset controls. Everything else (colours, thresholds…) is the user's and is never touched by a preset. */
const MANAGED = { "ws.showBook": true, "ws.showBottom": true, "ws.view": "chart", "ws.tab": "large", "sr.zones": true, "sr.walls": true, "sr.trades": false,
  "liq.markers": true, "liq.large": true, "liq.zones": false, "liq.clusters": true, "cvd.show": true, "draw.toolbar": true, "chart.volume": true,
  "ws.rightMode": "book", "vp.visible": false, "vp.session": false, "vp.composite": false, "vp.developing": false, "vp.fixed": false, "vp.hvn": false, "vp.lvn": false,
  "lv.pd": false, "lv.pw": false, "lv.sess": false, "lv.ib": false, "lv.or": false, "of.stackedMarks": false, "of.deltaMode": "delta" } as Record<string, V>;
/** indIds entries may be "id" or "id@group": indicators with the same group share a pane (only when their scales are compatible). */
const P = (o: Record<string, V>, indIds: string[] = []): Preset => ({ values: { ...MANAGED, ...o }, indIds, builtin: true });
export const BUILTIN_PRESETS: Record<string, Preset> = {
  "Clean Chart": P({ "ws.showBook": false, "ws.showBottom": false, "sr.zones": false, "sr.walls": false, "liq.markers": false, "liq.large": false, "liq.clusters": false, "cvd.show": false }),
  "Multi-Indicator Analysis": P({ "ws.showBook": false, "ws.showBottom": false, "cvd.show": false, "sr.zones": false, "sr.walls": false, "liq.markers": false, "liq.large": false, "liq.clusters": false },
    ["ema", "sma", "bb", "vwap", "supertrend", "rsi@osc", "stoch@osc", "macd", "volume", "obv", "atr"]),
  Scalping: P({ "ws.tab": "large", "sr.zones": false, "sr.trades": true, "liq.clusters": false }, ["vwap", "ema"]),
  "Order Flow": P({ "ws.view": "split", "ws.tab": "large", "sr.trades": true, "sr.zones": false }, ["delta", "cvdk"]),
  "Footprint Analysis": P({ "ws.view": "footprint", "ws.tab": "of", "sr.trades": true, "sr.zones": false, "liq.clusters": false, "of.stackedMarks": true, "vp.visible": true }, ["delta"]),
  "Auction Market Theory": P({ "ws.view": "footprint", "ws.rightMode": "both", "ws.tab": "of", "sr.zones": false, "liq.markers": false, "liq.large": false, "liq.clusters": false,
    "vp.visible": true, "vp.session": true, "vp.developing": true, "vp.hvn": true, "vp.lvn": true, "lv.pd": true, "lv.sess": true, "lv.ib": true, "lv.or": true }, ["vwap"]),
  "Liquidity Analysis": P({ "ws.tab": "sr", "sr.trades": true, "liq.markers": false, "liq.large": false, "liq.clusters": false }),
  "Liquidation Analysis": P({ "ws.showBook": false, "ws.tab": "liq", "sr.zones": false, "sr.walls": false, "liq.zones": true }),
  "Technical Analysis": P({ "ws.showBook": false, "ws.showBottom": false, "sr.zones": false, "sr.walls": false, "liq.markers": false, "liq.large": false, "liq.clusters": false, "cvd.show": false }, ["ema", "sma", "rsi", "macd", "bb"]),
  "Full Dashboard": P({ "ws.tab": "sr", "sr.trades": true, "liq.zones": true }, ["ema", "rsi"]),
};

/** Coerce + validate a value against its definition; returns undefined if unusable. */
export function coerce(def: Def, v: unknown): V | undefined {
  switch (def.type) {
    case "bool": return typeof v === "boolean" ? v : undefined;
    case "num": case "range": { const x = Number(v); return Number.isFinite(x) ? Math.min(def.max ?? Infinity, Math.max(def.min ?? -Infinity, x)) : undefined; }
    case "color": return typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v : undefined;
    case "select": { const o = def.options?.find((o) => String(o.v) === String(v)); return o ? o.v : undefined; }
    case "multi": return Array.isArray(v) ? v.filter((x) => def.options?.some((o) => o.v === x)) as string[] : undefined;
  }
}

interface SState {
  values: Record<string, V>; presets: Record<string, Preset>; activePreset: string;
  set: (key: string, v: unknown) => void; resetCat: (cat: Cat) => void; resetAll: () => void;
  exportJson: () => string; importJson: (json: string) => { ok: boolean; error?: string };
  applyPreset: (name: string) => void; savePreset: (name: string) => void; deletePreset: (name: string) => void; resetPreset: (name: string) => void;
}

const loadRaw = (): Partial<Pick<SState, "values" | "presets" | "activePreset">> => { try { return JSON.parse(localStorage.getItem(KEY) ?? "{}"); } catch { return {}; } };
const init = loadRaw();
/** Only valid, known keys survive a load: stale or tampered storage cannot inject unknown behaviour. */
const clean = (vals: Record<string, unknown> | undefined) => {
  const out: Record<string, V> = {};
  for (const [k, v] of Object.entries(vals ?? {})) { const d = DEF_BY_KEY[k]; const c = d && coerce(d, v); if (c !== undefined) out[k] = c; }
  return out;
};

export const getS = <T extends V = V>(key: string): T => {
  const d = DEF_BY_KEY[key];
  if (!d) throw new Error(`unknown setting ${key}`);
  return (d.get ? d.get() : useSettings.getState().values[key] ?? d.def) as T;
};
const write = (d: Def, v: V) => { if (d.set) d.set(v); else useSettings.setState((s) => ({ values: { ...s.values, [d.key]: v } })); };
export const snapshot = (): Record<string, V> => Object.fromEntries(DEFS.map((d) => [d.key, getS(d.key)]));

export const useSettings = create<SState>((set, get) => {
  const save = () => { const { values, presets, activePreset } = get(); try { localStorage.setItem(KEY, JSON.stringify({ values, presets, activePreset })); } catch (e) { console.warn("settings: persist failed", e); } };
  const applyValues = (vals: Record<string, V>) => { for (const [k, v] of Object.entries(vals)) { const d = DEF_BY_KEY[k]; const c = d && coerce(d, v); if (d && c !== undefined) write(d, c); } };
  return {
    values: clean(init.values), presets: init.presets && typeof init.presets === "object" ? init.presets : {}, activePreset: init.activePreset ?? "",
    set: (key, v) => { const d = DEF_BY_KEY[key], c = d && coerce(d, v); if (!d || c === undefined) return; write(d, c); save(); },
    resetCat: (cat) => { applyValues(Object.fromEntries(DEFS.filter((d) => d.cat === cat).map((d) => [d.key, d.def]))); save(); },
    resetAll: () => { makeBackup("before reset all settings"); applyValues(Object.fromEntries(DEFS.map((d) => [d.key, d.def]))); set({ activePreset: "" }); save(); },
    exportJson: () => JSON.stringify({ kind: "of-settings", v: 1, values: snapshot(), indicators: useIndicators.getState().list, presets: get().presets }, null, 2),
    importJson: (json) => {
      try {
        const o = JSON.parse(json); if (o?.kind !== "of-settings") return { ok: false, error: "not a settings export" };
        makeBackup("before settings import");
        applyValues(clean(o.values)); if (Array.isArray(o.indicators)) useIndicators.getState().replaceAll(o.indicators);
        if (o.presets && typeof o.presets === "object") set({ presets: { ...get().presets, ...o.presets } });
        save(); return { ok: true };
      } catch (e) { return { ok: false, error: e instanceof Error ? e.message : "invalid JSON" }; }
    },
    applyPreset: (name) => {
      const p = get().presets[name] ?? BUILTIN_PRESETS[name]; if (!p) return;
      makeBackup(`before preset "${name}"`); // a preset replaces the whole indicator list and layout
      applyValues(p.values);
      if (p.inds) useIndicators.getState().replaceAll(p.inds.map((i) => ({ ...structuredClone(i), uid: newInstance(i.id).uid })));
      else if (p.indIds) useIndicators.getState().replaceAll(p.indIds.map((spec) => { const [id, group] = spec.split("@"), i = newInstance(id); return group && !canOverlay(id) ? { ...i, pane: ownPane(group) } : i; }));
      useIndLayout.getState().replace(p.paneLayout); // preset without a saved layout => default sizes
      set({ activePreset: name }); save();
    },
    /** Saves the CURRENT workspace under `name`; saving over a built-in name creates an editable override. */
    savePreset: (name) => { const n = name.trim(); if (!n) return; makeBackup(`before saving preset "${n}"`); set({ presets: { ...get().presets, [n]: { values: snapshot(), inds: structuredClone(useIndicators.getState().list), paneLayout: useIndLayout.getState().snapshot() } }, activePreset: n }); save(); },
    deletePreset: (name) => { makeBackup(`before deleting preset "${name}"`); const presets = { ...get().presets }; delete presets[name]; set({ presets, activePreset: get().activePreset === name ? "" : get().activePreset }); save(); },
    resetPreset: (name) => { get().deletePreset(name); },
  };
});

/** React hook: re-renders when the setting (or the bridged store it mirrors) changes. */
export function useSetting<T extends V = V>(key: string): T {
  const d = DEF_BY_KEY[key];
  const own = useSettings((s) => s.values[key]);
  const bridged = useStore(() => (d.get ? d.get() : undefined));
  return (d.get ? bridged : own ?? d.def) as T;
}
export const allPresetNames = (presets: Record<string, Preset>) => Array.from(new Set([...Object.keys(BUILTIN_PRESETS), ...Object.keys(presets)]));
