import { create } from "zustand";

const KEY = "of.indlayout.v1";
/** hidden: pane switched off (its indicators stop computing, stay in the list). custom: user-created panes kept even while empty. */
interface Saved { h: Record<string, number>; collapsed: Record<string, boolean>; hidden: Record<string, boolean>; custom: string[] }

const ID = /^[\w-]{1,48}$/;
const clean = (raw: unknown): Saved => {
  const r = (raw ?? {}) as Partial<Saved>, h: Record<string, number> = {}, collapsed: Record<string, boolean> = {}, hidden: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(r.h ?? {})) if (Number.isFinite(v)) h[k] = v as number;
  for (const [k, v] of Object.entries(r.collapsed ?? {})) if (v === true) collapsed[k] = true;
  for (const [k, v] of Object.entries(r.hidden ?? {})) if (v === true) hidden[k] = true;
  return { h, collapsed, hidden, custom: Array.isArray(r.custom) ? r.custom.filter((x): x is string => typeof x === "string" && ID.test(x)) : [] };
};
const load = (): Saved => { try { return clean(JSON.parse(localStorage.getItem(KEY) ?? "{}")); } catch (e) { console.warn("indicator layout unreadable, using defaults", e); return clean({}); } };

/** Per-pane height (px, clamped at use so Settings min/max changes apply), collapsed/hidden flags and custom panes; persisted so a refresh keeps the arrangement. */
export const useIndLayout = create<Saved & {
  setH: (id: string, h: number) => void; toggle: (id: string) => void; toggleHidden: (id: string) => void; addCustom: (id: string) => void; removeCustom: (id: string) => void;
  reset: () => void; replace: (l: unknown) => void; prune: (keep: Set<string>) => void; snapshot: () => Saved;
}>((set, get) => {
  const put = (s: Saved) => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) { console.warn("indicator layout: persist failed", e); } set(s); };
  const cur = (): Saved => { const { h, collapsed, hidden, custom } = get(); return { h, collapsed, hidden, custom }; };
  const flip = (m: Record<string, boolean>, id: string) => { const n = { ...m }; if (n[id]) delete n[id]; else n[id] = true; return n; };
  const drop = <T,>(o: Record<string, T>, keep: (k: string) => boolean) => Object.fromEntries(Object.entries(o).filter(([k]) => keep(k)));
  return {
    ...load(),
    setH: (id, h) => { if (Number.isFinite(h)) put({ ...cur(), h: { ...get().h, [id]: h } }); },
    toggle: (id) => put({ ...cur(), collapsed: flip(get().collapsed, id) }),
    toggleHidden: (id) => put({ ...cur(), hidden: flip(get().hidden, id) }),
    addCustom: (id) => { if (ID.test(id) && !get().custom.includes(id)) put({ ...cur(), custom: [...get().custom, id] }); },
    removeCustom: (id) => { const c = cur(); put({ h: drop(c.h, (k) => k !== id), collapsed: drop(c.collapsed, (k) => k !== id), hidden: drop(c.hidden, (k) => k !== id), custom: c.custom.filter((x) => x !== id) }); },
    reset: () => put(clean({})),
    replace: (l) => put(clean(l)),
    prune: (keep) => { // drop entries of panes that no longer exist (custom panes live until deleted)
      const c = cur(), ok = (k: string) => keep.has(k) || c.custom.includes(k);
      if ([c.h, c.collapsed, c.hidden].every((m) => Object.keys(m).every(ok))) return;
      put({ ...c, h: drop(c.h, ok), collapsed: drop(c.collapsed, ok), hidden: drop(c.hidden, ok) });
    },
    snapshot: () => structuredClone(cur()),
  };
});
