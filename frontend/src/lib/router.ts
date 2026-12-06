/** Minimal History-API router (no dependency). The terminal workspace that used to live at "/" is now "/market". */
import { createElement, useSyncExternalStore, type MouseEvent, type ReactNode } from "react";

export const ROUTES = [
  { path: "/", label: "Dashboard", icon: "▦" }, { path: "/market", label: "Market Analysis", icon: "◧" }, { path: "/orderflow", label: "Orderflow / Footprint", icon: "▤" },
  { path: "/orderbook", label: "Order Book", icon: "≣" }, { path: "/liquidations", label: "Liquidations", icon: "✹" }, { path: "/ai-intelligence", label: "AI Intelligence", icon: "◈" },
  { path: "/workflow", label: "Agent Workflow", icon: "⇉" }, { path: "/history", label: "Analysis History", icon: "☰" }, { path: "/backtesting", label: "Backtesting", icon: "↺" }, { path: "/strategy-lab", label: "Strategy Lab", icon: "ƒ" },
  { path: "/settings", label: "Settings", icon: "⚙" },
] as const;
export type RoutePath = (typeof ROUTES)[number]["path"];

/** Normalises a location pathname to a known route, or null (trailing slash tolerated). */
export const matchRoute = (pathname: string): RoutePath | null => {
  const p = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return ROUTES.find((r) => r.path === p)?.path ?? null;
};

const subscribe = (cb: () => void) => { addEventListener("popstate", cb); return () => removeEventListener("popstate", cb); };
export const usePathname = (): string => useSyncExternalStore(subscribe, () => location.pathname, () => "/");
export function navigate(path: string): void {
  if (path === location.pathname) return;
  history.pushState(null, "", path);
  dispatchEvent(new PopStateEvent("popstate"));
}

/** Real <a href> (middle-click / new tab work); a plain left click navigates without a page reload. */
export function Link({ to, className, children, title }: { to: string; className?: string; children: ReactNode; title?: string }) {
  const click = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault(); navigate(to);
  };
  return createElement("a", { href: to, onClick: click, className, title }, children);
}
