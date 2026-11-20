import { useCallback, useEffect, useRef, useState } from "react";

const KEY = "layout.v1";
export interface Layout { sidebar: number; bottom: number; chart: number; showBook: boolean; showBottom: boolean }
export const DEFAULT_LAYOUT: Layout = { sidebar: 300, bottom: 220, chart: 360, showBook: true, showBottom: true };

const load = (): Layout => {
  try { return { ...DEFAULT_LAYOUT, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") }; } catch { return DEFAULT_LAYOUT; }
};

/** Persisted panel sizes (px). Saved on every change so the layout survives reloads. */
export function useLayout() {
  const [layout, setLayout] = useState<Layout>(load);
  useEffect(() => localStorage.setItem(KEY, JSON.stringify(layout)), [layout]);
  const patch = useCallback((p: Partial<Layout>) => setLayout((l) => ({ ...l, ...p })), []);
  return { layout, patch, reset: () => setLayout(DEFAULT_LAYOUT) };
}

/** Drag handle. `dir` = how pointer movement maps to size: +1 grows with +delta, -1 grows with -delta.
 *  Feedback: wider invisible hit area, accent highlight + grip on hover/focus, a live size badge and a locked resize cursor while dragging. Arrow keys nudge it (Shift = ×5). */
export function Splitter({ axis, value, onChange, min, max, dir, reset }: {
  axis: "x" | "y"; value: number; onChange: (v: number) => void; min: number; max: number; dir: 1 | -1; reset: number;
}) {
  const start = useRef<{ p: number; v: number } | null>(null), [on, setOn] = useState(false), x = axis === "x";
  const set = (v: number) => onChange(Math.round(Math.max(min, Math.min(max, v))));
  useEffect(() => { // keep the resize cursor (and no text selection) even when the pointer leaves the thin handle
    if (!on) return;
    const b = document.body, prev = [b.style.cursor, b.style.userSelect];
    b.style.cursor = x ? "col-resize" : "row-resize"; b.style.userSelect = "none";
    return () => { b.style.cursor = prev[0]; b.style.userSelect = prev[1]; };
  }, [on, x]);
  const end = () => { start.current = null; setOn(false); };
  return (
    <div role="separator" aria-orientation={x ? "vertical" : "horizontal"} aria-label={`Resize ${x ? "width" : "height"}`} aria-valuenow={value} aria-valuemin={min} aria-valuemax={max} tabIndex={0} data-dragging={on || undefined}
      title="Drag to resize · double-click to reset · arrow keys nudge"
      className={`group relative shrink-0 touch-none select-none outline-none transition-colors ${x ? "w-1.5 cursor-col-resize" : "h-1.5 cursor-row-resize"} ${on ? "bg-accent" : "bg-line/70 hover:bg-accent/60 focus-visible:bg-accent/60"}`}
      onPointerDown={(e) => { if (e.button !== 0) return; e.currentTarget.setPointerCapture(e.pointerId); start.current = { p: x ? e.clientX : e.clientY, v: value }; setOn(true); }}
      onPointerMove={(e) => { if (!start.current) return; if (e.buttons === 0) return end(); set(start.current.v + dir * ((x ? e.clientX : e.clientY) - start.current.p)); }}
      onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
      onKeyDown={(e) => {
        const step = (e.shiftKey ? 50 : 10) * dir, k = x ? { ArrowRight: step, ArrowLeft: -step } : { ArrowDown: step, ArrowUp: -step };
        const d = (k as Record<string, number | undefined>)[e.key]; if (d !== undefined) { e.preventDefault(); set(value + d); }
      }}
      onDoubleClick={() => onChange(reset)}>
      <span aria-hidden className={`absolute pointer-events-none ${x ? "-inset-x-1 inset-y-0" : "-inset-y-1 inset-x-0"}`} />
      <span aria-hidden className={`absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded bg-slate-200/80 pointer-events-none transition-opacity ${x ? "w-0.5 h-8" : "h-0.5 w-8"} ${on ? "opacity-100" : "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100"}`} />
      {on && <span className={`absolute z-50 pointer-events-none rounded bg-accent px-1 text-[10px] font-semibold text-black tabular-nums ${x ? "right-2 top-2" : "left-2 -top-5"}`}>{value}px</span>}
    </div>
  );
}
