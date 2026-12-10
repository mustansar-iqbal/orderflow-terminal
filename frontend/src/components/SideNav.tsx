import { Link, ROUTES, type RoutePath } from "../lib/router";

export const NAV_KEY = "nav.collapsed.v1";

/** Collapsed state of the primary sidebar. Storage may be unavailable (private mode / quota): fall back to expanded, never throw. */
export const loadNavCollapsed = (): boolean => {
  try { return localStorage.getItem(NAV_KEY) === "1"; } catch (e) { console.warn("nav: read failed", e); return false; }
};
export const saveNavCollapsed = (v: boolean): void => {
  try { localStorage.setItem(NAV_KEY, v ? "1" : "0"); } catch (e) { console.warn("nav: persist failed", e); }
};

/** Desktop primary navigation. Collapsed = icon-only rail (frees ~136px for the page); labels stay in the DOM (sr-only + title) so every route remains reachable and named. */
export default function SideNav({ route, collapsed, onToggle }: { route: RoutePath | null; collapsed: boolean; onToggle: () => void }) {
  const label = collapsed ? "Expand sidebar" : "Collapse sidebar";
  return (
    <nav aria-label="Primary" className={`hidden md:flex flex-col shrink-0 bg-panel border-r border-line py-1 overflow-y-auto overflow-x-hidden transition-[width] duration-150 ${collapsed ? "w-12" : "w-48"}`}>
      <button aria-expanded={!collapsed} aria-label={label} title={label} onClick={onToggle}
        className={`flex items-center gap-2 px-3 h-8 text-xs text-slate-500 hover:text-strong ${collapsed ? "justify-center" : ""}`}>
        <span aria-hidden className="w-5 text-center shrink-0">{collapsed ? "»" : "«"}</span>{!collapsed && "Collapse"}
      </button>
      {ROUTES.map((r) => (
        <Link key={r.path} to={r.path} title={r.label}
          className={`flex items-center gap-2 px-3 h-9 text-sm ${collapsed ? "justify-center" : ""} ${r.path === route ? "text-accent bg-line/50 border-l-2 border-accent" : "text-slate-400 hover:text-strong hover:bg-line/30 border-l-2 border-transparent"}`}>
          <span aria-hidden className="w-5 text-center shrink-0">{r.icon}</span><span className={collapsed ? "sr-only" : "truncate"}>{r.label}</span>
        </Link>
      ))}
    </nav>
  );
}
