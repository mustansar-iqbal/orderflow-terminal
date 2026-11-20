const KEY = "of.backups.v1", MAX = 20;
export interface Backup { id: string; at: number; reason: string; data: Record<string, string> }

const read = (): Backup[] => { try { const r = JSON.parse(localStorage.getItem(KEY) ?? "[]"); return Array.isArray(r) ? r.filter((b) => b && typeof b.id === "string" && b.data && typeof b.data === "object") : []; } catch (e) { console.warn("backups unreadable", e); return []; } };
const write = (l: Backup[]): boolean => {
  for (let keep = l.length; keep > 0; keep--) { // quota: drop the oldest until it fits
    try { localStorage.setItem(KEY, JSON.stringify(l.slice(l.length - keep))); return true; } catch { /* try fewer */ }
  }
  console.warn("backup could not be stored (storage full)"); return false;
};
/** Everything the app persists (indicators, layouts, presets, drawings, settings…) except the backups themselves. */
const keys = (): string[] => Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).filter((k): k is string => !!k && k !== KEY);
const snapshot = (): Record<string, string> => Object.fromEntries(keys().map((k) => [k, localStorage.getItem(k) ?? ""]));

export const listBackups = (): Backup[] => read().slice().reverse(); // newest first

/** Snapshot all saved user data. Call BEFORE any destructive action. Identical-to-newest snapshots are skipped, so repeated calls are cheap. */
export function makeBackup(reason: string): Backup | null {
  const all = read(), data = snapshot(), last = all[all.length - 1];
  if (!Object.keys(data).length || (last && JSON.stringify(last.data) === JSON.stringify(data))) return null;
  const b: Backup = { id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, at: Date.now(), reason, data };
  return write([...all, b].slice(-MAX)) ? b : null;
}

/** Replace all saved data with a backup (after backing up the current state, so a restore is itself undoable). Caller must reload the page. */
export function restoreBackup(id: string): boolean {
  const b = read().find((x) => x.id === id);
  if (!b) return false;
  makeBackup("before restore");
  for (const k of keys()) localStorage.removeItem(k);
  for (const [k, v] of Object.entries(b.data)) localStorage.setItem(k, v);
  return true;
}

export const deleteBackup = (id: string) => void write(read().filter((b) => b.id !== id));
