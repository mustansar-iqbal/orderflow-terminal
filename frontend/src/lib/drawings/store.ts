import { create } from "zustand";
import { makeBackup } from "../backup";
import { DEFAULT_POS, DEFAULT_STYLE, FIB_DEFAULTS, SCOPE_ALL, mkLevels, type Drawing, type Pt, type Style } from "./tools";

const LS_KEY = "of.drawings.v1";
const HISTORY_MAX = 100;

/** Persisted shape: symbol -> set name -> drawings. Sets let users keep several named analyses per symbol. */
export interface DrawingDb { active: Record<string, string>; sets: Record<string, Record<string, Drawing[]>> }

export const DEFAULT_SET = "Default";
const EMPTY: Drawing[] = [];

const load = (): DrawingDb => {
  if (typeof localStorage === "undefined") return { active: {}, sets: {} };
  try {
    const raw = JSON.parse(localStorage.getItem(LS_KEY) ?? "null");
    if (raw && typeof raw === "object" && raw.sets && raw.active) return raw as DrawingDb;
  } catch (e) { console.warn("drawings: corrupt storage ignored", e); }
  return { active: {}, sets: {} };
};
const save = (db: DrawingDb) => {
  try { localStorage.setItem(LS_KEY, JSON.stringify(db)); } catch (e) { console.warn("drawings: persist failed", e); }
};

