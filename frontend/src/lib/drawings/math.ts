import type { Kline } from "../../store";
import type { Pt, PosParams } from "./tools";

export interface XY { x: number; y: number }

/* ---------- Fibonacci ---------- */
/** Retracement: 0 sits on the end point, 1 on the start point (TradingView convention). */
export const fibRetrace = (a: number, b: number, L: number) => b - (b - a) * L;
/** 2-point extension: 0 = A, 1 = B, >1 projects beyond B in the A→B direction. */
export const fibExtend = (a: number, b: number, L: number) => a + (b - a) * L;
/** 3-point trend-based extension: A→B swing projected from C. */
export const fibTrend = (a: number, b: number, c: number, L: number) => c + (b - a) * L;
export const FIB_SEQ = [0, 1, 2, 3, 5, 8, 13, 21, 34, 55, 89];

/* ---------- measurement ---------- */
export function measure(a: Pt, b: Pt, interval: number) {
  const dp = b.p - a.p, dtMs = b.t - a.t;
  return { dp, pct: a.p ? (dp / a.p) * 100 : 0, bars: Math.round(Math.abs(dtMs) / interval), dtMs };
}
export function fmtDuration(ms: number): string {
  const s = Math.abs(Math.round(ms / 1000)), d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return [d && `${d}d`, h && `${h}h`, (m || (!d && !h)) && `${m}m`].filter(Boolean).join(" ");
}

/* ---------- position planning (never executes anything) ---------- */
export interface PlanResult {
  valid: boolean; reason?: string; rr: number; stopDistPct: number; targetDistPct: number;
  riskAmount: number; qty: number; notional: number; margin: number; estLoss: number; estProfit: number; fees: number;
  liqApprox: number; stopBeyondLiq: boolean;
}
/** Size a position so that hitting the stop loses `riskPct` of `account`.
 *  Estimates only: ignores funding, slippage and maintenance margin; liquidation price is an isolated-margin approximation. */
export function planPosition(side: "long" | "short", entry: number, stop: number, target: number, pos: PosParams): PlanResult {
  const sgn = side === "long" ? 1 : -1;
  const bad = (reason: string): PlanResult => ({ valid: false, reason, rr: 0, stopDistPct: 0, targetDistPct: 0, riskAmount: 0, qty: 0, notional: 0, margin: 0, estLoss: 0, estProfit: 0, fees: 0, liqApprox: 0, stopBeyondLiq: false });
  if (![entry, stop, target, pos.account, pos.riskPct, pos.leverage].every(Number.isFinite) || entry <= 0) return bad("invalid inputs");
  if ((entry - stop) * sgn <= 0) return bad(side === "long" ? "stop must be below entry" : "stop must be above entry");
  if ((target - entry) * sgn <= 0) return bad(side === "long" ? "target must be above entry" : "target must be below entry");
  if (pos.leverage < 1) return bad("leverage must be ≥ 1");
  const risk = Math.abs(entry - stop), reward = Math.abs(target - entry);
  const riskAmount = (pos.account * pos.riskPct) / 100, qty = riskAmount / risk, notional = qty * entry;
  const fees = (notional * pos.feeBps * 2) / 1e4;
  const liqApprox = entry * (1 - sgn / pos.leverage);
  return {
    valid: true, rr: reward / risk, stopDistPct: (risk / entry) * 100, targetDistPct: (reward / entry) * 100,
    riskAmount, qty, notional, margin: notional / pos.leverage, estLoss: riskAmount + fees, estProfit: qty * reward - fees, fees,
    liqApprox, stopBeyondLiq: (stop - liqApprox) * sgn <= 0,
  };
}

/* ---------- regression ---------- */
export function linreg(y: number[]) {
  const n = y.length;
  if (n < 2) return { slope: 0, intercept: y[0] ?? 0, sd: 0, r2: 0 };
  const mx = (n - 1) / 2, my = y.reduce((a, b) => a + b, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  y.forEach((v, i) => { sxy += (i - mx) * (v - my); sxx += (i - mx) ** 2; syy += (v - my) ** 2; });
  const slope = sxy / sxx, intercept = my - slope * mx;
  let ss = 0; y.forEach((v, i) => { ss += (v - (intercept + slope * i)) ** 2; });
  return { slope, intercept, sd: Math.sqrt(ss / n), r2: syy === 0 ? 1 : 1 - ss / syy };
}
/** Closes of candles with t1 ≤ open time ≤ t2 (kl is time-ascending). */
export const closesBetween = (kl: readonly Kline[], t1: number, t2: number) => { const [lo, hi] = t1 <= t2 ? [t1, t2] : [t2, t1]; return kl.filter((k) => k[0] >= lo && k[0] <= hi).map((k) => k[4]); };

/* ---------- pitchfork ---------- */
/** Median-line origin. Andrews = P0; Schiff = P0 moved to the vertical midpoint of P0-P1; Modified Schiff = midpoint in time and price. */
export function pitchforkOrigin(kind: "pitchfork" | "schiff" | "mschiff", a: XY, b: XY): XY {
  if (kind === "pitchfork") return a;
  return kind === "schiff" ? { x: a.x, y: (a.y + b.y) / 2 } : { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/* ---------- 2-D geometry ---------- */
export function distSeg(p: XY, a: XY, b: XY): number {
  const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
  const k = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  return Math.hypot(p.x - (a.x + k * dx), p.y - (a.y + k * dy));
}
export function inPoly(p: XY, pts: XY[]): boolean {
  let c = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++)
    if (pts[i].y > p.y !== pts[j].y > p.y && p.x < ((pts[j].x - pts[i].x) * (p.y - pts[i].y)) / (pts[j].y - pts[i].y) + pts[i].x) c = !c;
  return c;
}
/** Extend segment a→b far past the viewport in the requested directions. */
export function extendLine(a: XY, b: XY, far: number, back: boolean, fwd: boolean): [XY, XY] {
  const l = Math.hypot(b.x - a.x, b.y - a.y) || 1, ux = (b.x - a.x) / l, uy = (b.y - a.y) / l;
  return [back ? { x: a.x - ux * far, y: a.y - uy * far } : a, fwd ? { x: b.x + ux * far, y: b.y + uy * far } : b];
}
