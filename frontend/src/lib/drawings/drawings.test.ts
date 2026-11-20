import { beforeEach, describe, expect, it } from "vitest";
import { buildPrims, handlesOf } from "./build";
import { distSeg, extendLine, fibExtend, fibRetrace, fibTrend, fmtDuration, inPoly, linreg, measure, pitchforkOrigin, planPosition } from "./math";
import { hitPrims, type Scale } from "./prim";
import { DEFAULT_SET, makeDrawing, useDrawings, visibleFor } from "./store";
import { DEFAULT_POS, TOOLS, TOOL_BY_ID } from "./tools";
import type { Kline } from "../../store";

// jsdom-less env: minimal localStorage so persistence is really exercised
const mem = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => void mem.set(k, v), removeItem: (k) => void mem.delete(k), clear: () => mem.clear(), key: () => null, length: 0,
};

const IV = 60000;
const kl: Kline[] = Array.from({ length: 100 }, (_, i) => [i * IV, 100 + i, 102 + i, 98 + i, 100 + i, 10, 5]);
/** 1 px per ms/600 horizontally, 1 px per price unit (inverted) vertically */
const S: Scale = { x: (t) => t / 600, y: (p) => 1000 - p * 4, W: 1000, H: 800, interval: IV, kl, fmt: (p) => p.toFixed(2) };
const pts = (n: number) => Array.from({ length: n }, (_, i) => ({ t: (10 + i * 15) * IV, p: 110 + ((i * 7) % 5) * 3 }));

describe("fibonacci maths", () => {
  it("retracement: 0 at end point, 1 at start point", () => {
    expect(fibRetrace(100, 200, 0)).toBe(200); expect(fibRetrace(100, 200, 1)).toBe(100); expect(fibRetrace(100, 200, 0.618)).toBeCloseTo(138.2);
    expect(fibRetrace(200, 100, 0.5)).toBe(150); // downswing
  });
  it("extension and trend-based extension", () => {
    expect(fibExtend(100, 200, 1.618)).toBeCloseTo(261.8);
    expect(fibTrend(100, 200, 150, 1)).toBe(250); expect(fibTrend(100, 200, 150, 0)).toBe(150); expect(fibTrend(200, 100, 150, 1.618)).toBeCloseTo(-11.8);
  });
});

describe("measurement", () => {
  it("price/percent/bars/duration", () => {
    const m = measure({ t: 0, p: 100 }, { t: 5 * IV, p: 110 }, IV);
    expect(m.dp).toBe(10); expect(m.pct).toBeCloseTo(10); expect(m.bars).toBe(5); expect(fmtDuration(m.dtMs)).toBe("5m");
    expect(fmtDuration(90061000)).toBe("1d 1h 1m"); expect(measure({ t: 0, p: 100 }, { t: 0, p: 90 }, IV).pct).toBeCloseTo(-10);
  });
  it("linear regression on a perfect line", () => {
    const r = linreg([1, 3, 5, 7]); expect(r.slope).toBe(2); expect(r.intercept).toBe(1); expect(r.sd).toBeCloseTo(0); expect(r.r2).toBeCloseTo(1);
  });
});

describe("position planning", () => {
  const pos = { account: 10000, riskPct: 1, leverage: 10, feeBps: 0 };
  it("long: sizes so a stop-out loses exactly riskPct", () => {
    const r = planPosition("long", 100, 95, 115, pos);
    expect(r.valid).toBe(true); expect(r.riskAmount).toBe(100); expect(r.qty).toBe(20); expect(r.notional).toBe(2000); expect(r.margin).toBe(200);
    expect(r.estLoss).toBeCloseTo(100); expect(r.estProfit).toBeCloseTo(300); expect(r.rr).toBeCloseTo(3);
    expect(r.liqApprox).toBeCloseTo(90); expect(r.stopBeyondLiq).toBe(false);
  });
  it("short mirrors, and flags stop beyond liquidation at high leverage", () => {
    const r = planPosition("short", 100, 105, 90, { ...pos, leverage: 25 });
    expect(r.valid).toBe(true); expect(r.rr).toBeCloseTo(2); expect(r.liqApprox).toBeCloseTo(104); expect(r.stopBeyondLiq).toBe(true);
  });
  it("fees are added to loss and subtracted from profit", () => {
    const r = planPosition("long", 100, 95, 110, { ...pos, feeBps: 5 }); // notional 2000 -> fees 2000*5bps*2 = 2
    expect(r.fees).toBeCloseTo(2); expect(r.estLoss).toBeCloseTo(102); expect(r.estProfit).toBeCloseTo(200 - 2);
  });
  it("rejects wrong-side stop/target, bad leverage and NaN", () => {
    expect(planPosition("long", 100, 105, 110, pos).valid).toBe(false);
    expect(planPosition("long", 100, 95, 90, pos).valid).toBe(false);
    expect(planPosition("short", 100, 95, 90, pos).valid).toBe(false);
    expect(planPosition("long", 100, 95, 110, { ...pos, leverage: 0.5 }).valid).toBe(false);
    expect(planPosition("long", NaN, 95, 110, pos).valid).toBe(false);
  });
});