export const newId = () => `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export function makeDrawing(tool: string, pts: Pt[], interval: string, style: Partial<Style> = {}, scopeAll = true): Drawing {
  const d: Drawing = { id: newId(), tool, pts, style: { ...DEFAULT_STYLE, ...style }, locked: false, hidden: false, tf: scopeAll ? SCOPE_ALL : interval };
  if (FIB_DEFAULTS[tool]) d.fib = mkLevels(FIB_DEFAULTS[tool]);
  if (tool === "longpos" || tool === "shortpos") d.pos = { ...DEFAULT_POS };
  return d;
}

/** Drawings visible for the given interval (a drawing scoped to "*" shows everywhere). */
export const visibleFor = (list: Drawing[], interval: string) => list.filter((d) => d.tf === SCOPE_ALL || d.tf === interval);

interface DrawState {
  db: DrawingDb; symbol: string;
  selected: string[]; hideAll: boolean; lockAll: boolean;
  past: Drawing[][]; future: Drawing[][]; clipboard: Drawing[];
  list: () => Drawing[]; setName: () => string; setNames: () => string[];
  setSymbol: (s: string) => void;
  /** Replace the list as one undoable step. */
  commit: (next: Drawing[]) => void;
  /** Live edit without history while dragging: call snapshot() on mouse-down, live() on move, endDrag() on release (one undo step). */
  live: (next: Drawing[]) => void; snapshot: () => void; endDrag: () => void;
  add: (d: Drawing) => void; patch: (id: string, p: Partial<Drawing>, undoable?: boolean) => void;
  remove: (ids: string[]) => void; clear: () => void;
  select: (ids: string[], additive?: boolean) => void;
  undo: () => void; redo: () => void;
  copy: () => void; paste: (offsetMs: number, offsetPrice: number) => void; duplicate: (offsetMs: number, offsetPrice: number) => void;
  bringToFront: () => void; sendToBack: () => void;
  switchSet: (name: string) => void; createSet: (name: string) => void; deleteSet: (name: string) => void; renameSet: (name: string) => void;
  exportJson: () => string; importJson: (json: string) => { ok: boolean; error?: string; count?: number };
  toggleHideAll: () => void; toggleLockAll: () => void;
}

export const useDrawings = create<DrawState>((set, get) => {
  const cur = (s = get()) => s.db.sets[s.symbol]?.[s.db.active[s.symbol] ?? DEFAULT_SET] ?? EMPTY;
  const write = (list: Drawing[], pushHistory: boolean) => {
    const s = get(), name = s.db.active[s.symbol] ?? DEFAULT_SET;
    const db: DrawingDb = { active: { ...s.db.active, [s.symbol]: name }, sets: { ...s.db.sets, [s.symbol]: { ...s.db.sets[s.symbol], [name]: list } } };
    save(db);
    set({ db, past: pushHistory ? [...s.past, cur(s)].slice(-HISTORY_MAX) : s.past, future: pushHistory ? [] : s.future });
  };
  let pending: Drawing[] | null = null;
  return {
    db: load(), symbol: "", selected: [], hideAll: false, lockAll: false, past: [], future: [], clipboard: [],
    list: () => cur(), setName: () => get().db.active[get().symbol] ?? DEFAULT_SET,
    setNames: () => { const s = get(); return Array.from(new Set([DEFAULT_SET, ...Object.keys(s.db.sets[s.symbol] ?? {})])); },
    setSymbol: (symbol) => set({ symbol, selected: [], past: [], future: [] }), // history is per symbol so undo never touches another symbol
    commit: (next) => write(next, true),
    snapshot: () => { pending = cur(); },
    endDrag: () => {
      const before = pending, now = cur(); pending = null;
      if (!before || before === now || JSON.stringify(before) === JSON.stringify(now)) return;
      const s = get(); save(s.db); set({ past: [...s.past, before].slice(-HISTORY_MAX), future: [] });
    },
    live: (next) => {
      const s = get(), name = s.db.active[s.symbol] ?? DEFAULT_SET;
      set({ db: { ...s.db, sets: { ...s.db.sets, [s.symbol]: { ...s.db.sets[s.symbol], [name]: next } } } });
    },
    add: (d) => { get().commit([...cur(), d]); set({ selected: [d.id] }); },
    patch: (id, p, undoable = true) => {
      const next = cur().map((d) => (d.id === id ? { ...d, ...p } : d));
      if (undoable) get().commit(next); else write(next, false);
    },
    remove: (ids) => { if (!ids.length) return; const locked = new Set(cur().filter((d) => d.locked).map((d) => d.id)); const del = ids.filter((i) => !locked.has(i)); if (!del.length) return; get().commit(cur().filter((d) => !del.includes(d.id))); set({ selected: get().selected.filter((i) => !del.includes(i)) }); },
    clear: () => { if (cur().length) { makeBackup("before removing all drawings"); get().commit([]); } set({ selected: [] }); },
    select: (ids, additive) => set((s) => ({ selected: additive ? Array.from(new Set([...s.selected, ...ids])) : ids })),
    undo: () => { const s = get(); const prev = s.past[s.past.length - 1]; if (!prev) return; const now = cur(s); write(prev, false); set({ past: s.past.slice(0, -1), future: [now, ...s.future], selected: [] }); },
    redo: () => { const s = get(); const nxt = s.future[0]; if (!nxt) return; const now = cur(s); write(nxt, false); set({ past: [...s.past, now], future: s.future.slice(1), selected: [] }); },
    copy: () => { const s = get(); set({ clipboard: cur(s).filter((d) => s.selected.includes(d.id)).map((d) => structuredClone(d)) }); },
    paste: (dt, dp) => {
      const c = get().clipboard; if (!c.length) return;
      const fresh = c.map((d) => ({ ...structuredClone(d), id: newId(), locked: false, pts: d.pts.map((p) => ({ t: p.t + dt, p: p.p + dp })) }));
      get().commit([...cur(), ...fresh]); set({ selected: fresh.map((d) => d.id) });
    },
    duplicate: (dt, dp) => { get().copy(); get().paste(dt, dp); },
    bringToFront: () => { const sel = new Set(get().selected), l = cur(); get().commit([...l.filter((d) => !sel.has(d.id)), ...l.filter((d) => sel.has(d.id))]); },
    sendToBack: () => { const sel = new Set(get().selected), l = cur(); get().commit([...l.filter((d) => sel.has(d.id)), ...l.filter((d) => !sel.has(d.id))]); },
    switchSet: (name) => { const s = get(); const db = { ...s.db, active: { ...s.db.active, [s.symbol]: name } }; save(db); set({ db, selected: [], past: [], future: [] }); },
    createSet: (name) => {
      const n = name.trim(), s = get(); if (!n || s.db.sets[s.symbol]?.[n]) return;
      const db: DrawingDb = { active: { ...s.db.active, [s.symbol]: n }, sets: { ...s.db.sets, [s.symbol]: { ...s.db.sets[s.symbol], [n]: [] } } };
      save(db); set({ db, selected: [], past: [], future: [] });
    },
    deleteSet: (name) => {
      makeBackup(`before deleting drawing set "${name}"`);
      const s = get(), sets = { ...s.db.sets[s.symbol] }; delete sets[name];
      const db: DrawingDb = { active: { ...s.db.active, [s.symbol]: DEFAULT_SET }, sets: { ...s.db.sets, [s.symbol]: sets } };
      save(db); set({ db, selected: [], past: [], future: [] });
    },
    renameSet: (name) => {
      const n = name.trim(), s = get(), old = s.db.active[s.symbol] ?? DEFAULT_SET;
      if (!n || n === old || s.db.sets[s.symbol]?.[n]) return;
      const sets = { ...s.db.sets[s.symbol], [n]: s.db.sets[s.symbol]?.[old] ?? [] }; delete sets[old];
      const db: DrawingDb = { active: { ...s.db.active, [s.symbol]: n }, sets: { ...s.db.sets, [s.symbol]: sets } };
      save(db); set({ db });
    },
    exportJson: () => { const s = get(); return JSON.stringify({ kind: "of-drawings", v: 1, symbol: s.symbol, set: s.setName(), drawings: cur(s) }, null, 2); },
    importJson: (json) => {
      try {
        const o = JSON.parse(json);
        if (o?.kind !== "of-drawings" || !Array.isArray(o.drawings)) return { ok: false, error: "not a drawings export" };
        const ok = (d: Drawing) => d && typeof d.tool === "string" && Array.isArray(d.pts) && d.pts.every((p: Pt) => Number.isFinite(p?.t) && Number.isFinite(p?.p)) && d.style;
        const good = (o.drawings as Drawing[]).filter(ok).map((d) => ({ ...d, id: newId() }));
        if (!good.length) return { ok: false, error: "no valid drawings in file" };
        get().commit([...cur(), ...good]);
        return { ok: true, count: good.length };
      } catch (e) { return { ok: false, error: e instanceof Error ? e.message : "invalid JSON" }; }
    },
    toggleHideAll: () => set((s) => ({ hideAll: !s.hideAll })),
    toggleLockAll: () => set((s) => ({ lockAll: !s.lockAll })),
  };
});
