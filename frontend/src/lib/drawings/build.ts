import { FIB_SEQ, extendLine, fibExtend, fibRetrace, fibTrend, fmtDuration, linreg, measure, pitchforkOrigin, planPosition, closesBetween, type XY } from "./math";
import type { Prim, Scale } from "./prim";
import { DEFAULT_POS, FIB_DEFAULTS, mkLevels, type Drawing } from "./tools";

const UP = "#22c55e", DN = "#ef4444";
const sgn = (n: number, d = 2) => `${n >= 0 ? "+" : ""}${n.toFixed(d)}`;

/** Convert a drawing (market coordinates) into screen primitives for the current scale. Pure: used for rendering and hit-testing. */
export function buildPrims(d: Drawing, S: Scale): Prim[] {
  const s = d.style, out: Prim[] = [], far = (S.W + S.H) * 3;
  const P: XY[] = d.pts.map((p) => ({ x: S.x(p.t), y: S.y(p.p) }));
  const [a, b, c] = P;
  const seg = (p: XY, q: XY, o: Partial<Prim> = {}) => out.push({ k: "seg", a: p, b: q, ...o } as Prim);
  const txt = (x: number, y: number, text: string, o: Partial<Extract<Prim, { k: "txt" }>> = {}) => out.push({ k: "txt", x, y, text, ...o });
  const lineY = (p: XY, q: XY, x: number) => (q.x === p.x ? p.y : p.y + ((q.y - p.y) * (x - p.x)) / (q.x - p.x));
  const fa = s.fillOpacity;
  const levels = d.fib ?? mkLevels(FIB_DEFAULTS[d.tool] ?? []);
  const vis = levels.filter((l) => l.visible);
  const labelFor = (l: { v: number }, price: number) => `${l.v}${d.showPrices === false ? "" : ` (${S.fmt(price)})`}`;

  /** horizontal fib ladder from x0 to x1 with background fills between consecutive visible levels */
  const ladder = (priceOf: (v: number) => number, x0: number, x1: number) => {
    let prev: { y: number } | null = null;
    vis.forEach((l) => {
      const y = S.y(priceOf(l.v));
      if (prev) out.push({ k: "poly", pts: [{ x: x0, y: prev.y }, { x: x1, y: prev.y }, { x: x1, y }, { x: x0, y }], fill: l.color, fa: fa * 0.6, w: 0 });
      seg({ x: x0, y }, { x: x1, y }, { c: l.color, w: 1.5, dash: s.dash });
      txt(x0 - 4, y, labelFor(l, priceOf(l.v)), { anchor: "r", size: 11, tc: l.color });
      prev = { y };
    });
  };

  switch (d.tool) {
    case "trend": seg(a, b); break;
    case "hline": case "hray": case "cross": {
      seg(d.tool === "hray" ? a : { x: 0, y: a.y }, { x: S.W, y: a.y });
      if (d.tool === "cross") seg({ x: a.x, y: 0 }, { x: a.x, y: S.H });
      txt(S.W - 4, a.y - 8, S.fmt(d.pts[0].p), { anchor: "r", size: 11, bg: s.color, tc: "#0b0f14" });
      break;
    }
    case "vline": seg({ x: a.x, y: 0 }, { x: a.x, y: S.H }); break;
    case "extended": seg(...extendLine(a, b, far, true, true)); break;
    case "ray": seg(...extendLine(a, b, far, false, true)); break;
    case "extray": seg(...extendLine(a, b, far, false, true)); seg(a, extendLine(a, b, far, true, false)[0], { dash: 1, al: 0.5 }); break;
    case "arrow": seg(a, b, { arrow: true }); break;
    case "info": {
      const m = measure(d.pts[0], d.pts[1], S.interval), ang = (Math.atan2(-(b.y - a.y), b.x - a.x) * 180) / Math.PI;
      seg(a, b); txt((a.x + b.x) / 2, (a.y + b.y) / 2 - 16, `${sgn(m.dp, 2)} (${sgn(m.pct)}%)\n${m.bars} bars · ${fmtDuration(m.dtMs)} · ${ang.toFixed(1)}°`, { anchor: "c", size: 11, bg: s.bg });
      break;
    }
    case "fibret": ladder((v) => fibRetrace(d.pts[0].p, d.pts[1].p, v), Math.min(a.x, b.x), d.extendRight ? S.W : Math.max(a.x, b.x)); seg(a, b, { dash: 2, al: 0.7 }); break;
    case "fibext": ladder((v) => fibExtend(d.pts[0].p, d.pts[1].p, v), Math.min(a.x, b.x), d.extendRight ? S.W : Math.max(a.x, b.x)); seg(a, b, { dash: 2, al: 0.7 }); break;
    case "fibtbe": ladder((v) => fibTrend(d.pts[0].p, d.pts[1].p, d.pts[2].p, v), c.x, d.extendRight ? S.W : c.x + Math.max(Math.abs(b.x - a.x), 80)); seg(a, b, { dash: 2, al: 0.7 }); seg(b, c, { dash: 2, al: 0.7 }); break;
    case "fibch": {
      const off = c.y - lineY(a, b, c.x); let prev: number | null = null;
      vis.forEach((l) => {
        const o = off * l.v;
        if (prev !== null) out.push({ k: "poly", pts: [{ x: a.x, y: a.y + prev }, { x: b.x, y: b.y + prev }, { x: b.x, y: b.y + o }, { x: a.x, y: a.y + o }], fill: l.color, fa: fa * 0.6, w: 0 });
        seg({ x: a.x, y: a.y + o }, { x: b.x, y: b.y + o }, { c: l.color, w: 1.5, dash: s.dash });
        txt(b.x + 4, b.y + o, `${l.v}`, { size: 11, tc: l.color }); prev = o;
      }); break;
    }
    case "fibtz": FIB_SEQ.forEach((n) => { const x = a.x + n * (b.x - a.x); if (x > -50 && x < S.W + 50) { seg({ x, y: 0 }, { x, y: S.H }, { dash: n ? s.dash : 0, al: n ? 0.7 : 1 }); txt(x + 3, 12, `${n}`, { size: 11 }); } }); break;
    case "fibfan": vis.forEach((l) => { const tgt = { x: b.x, y: a.y + (b.y - a.y) * l.v }; seg(...extendLine(a, tgt, far, false, true), { c: l.color, w: 1.5, dash: s.dash }); txt(b.x + 4, tgt.y, `${l.v}`, { size: 11, tc: l.color }); }); seg({ x: b.x, y: a.y }, b, { dash: 2, al: 0.5 }); break;
    case "fibarc": {
      const R = Math.hypot(a.x - b.x, a.y - b.y), base = Math.atan2(a.y - b.y, a.x - b.x);
      vis.forEach((l) => out.push({ k: "arc", cx: b.x, cy: b.y, r: R * l.v, a0: base - Math.PI / 2, a1: base + Math.PI / 2, c: l.color, w: 1.5, dash: s.dash }));
      seg(a, b, { dash: 2, al: 0.6 }); break;
    }
    case "fibspiral": {
      const R = Math.hypot(b.x - a.x, b.y - a.y), base = Math.atan2(b.y - a.y, b.x - a.x), phi = (1 + Math.sqrt(5)) / 2, pts: XY[] = [];
      for (let th = -2 * Math.PI; th <= 3 * Math.PI; th += 0.08) { const r = R * Math.pow(phi, (2 * th) / Math.PI); pts.push({ x: a.x + r * Math.cos(base + th), y: a.y + r * Math.sin(base + th) }); }
      out.push({ k: "poly", pts, close: false }); seg(a, b, { dash: 2, al: 0.6 }); break;
    }
    case "rect": out.push({ k: "poly", pts: [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }], fill: s.fill, fa }); break;
    case "ellipse": out.push({ k: "ell", cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, rx: Math.abs(b.x - a.x) / 2, ry: Math.abs(b.y - a.y) / 2, fill: s.fill, fa }); break;
    case "triangle": out.push({ k: "poly", pts: [a, b, c], fill: s.fill, fa }); break;
    case "pchannel": {
      const off = c.y - lineY(a, b, c.x), a2 = { x: a.x, y: a.y + off }, b2 = { x: b.x, y: b.y + off };
      out.push({ k: "poly", pts: [a, b, b2, a2], fill: s.fill, fa, w: 0 }); seg(a, b); seg(a2, b2);
      seg({ x: a.x, y: a.y + off / 2 }, { x: b.x, y: b.y + off / 2 }, { dash: 1, al: 0.6 }); break;
    }
    case "disjoint": { const dd = P[3]; out.push({ k: "poly", pts: [a, b, dd, c], fill: s.fill, fa, w: 0 }); seg(a, b); seg(c, dd); break; }
    case "regression": {
      const t1 = Math.min(d.pts[0].t, d.pts[1].t), t2 = Math.max(d.pts[0].t, d.pts[1].t);
      const bars = S.kl.filter((k) => k[0] >= t1 && k[0] <= t2), cl = closesBetween(S.kl, t1, t2);
      if (bars.length < 2) { seg(a, b); break; }
      const r = linreg(cl), x0 = S.x(bars[0][0]), x1 = S.x(bars[bars.length - 1][0]);
      const pAt = (i: number, k: number) => S.y(r.intercept + r.slope * i + k * r.sd), n = bars.length - 1;
      const L = (k: number): [XY, XY] => [{ x: x0, y: pAt(0, k) }, { x: x1, y: pAt(n, k) }];
      out.push({ k: "poly", pts: [...L(2), ...L(-2).reverse()], fill: s.fill, fa, w: 0 });
      seg(...L(0)); seg(...L(2), { dash: 1 }); seg(...L(-2), { dash: 1 });
      txt(x1 + 4, pAt(n, 0), `slope ${r.slope.toPrecision(3)}/bar · R² ${r.r2.toFixed(2)} · ±2σ ${S.fmt(2 * r.sd)}`, { size: 11, bg: s.bg }); break;
    }
    case "pitchfork": case "schiff": case "mschiff": {
      const O = pitchforkOrigin(d.tool, a, b), M = { x: (b.x + c.x) / 2, y: (b.y + c.y) / 2 };
      const v = { x: M.x - O.x, y: M.y - O.y }, tine = (p: XY): [XY, XY] => extendLine(p, { x: p.x + v.x, y: p.y + v.y }, far, false, true);
      const tb = tine(b), tc = tine(c);
      out.push({ k: "poly", pts: [tb[0], tb[1], tc[1], tc[0]], fill: s.fill, fa, w: 0 });
      seg(...extendLine(O, M, far, false, true)); seg(...tb); seg(...tc); seg(b, c, { dash: 2, al: 0.7 });
      if (O !== a) seg(a, O, { dash: 2, al: 0.5 }); break;
    }
    case "text": txt(a.x, a.y, s.text || "Text", { size: s.fontSize, bg: s.bg, tc: s.color, anchor: s.align === "center" ? "c" : s.align === "right" ? "r" : "l" }); break;
    case "callout": seg(b, a, { w: 1 }); txt(b.x, b.y, s.text || "Callout", { size: s.fontSize, bg: s.bg, tc: s.color, anchor: s.align === "center" ? "c" : s.align === "right" ? "r" : "l" }); break;
    case "pricelabel": txt(a.x + 6, a.y, S.fmt(d.pts[0].p), { size: s.fontSize, bg: s.color, tc: "#0b0f14" }); seg({ x: a.x - 4, y: a.y }, { x: a.x + 6, y: a.y }); break;
    case "pricenote": seg(a, b, { dash: 2 }); txt(b.x, b.y, `${S.fmt(d.pts[0].p)}${s.text ? ` — ${s.text}` : ""}`, { size: s.fontSize, bg: s.bg, tc: s.color }); break;
    case "arrowup": out.push({ k: "mark", x: a.x, y: a.y, kind: "up", c: s.color }); break;
    case "arrowdown": out.push({ k: "mark", x: a.x, y: a.y, kind: "down", c: s.color }); break;
    case "flag": out.push({ k: "mark", x: a.x, y: a.y, kind: "flag", c: s.color }); break;
    case "brush": out.push({ k: "poly", pts: P, close: false }); break;
    case "highlighter": out.push({ k: "poly", pts: P, close: false, w: Math.max(12, s.width * 5), al: 0.35 }); break;
    case "pricerange": case "daterange": case "measure": case "barcount": {
      const m = measure(d.pts[0], d.pts[1], S.interval), col = m.dp >= 0 ? UP : DN, x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x), y0 = Math.min(a.y, b.y), y1 = Math.max(a.y, b.y);
      if (d.tool !== "barcount") out.push({ k: "poly", pts: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }], fill: col, fa: 0.15, c: col });
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
      if (d.tool === "pricerange" || d.tool === "measure") seg({ x: cx, y: a.y }, { x: cx, y: b.y }, { c: col, arrow: true });
      if (d.tool === "daterange" || d.tool === "measure" || d.tool === "barcount") { seg({ x: a.x, y: cy }, { x: b.x, y: cy }, { c: col, arrow: true }); }
      if (d.tool === "barcount") { seg({ x: a.x, y: 0 }, { x: a.x, y: S.H }, { dash: 1, c: col }); seg({ x: b.x, y: 0 }, { x: b.x, y: S.H }, { dash: 1, c: col }); }
      const lines = d.tool === "pricerange" ? [`${sgn(m.dp)} (${sgn(m.pct)}%)`] : d.tool === "daterange" ? [`${m.bars} bars`, fmtDuration(m.dtMs)] : d.tool === "barcount" ? [`${m.bars} bars`] : [`${sgn(m.dp)} (${sgn(m.pct)}%)`, `${m.bars} bars · ${fmtDuration(m.dtMs)}`];
      txt(cx, (m.dp >= 0 ? y0 : y1) + (m.dp >= 0 ? -22 : 22) * (lines.length > 1 ? 1.4 : 1), lines.join("\n"), { anchor: "c", size: 12, bg: col, tc: "#0b0f14" }); break;
    }
    case "rr": case "longpos": case "shortpos": {
      const x0 = a.x, x1 = Math.max(b.x, x0 + 60), yE = a.y, yS = b.y, yT = c.y;
      const side = d.tool === "longpos" ? "long" : d.tool === "shortpos" ? "short" : d.pts[2].p >= d.pts[0].p ? "long" : "short";
      out.push({ k: "poly", pts: [{ x: x0, y: yE }, { x: x1, y: yE }, { x: x1, y: yT }, { x: x0, y: yT }], fill: UP, fa: 0.16, c: UP });
      out.push({ k: "poly", pts: [{ x: x0, y: yE }, { x: x1, y: yE }, { x: x1, y: yS }, { x: x0, y: yS }], fill: DN, fa: 0.16, c: DN });
      seg({ x: x0, y: yE }, { x: x1, y: yE }, { c: s.color, w: 1.5 });
      const plan = planPosition(side, d.pts[0].p, d.pts[1].p, d.pts[2].p, d.pos ?? DEFAULT_POS);
      const pct = (p: number) => sgn(((p - d.pts[0].p) / d.pts[0].p) * 100);
      if (!plan.valid) { txt(x0 + 4, yE - 14, `${d.tool === "rr" ? "R:R" : "Plan"} invalid: ${plan.reason}`, { size: 11, bg: DN, tc: "#fff" }); break; }
      if (d.tool === "rr") { txt(x0 + 4, yE - 14, `R:R ${plan.rr.toFixed(2)}  ·  risk ${plan.stopDistPct.toFixed(2)}%  reward ${plan.targetDistPct.toFixed(2)}%`, { size: 11, bg: s.bg }); }
      else {
        const p = d.pos ?? DEFAULT_POS;
        txt(x0 + 4, Math.min(yT, yS) - 30 < 14 ? Math.max(yT, yS) + 40 : Math.min(yT, yS) - 30,
          `${side.toUpperCase()} PLAN — not an order, nothing is sent to the exchange\nEntry ${S.fmt(d.pts[0].p)} · R:R ${plan.rr.toFixed(2)} · qty ${plan.qty.toPrecision(4)} · notional $${plan.notional.toFixed(0)}\nrisk ${p.riskPct}% ($${plan.riskAmount.toFixed(2)}) · ${p.leverage}x · margin $${plan.margin.toFixed(0)} · liq≈${S.fmt(plan.liqApprox)}${plan.stopBeyondLiq ? " ⚠ stop beyond liq" : ""}`, { size: 11, bg: s.bg, tc: "#e2e8f0" });
      }
      txt(x0 + 4, yT + (yT < yE ? 12 : -12), `TP ${S.fmt(d.pts[2].p)} (${pct(d.pts[2].p)}%)${d.tool === "rr" ? "" : `  est. +$${plan.estProfit.toFixed(2)}`}`, { size: 11, bg: UP, tc: "#0b0f14" });
      txt(x0 + 4, yS + (yS < yE ? 12 : -12), `SL ${S.fmt(d.pts[1].p)} (${pct(d.pts[1].p)}%)${d.tool === "rr" ? "" : `  est. −$${plan.estLoss.toFixed(2)}`}`, { size: 11, bg: DN, tc: "#fff" });
      break;
    }
  }
  return out;
}

/** Anchor handles (screen px) for a drawing — one per stored point; freehand shapes have none. */
export const handlesOf = (d: Drawing, S: Scale): XY[] => (d.tool === "brush" || d.tool === "highlighter" ? [] : d.pts.map((p) => ({ x: S.x(p.t), y: S.y(p.p) })));
