import { create } from "zustand";
import { makeBackup } from "../backup";
import { INDICATOR_BY_ID, defaultPane, newInstance, normalizeInstance, ownPane, sanitizeParams, unitOf, type IndicatorInstance } from ".";
import { useIndLayout } from "./layout";
import { movePane, reorder } from "./panes";

const KEY = "of.indicators.v1";

/** Normalise a list from any untrusted source (localStorage, import, preset, template): unknown indicators dropped, params re-validated, uids unique. */
const clean = (raw: unknown): IndicatorInstance[] => {
  const seen = new Set<string>();
  return (Array.isArray(raw) ? raw : []).flatMap((r) => {
    const i = normalizeInstance(r);
    if (!i) return [];
    if (seen.has(i.uid)) i.uid = newInstance(i.id).uid;
    seen.add(i.uid);
    return [i];
  }).map((i, _, all) => { // a pane holds one scale family: a misfit (stale storage, bad import) gets its own pane instead of a meaningless shared axis
    const first = all.find((o) => o.pane === i.pane);
    return first && first !== i && unitOf(first.id) !== unitOf(i.id) ? { ...i, pane: ownPane(i.uid) } : i;
  });
};
const load = (): IndicatorInstance[] => { try { return clean(JSON.parse(localStorage.getItem(KEY) ?? "[]")); } catch (e) { console.warn("indicators: saved list unreadable, starting empty", e); return []; } };

interface IndState {
  list: IndicatorInstance[]; templates: Record<string, IndicatorInstance[]>;
  add: (id: string) => void; remove: (uid: string) => void; patch: (uid: string, p: Partial<IndicatorInstance>) => void;
  setParam: (uid: string, key: string, v: number) => void; replaceAll: (l: IndicatorInstance[]) => void;
  duplicate: (uid: string) => void; reorder: (from: string, to: string) => void; setPane: (uid: string, pane: string) => void;
  movePane: (pane: string, dir: -1 | 1) => void; resetLayout: () => void;
  addPane: () => string; deletePane: (id: string) => void;
  saveTemplate: (name: string, uid?: string) => void; loadTemplate: (name: string, append?: boolean) => void; deleteTemplate: (name: string) => void;
}
const persist = (list: IndicatorInstance[], templates?: Record<string, IndicatorInstance[]>) => {
  try { localStorage.setItem(KEY, JSON.stringify(list)); if (templates) localStorage.setItem(`${KEY}.tpl`, JSON.stringify(templates)); } catch (e) { console.warn("indicators: persist failed", e); }
};
const loadTpl = (): Record<string, IndicatorInstance[]> => { try { return Object.fromEntries(Object.entries(JSON.parse(localStorage.getItem(`${KEY}.tpl`) ?? "{}") as Record<string, unknown>).map(([n, l]) => [n, clean(l)])); } catch (e) { console.warn("indicators: saved templates unreadable", e); return {}; } };

export const useIndicators = create<IndState>((set, get) => {
  const upd = (raw: IndicatorInstance[]) => { const list = clean(raw); persist(list); set({ list }); useIndLayout.getState().prune(new Set(list.map((i) => i.pane))); };
  return {
    list: load(), templates: loadTpl(),
    add: (id) => upd([...get().list, newInstance(id)]),
    remove: (uid) => upd(get().list.filter((i) => i.uid !== uid)),
    patch: (uid, p) => upd(get().list.map((i) => (i.uid === uid ? { ...i, ...p } : i))),
    setParam: (uid, key, v) => upd(get().list.map((i) => (i.uid === uid ? { ...i, params: sanitizeParams(INDICATOR_BY_ID[i.id], { ...i.params, [key]: v }) } : i))),
    replaceAll: (l) => { makeBackup("before indicator list replaced"); upd(l); },
    duplicate: (uid) => { const l = get().list, k = l.findIndex((i) => i.uid === uid); if (k < 0) return; const c = structuredClone(l[k]); c.uid = newInstance(c.id).uid; upd([...l.slice(0, k + 1), c, ...l.slice(k + 1)]); },
    reorder: (from, to) => upd(reorder(get().list, from, to)),
    /** `"new"` = a fresh pane of its own. An incompatible target is corrected by clean(), never shared. */
    setPane: (uid, pane) => upd(get().list.map((i) => (i.uid === uid ? { ...i, pane: pane === "new" ? ownPane(`${i.uid}-${Math.random().toString(36).slice(2, 5)}`) : pane } : i))),
    movePane: (pane, dir) => upd(movePane(get().list, pane, dir)),
    /** Back to defaults (price-scale indicators on the chart, the rest one pane each) and default sizes. Indicators are never removed or hidden. */
    resetLayout: () => { makeBackup("before layout reset"); useIndLayout.getState().reset(); upd(get().list.map((i) => ({ ...i, pane: defaultPane(i.id, i.uid) }))); },
    /** Empty custom pane the user can drop indicators into; survives refresh until deleted. */
    addPane: () => { const id = `c-${Math.random().toString(36).slice(2, 7)}`; useIndLayout.getState().addCustom(id); return id; },
    /** Members fall back to their default placement; nothing is removed from the chart list. */
    deletePane: (id) => { useIndLayout.getState().removeCustom(id); upd(get().list.map((i) => (i.pane === id ? { ...i, pane: defaultPane(i.id, i.uid) } : i))); },
    /** With `uid`: a single-indicator template (params, colours, style). */
    saveTemplate: (name, uid) => { const n = name.trim(); const src = uid ? get().list.filter((i) => i.uid === uid) : get().list; if (!n || !src.length) return; const templates = { ...get().templates, [n]: structuredClone(src) }; persist(get().list, templates); set({ templates }); },
    /** `append`: add the template's indicators to the current list (own panes, nothing else touched) instead of replacing it. */
    loadTemplate: (name, append) => { const t = get().templates[name]; if (!t) return; if (!append) makeBackup(`before applying template "${name}"`); const fresh = t.map((i) => { const u = newInstance(i.id).uid; return { ...structuredClone(i), uid: u, pane: append ? defaultPane(i.id, u) : i.pane }; }); upd(append ? [...get().list, ...fresh] : fresh); },
    deleteTemplate: (name) => { makeBackup(`before deleting template "${name}"`); const templates = { ...get().templates }; delete templates[name]; persist(get().list, templates); set({ templates }); },
  };
});
