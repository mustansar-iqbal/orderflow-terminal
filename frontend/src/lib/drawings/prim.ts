import type { Kline } from "../../store";
import { distSeg, inPoly, type XY } from "./math";
import type { Dash } from "./tools";

/** Screen-space mapping supplied by the chart layer. All conversions go through market coordinates. */
export interface Scale { x: (t: number) => number; y: (p: number) => number; W: number; H: number; interval: number; kl: readonly Kline[]; fmt: (p: number) => string }

interface Base { c?: string; w?: number; dash?: Dash; fill?: string; fa?: number; al?: number }
export type Prim = Base & (
  | { k: "seg"; a: XY; b: XY; arrow?: boolean }
  | { k: "poly"; pts: XY[]; close?: boolean }
  | { k: "ell"; cx: number; cy: number; rx: number; ry: number }
  | { k: "arc"; cx: number; cy: number; r: number; a0: number; a1: number }
  | { k: "txt"; x: number; y: number; text: string; anchor?: "l" | "c" | "r"; size?: number; bg?: string; tc?: string }
  | { k: "mark"; x: number; y: number; kind: "up" | "down" | "flag" }
);

/** Rough text box used for hit-testing and background drawing (canvas measureText is unavailable in pure code). */
export function textBox(p: Extract<Prim, { k: "txt" }>) {
  const size = p.size ?? 12, lines = p.text.split("\n");
  const w = Math.max(...lines.map((l) => l.length)) * size * 0.6 + 8, h = lines.length * (size + 3) + 4;
  const x = p.anchor === "r" ? p.x - w : p.anchor === "c" ? p.x - w / 2 : p.x;
  return { x, y: p.y - h / 2, w, h };
}

/** Does (x,y) touch this primitive? Filled shapes are hit inside; strokes within `tol` px. */
export function hitPrim(p: Prim, x: number, y: number, tol: number): boolean {
  const pt = { x, y };
  switch (p.k) {
    case "seg": return distSeg(pt, p.a, p.b) <= tol;
    case "poly": {
      if (p.fill && p.close !== false && p.pts.length > 2 && inPoly(pt, p.pts)) return true;
      const w = Math.max(tol, (p.w ?? 0) / 2);
      for (let i = 0; i < p.pts.length - 1; i++) if (distSeg(pt, p.pts[i], p.pts[i + 1]) <= w) return true;
      return p.close !== false && p.pts.length > 2 && distSeg(pt, p.pts[p.pts.length - 1], p.pts[0]) <= w;
    }
    case "ell": {
      if (p.rx < 1 || p.ry < 1) return false;
      const n = Math.hypot((x - p.cx) / p.rx, (y - p.cy) / p.ry);
      return p.fill ? n <= 1 + tol / Math.min(p.rx, p.ry) : Math.abs(n - 1) <= tol / Math.min(p.rx, p.ry);
    }
    case "arc": {
      if (Math.abs(Math.hypot(x - p.cx, y - p.cy) - p.r) > tol) return false;
      const ang = Math.atan2(y - p.cy, x - p.cx), TAU = Math.PI * 2, d = ((ang - p.a0) % TAU + TAU) % TAU;
      return d <= ((p.a1 - p.a0) % TAU + TAU) % TAU;
    }
    case "txt": { const b = textBox(p); return x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h; }
    case "mark": return Math.hypot(x - p.x, y - p.y) <= 14;
  }
}
export const hitPrims = (ps: Prim[], x: number, y: number, tol = 6) => ps.some((p) => hitPrim(p, x, y, tol));
