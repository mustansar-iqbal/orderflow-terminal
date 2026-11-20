import { INDICATOR_BY_ID, unitOf, type IndicatorInstance } from ".";

export interface PaneGroup { id: string; members: IndicatorInstance[] }

/** Split the active list into price-chart indicators and panes. Pane order = order of each pane's first member in the list, so reordering the list reorders panes. */
export function groupPanes(list: readonly IndicatorInstance[], customIds: readonly string[] = []): { main: IndicatorInstance[]; panes: PaneGroup[] } {
  const main: IndicatorInstance[] = [], panes: PaneGroup[] = [], byId = new Map<string, PaneGroup>();
  for (const i of list) {
    if (!INDICATOR_BY_ID[i.id]) continue;
    if (i.pane === "main") { main.push(i); continue; }
    let g = byId.get(i.pane);
    if (!g) { g = { id: i.pane, members: [] }; byId.set(i.pane, g); panes.push(g); }
    g.members.push(i);
  }
  for (const id of customIds) if (!byId.has(id)) panes.push({ id, members: [] }); // user-created empty panes come last until something is dropped in
  return { main, panes };
}

/** Pane height after the user's Settings bounds; max never below min. */
export const clampH = (h: number | undefined, min: number, max: number, fallback: number): number => {
  const lo = Math.min(min, max), hi = Math.max(min, max), v = Number.isFinite(h) ? (h as number) : fallback;
  return Math.round(Math.min(hi, Math.max(lo, v)));
};

/** Move pane `id` one slot up/down: members are regrouped so each pane's indicators stay together. Price-chart indicators keep their relative order. */
export function movePane(list: readonly IndicatorInstance[], id: string, dir: -1 | 1): IndicatorInstance[] {
  const { main, panes } = groupPanes(list), i = panes.findIndex((p) => p.id === id), j = i + dir;
  if (i < 0 || j < 0 || j >= panes.length) return [...list];
  [panes[i], panes[j]] = [panes[j], panes[i]];
  return [...main, ...panes.flatMap((p) => p.members)];
}

/** Move `from` to the position currently held by `to` (drag-and-drop reorder). */
export function reorder(list: readonly IndicatorInstance[], from: string, to: string): IndicatorInstance[] {
  const a = list.findIndex((i) => i.uid === from), b = list.findIndex((i) => i.uid === to);
  if (a < 0 || b < 0 || a === b) return [...list];
  const out = [...list], [x] = out.splice(a, 1);
  out.splice(b, 0, x);
  return out;
}

/** Indicators that may move into pane `id` (or "main"): same scale family as what's already there. */
export const paneAccepts = (list: readonly IndicatorInstance[], id: string, unit: string): boolean => {
  if (id === "main") return unit === "price";
  const m = list.find((i) => i.pane === id);
  return !m || unitOf(m.id) === unit;
};

/** Shrink pane heights so they fit `avail` px without ever dropping below each pane's `min`. Shrinks proportionally to the room above min,
 *  so no pane is clipped unintentionally; if even all-at-min exceeds `avail` the stack scrolls instead (panes are never cut or removed). */
export function fitHeights(h: number[], min: number, avail: number): number[] {
  const total = h.reduce((a, x) => a + x, 0), room = h.reduce((a, x) => a + Math.max(0, x - min), 0), over = total - avail;
  if (over <= 0 || room <= 0) return h;
  const k = Math.min(1, over / room);
  return h.map((x) => Math.round(x - Math.max(0, x - min) * k));
}
