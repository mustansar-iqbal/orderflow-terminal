import { create } from "zustand";

const KEY = "of.drawer.v1";
export type DrawerTab = "active" | "library" | "templates" | "backups";
/** Indicator drawer prefs: docked (takes its own column, chart narrows) or floating (overlays the chart, chart size untouched); collapsed = slim quick-access rail. */
export interface Drawer { mode: "dock" | "float"; w: number; collapsed: boolean }
export const DRAWER_W = { min: 300, max: 720, def: 380 };
const clampW = (w: unknown) => Math.round(Math.min(DRAWER_W.max, Math.max(DRAWER_W.min, Number.isFinite(w) ? (w as number) : DRAWER_W.def)));
const loadDrawer = (): Drawer => {
  try { const r = JSON.parse(localStorage.getItem(KEY) ?? "{}"); return { mode: r.mode === "dock" ? "dock" : "float", w: clampW(r.w), collapsed: r.collapsed === true }; } catch { return { mode: "float", w: DRAWER_W.def, collapsed: false }; }
};

interface UiState {
  ind: boolean; settings: boolean; settingsQuery: string; drawer: Drawer; tab: DrawerTab; editUid: string | null;
  open: (k: "ind" | "settings", q?: string) => void; close: (k: "ind" | "settings") => void;
  setDrawer: (p: Partial<Drawer>) => void; setTab: (t: DrawerTab) => void;
  /** Open the drawer with this indicator's editor expanded (double-click / context menu → Edit). */
  edit: (uid: string | null) => void;
}
/** Modal visibility shared between header buttons, chart legend and keyboard, plus the indicator drawer's persisted layout. */
export const useUi = create<UiState>((set, get) => ({
  ind: false, settings: false, settingsQuery: "", drawer: loadDrawer(), tab: "active", editUid: null,
  open: (k, q = "") => set(k === "settings" ? { settings: true, settingsQuery: q } : { ind: true }),
  close: (k) => set({ [k]: false }),
  setDrawer: (p) => {
    const drawer = { ...get().drawer, ...p, w: clampW(p.w ?? get().drawer.w) };
    try { localStorage.setItem(KEY, JSON.stringify(drawer)); } catch (e) { console.warn("drawer prefs: persist failed", e); }
    set({ drawer });
  },
  setTab: (tab) => set({ tab }),
  edit: (editUid) => { if (get().drawer.collapsed) get().setDrawer({ collapsed: false }); set({ ind: true, tab: "active", editUid }); },
}));
