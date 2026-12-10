import { useSyncExternalStore } from "react";

/** Time (epoch ms) under the pointer while it hovers a delta/CVD or indicator pane, else null. The pane charts are separate chart instances, so
 *  the main chart cannot draw their crosshair; PriceChart renders one vertical line across every pane from this value. */
let t: number | null = null;
const subs = new Set<() => void>();

export function setHoverLine(ms: number | null): void {
  if (ms === t) return;
  t = ms;
  subs.forEach((f) => f());
}

export const useHoverLine = (): number | null =>
  useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => t);