describe("geometry helpers", () => {
  it("distSeg / inPoly / extendLine / pitchfork origins", () => {
    expect(distSeg({ x: 5, y: 3 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBe(3); expect(distSeg({ x: 14, y: 0 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBe(4);
    expect(inPoly({ x: 1, y: 1 }, [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 0, y: 4 }])).toBe(true); expect(inPoly({ x: 3, y: 3 }, [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 0, y: 4 }])).toBe(false);
    const [p, q] = extendLine({ x: 0, y: 0 }, { x: 1, y: 0 }, 100, true, true); expect(p.x).toBe(-100); expect(q.x).toBe(101);
    const A = { x: 0, y: 0 }, B = { x: 10, y: 20 };
    expect(pitchforkOrigin("pitchfork", A, B)).toEqual(A); expect(pitchforkOrigin("schiff", A, B)).toEqual({ x: 0, y: 10 }); expect(pitchforkOrigin("mschiff", A, B)).toEqual({ x: 5, y: 10 });
  });
});

describe("every tool builds primitives and is hit-testable", () => {
  for (const tool of TOOLS) {
    it(tool.label, () => {
      const n = tool.n || 6;
      let p = pts(n);
      if (["rr", "longpos", "shortpos"].includes(tool.id)) p = [{ t: 20 * IV, p: 130 }, { t: 40 * IV, p: 125 }, { t: 40 * IV, p: 145 }];
      const d = makeDrawing(tool.id, p, "1m", { text: "x" });
      const prims = buildPrims(d, S);
      expect(prims.length, "primitives").toBeGreaterThan(0);
      for (const pr of prims) for (const v of Object.values(pr)) if (typeof v === "number") expect(Number.isFinite(v), `${tool.id} produced non-finite geometry`).toBe(true);
      expect(handlesOf(d, S).length).toBe(tool.n === 0 ? 0 : tool.n);
      // a point exactly on the first anchor must hit (or, for pure fills, be inside); a far corner must not
      const hx = S.x(p[0].t), hy = S.y(p[0].p);
      if (!["fibtz", "pricerange", "daterange", "barcount", "measure"].includes(tool.id)) expect(hitPrims(prims, hx, hy, 8), "anchor hit").toBe(true);
    });
  }
  it("TOOL_BY_ID covers the full requested toolset", () => {
    for (const id of ["trend", "hline", "hray", "vline", "extended", "ray", "info", "cross", "arrow", "extray", "fibret", "fibext", "fibtbe", "fibch", "fibtz", "fibfan", "fibarc", "fibspiral",
      "rect", "ellipse", "triangle", "pchannel", "regression", "pitchfork", "schiff", "mschiff", "disjoint", "text", "callout", "pricelabel", "pricenote", "flag", "brush", "highlighter",
      "pricerange", "daterange", "measure", "barcount", "rr", "longpos", "shortpos"]) expect(TOOL_BY_ID[id], id).toBeDefined();
  });
  it("fib ladder honours level visibility, custom levels and fills", () => {
    const d = makeDrawing("fibret", [{ t: 10 * IV, p: 100 }, { t: 30 * IV, p: 140 }], "1m");
    const full = buildPrims(d, S).filter((x) => x.k === "seg" && x.c !== undefined && x.w === 1.5).length;
    expect(full).toBe(7);
    d.fib = d.fib!.map((l, i) => ({ ...l, visible: i !== 2 })); d.fib.push({ v: 1.618, color: "#fff", visible: true });
    expect(buildPrims(d, S).filter((x) => x.k === "seg" && x.w === 1.5).length).toBe(7);
    expect(buildPrims(d, S).filter((x) => x.k === "poly").length).toBe(6);
  });
  it("position tool geometry places entry/stop/target at the right prices", () => {
    const d = makeDrawing("longpos", [{ t: 20 * IV, p: 130 }, { t: 40 * IV, p: 125 }, { t: 40 * IV, p: 145 }], "1m");
    const polys = buildPrims(d, S).filter((x) => x.k === "poly") as { pts: { y: number }[] }[];
    expect(polys[0].pts[2].y).toBe(S.y(145)); expect(polys[1].pts[2].y).toBe(S.y(125));
    const txt = buildPrims(d, S).filter((x) => x.k === "txt").map((x) => (x as { text: string }).text).join("|");
    expect(txt).toContain("not an order"); expect(txt).toContain("TP 145.00"); expect(txt).toContain("SL 125.00");
  });
});

describe("drawing store", () => {
  const st = () => useDrawings.getState();
  const mk = (tool = "trend") => makeDrawing(tool, pts(2), "1m");
  beforeEach(() => { mem.clear(); useDrawings.setState({ db: { active: {}, sets: {} }, symbol: "BTCUSDT", selected: [], past: [], future: [], clipboard: [], hideAll: false, lockAll: false }); });

  it("add / undo / redo", () => {
    st().add(mk()); st().add(mk("rect")); expect(st().list().length).toBe(2);
    st().undo(); expect(st().list().length).toBe(1); st().undo(); expect(st().list().length).toBe(0);
    st().redo(); expect(st().list().length).toBe(1); st().redo(); expect(st().list().length).toBe(2);
    st().undo(); st().add(mk()); expect(st().future.length).toBe(0); // new action clears redo
  });
  it("drag session = one undo step", () => {
    st().add(mk()); const id = st().list()[0].id;
    st().snapshot(); for (let i = 1; i <= 5; i++) st().live(st().list().map((d) => ({ ...d, pts: d.pts.map((p) => ({ ...p, p: p.p + i })) }))); st().endDrag();
    expect(st().list()[0].pts[0].p).toBe(pts(2)[0].p + 15); st().undo(); expect(st().list().find((d) => d.id === id)!.pts[0].p).toBe(pts(2)[0].p);
  });
  it("symbols never mix; switching back restores", () => {
    st().add(mk()); st().setSymbol("ETHUSDT"); expect(st().list().length).toBe(0); st().add(mk("rect")); st().add(mk("rect"));
    st().setSymbol("BTCUSDT"); expect(st().list().map((d) => d.tool)).toEqual(["trend"]);
    st().undo(); expect(st().list().length).toBe(1); // history is symbol-local: nothing to undo for BTC after switch
  });
  it("persists to localStorage and reloads", () => {
    st().add(mk("fibret")); const raw = JSON.parse(mem.get("of.drawings.v1")!);
    expect(raw.sets.BTCUSDT[DEFAULT_SET][0].tool).toBe("fibret"); expect(raw.sets.BTCUSDT[DEFAULT_SET][0].fib).toHaveLength(7);
  });
  it("hide, lock protect from removal; remove respects lock", () => {
    st().add(mk()); const id = st().list()[0].id; st().patch(id, { locked: true }); st().remove([id]); expect(st().list().length).toBe(1);
    st().patch(id, { locked: false, hidden: true }); expect(st().list()[0].hidden).toBe(true); st().remove([id]); expect(st().list().length).toBe(0);
  });
  it("copy/paste/duplicate/z-order", () => {
    st().add(mk()); st().add(mk("rect")); const [a, b] = st().list();
    st().select([a.id]); st().duplicate(IV, 1); expect(st().list().length).toBe(3); expect(st().list()[2].pts[0].p).toBe(a.pts[0].p + 1);
    st().select([a.id]); st().bringToFront(); expect(st().list()[2].id).toBe(a.id);
    st().select([b.id]); st().sendToBack(); expect(st().list()[0].id).toBe(b.id);
  });
  it("named sets are isolated per symbol; reset clears only drawings", () => {
    st().add(mk()); st().createSet("Swing"); expect(st().list().length).toBe(0); st().add(mk("rect"));
    st().switchSet(DEFAULT_SET); expect(st().list()[0].tool).toBe("trend"); expect(st().setNames()).toEqual([DEFAULT_SET, "Swing"]);
    st().deleteSet("Swing"); expect(st().setNames()).toEqual([DEFAULT_SET]);
    st().clear(); expect(st().list().length).toBe(0); st().undo(); expect(st().list().length).toBe(1);
  });
  it("export → import round trips and rejects junk", () => {
    st().add(mk("fibret")); const json = st().exportJson(); st().clear();
    expect(st().importJson(json)).toEqual({ ok: true, count: 1 }); expect(st().list()[0].tool).toBe("fibret");
    expect(st().importJson("{bad").ok).toBe(false); expect(st().importJson(JSON.stringify({ kind: "x" })).ok).toBe(false);
    expect(st().importJson(JSON.stringify({ kind: "of-drawings", drawings: [{ tool: "trend", pts: [{ t: "a", p: 1 }], style: {} }] })).ok).toBe(false);
  });
  it("timeframe scoping", () => {
    const all = makeDrawing("trend", pts(2), "5m"), one = makeDrawing("trend", pts(2), "5m", {}, false);
    expect(visibleFor([all, one], "1m")).toEqual([all]); expect(visibleFor([all, one], "5m").length).toBe(2);
  });
  it("defaults: position drawings carry plan params", () => { expect(mk("longpos").pos).toEqual(DEFAULT_POS); });
});
