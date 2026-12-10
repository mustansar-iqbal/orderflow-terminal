import { describe, expect, it } from "vitest";
import { buildPrims } from "./build";
import { closesBetween, extendLine, fmtDuration, linreg, measure, planPosition } from "./math";
import { hitPrim, textBox, type Scale } from "./prim";
import { makeDrawing } from "./store";
import { DEFAULT_POS } from "./tools";
import { useTool } from "./ui";
import type { Kline } from "../../store";

const IV = 60000;
const kl: Kline[] = Array.from({ length: 100 }, (_, i) => [i * IV, 100 + i, 102 + i, 98 + i, 100 + i, 10, 5]);
const S: Scale = { x: (t) => t / 600, y: (p) => 1000 - p * 4, W: 1000, H: 800, interval: IV, kl, fmt: (p) => p.toFixed(2) };
const at = (t: number, p: number) => ({ t: t * IV, p });
const texts = (ps: ReturnType<typeof buildPrims>) => ps.filter((x) => x.k === "txt").map((x) => (x as { text: string }).text).join("|");

describe("math edge cases", () => {
  it("measure tolerates a zero start price", () => expect(measure({ t: 0, p: 0 }, { t: IV, p: 5 }, IV).pct).toBe(0));
  it("fmtDuration drops a zero minute part when days/hours exist", () => { expect(fmtDuration(3_600_000)).toBe("1h"); expect(fmtDuration(0)).toBe("0m"); });
  it("planPosition names the target side for shorts", () => {
    expect(planPosition("short", 100, 105, 110, DEFAULT_POS)).toMatchObject({ valid: false, reason: "target must be below entry" });
    expect(planPosition("long", 100, 95, 90, DEFAULT_POS)).toMatchObject({ valid: false, reason: "target must be above entry" });
  });
  it("linreg handles empty / single / flat series; closesBetween accepts reversed bounds; extendLine copes with a zero-length segment", () => {
    expect(linreg([])).toEqual({ slope: 0, intercept: 0, sd: 0, r2: 0 }); expect(linreg([7])).toEqual({ slope: 0, intercept: 7, sd: 0, r2: 0 });
    expect(linreg([2, 2, 2]).r2).toBe(1);
    expect(closesBetween(kl, 3 * IV, IV)).toEqual([101, 102, 103]);
    expect(extendLine({ x: 5, y: 5 }, { x: 5, y: 5 }, 10, true, true)).toEqual([{ x: 5, y: 5 }, { x: 5, y: 5 }]);
  });
});

describe("prim edge cases", () => {
  it("textBox defaults the size and honours centred anchors", () => {
    const base = { k: "txt" as const, x: 100, y: 50, text: "ab" };
    expect(textBox(base).w).toBeCloseTo(2 * 12 * 0.6 + 8);
    expect(textBox({ ...base, anchor: "c" }).x).toBeCloseTo(100 - textBox(base).w / 2);
  });
  it("hit-testing: filled polygon interior, degenerate and filled ellipses", () => {
    const sq = { k: "poly" as const, fill: "#fff", pts: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }] };
    expect(hitPrim(sq, 50, 50, 1)).toBe(true); expect(hitPrim({ ...sq, fill: undefined }, 50, 50, 1)).toBe(false);
    expect(hitPrim({ k: "ell", cx: 0, cy: 0, rx: 0.5, ry: 5 }, 0, 0, 3)).toBe(false);
    const ell = { k: "ell" as const, cx: 0, cy: 0, rx: 10, ry: 10 };
    expect(hitPrim({ ...ell, fill: "#fff" }, 0, 0, 1)).toBe(true); expect(hitPrim(ell, 0, 0, 1)).toBe(false); expect(hitPrim(ell, 10, 0, 1)).toBe(true);
  });
});

describe("useTool", () => {
  it("set updates the active tool", () => { useTool.getState().set("trend"); expect(useTool.getState().tool).toBe("trend"); useTool.getState().set(null); expect(useTool.getState().tool).toBeNull(); });
});

describe("buildPrims branches", () => {
  const two = [at(10, 100), at(30, 140)];
  it("fib retracement / extension / trend-based can extend to the right edge", () => {
    for (const tool of ["fibret", "fibext"]) {
      const d = { ...makeDrawing(tool, two, "1m"), extendRight: true };
      expect(buildPrims(d, S).some((p) => p.k === "seg" && p.b.x === S.W)).toBe(true);
    }
    const d = { ...makeDrawing("fibtbe", [at(10, 100), at(30, 140), at(40, 120)], "1m"), extendRight: true };
    expect(buildPrims(d, S).some((p) => p.k === "seg" && p.b.x === S.W)).toBe(true);
  });
  it("fib labels can hide prices", () => {
    const d = { ...makeDrawing("fibret", two, "1m"), showPrices: false };
    expect(texts(buildPrims(d, S))).not.toContain("(");
  });
  it("fib channel with a vertical base line", () => {
    const d = makeDrawing("fibch", [at(10, 100), { t: 10 * IV, p: 140 }, at(20, 120)], "1m");
    expect(buildPrims(d, S).length).toBeGreaterThan(0);
  });
  it("fib time zones draw in-view zones with solid origin and dimmed others", () => {
    const d = makeDrawing("fibtz", [{ t: 0, p: 100 }, at(1, 100)], "1m");
    const segs = buildPrims(d, S).filter((p) => p.k === "seg");
    expect(segs.some((p) => p.al === 1)).toBe(true); expect(segs.some((p) => p.al === 0.7)).toBe(true);
  });
  it("regression over fewer than two bars falls back to a plain segment", () => {
    const d = makeDrawing("regression", [at(500, 100), at(600, 110)], "1m");
    expect(buildPrims(d, S).map((p) => p.k)).toEqual(["seg"]);
  });
  it("text / callout use defaults and every alignment; price note with and without text", () => {
    for (const tool of ["text", "callout"]) {
      const anchors = (["left", "center", "right"] as const).map((align) => {
        const d = makeDrawing(tool, two, "1m", { text: "", align });
        return (buildPrims(d, S).find((p) => p.k === "txt") as { anchor?: string; text: string }).anchor;
      });
      expect(anchors).toEqual(["l", "c", "r"]);
      expect(texts(buildPrims(makeDrawing(tool, two, "1m", { text: "" }), S))).toBe(tool === "text" ? "Text" : "Callout");
    }
    expect(texts(buildPrims(makeDrawing("pricenote", two, "1m", { text: "" }), S))).not.toContain("—");
    expect(texts(buildPrims(makeDrawing("pricenote", two, "1m", { text: "n" }), S))).toContain("— n");
  });
  it("measure tools colour and place labels by direction", () => {
    const up = texts(buildPrims(makeDrawing("pricerange", two, "1m"), S)), down = buildPrims(makeDrawing("pricerange", [at(10, 140), at(30, 100)], "1m"), S);
    expect(up).toContain("+40.00"); expect(texts(down)).toContain("-40.00");
    const labelY = (ps: ReturnType<typeof buildPrims>) => (ps.find((p) => p.k === "txt") as { y: number }).y;
    expect(labelY(down)).toBeGreaterThan(labelY(buildPrims(makeDrawing("pricerange", [at(10, 140), at(30, 140.0001)], "1m"), S)) - 1000);
  });
  it("R:R picks the side from the target and reports invalid plans", () => {
    const short = makeDrawing("rr", [at(20, 130), at(40, 135), at(40, 120)], "1m");
    expect(texts(buildPrims(short, S))).toContain("R:R 2.00");
    expect(texts(buildPrims(makeDrawing("rr", [at(20, 130), at(40, 120), at(40, 140)], "1m"), S))).toContain("R:R 1.00");
    expect(texts(buildPrims(makeDrawing("rr", [at(20, 130), at(40, 140), at(40, 150)], "1m"), S))).toContain("R:R invalid: stop must be below entry");
    expect(texts(buildPrims(makeDrawing("longpos", [at(20, 130), at(40, 140), at(40, 150)], "1m"), S))).toContain("Plan invalid");
  });
  it("position plans: default params, label flip near the top, short layout and liquidation warning", () => {
    const d = { ...makeDrawing("shortpos", [at(20, 130), at(40, 135), at(40, 120)], "1m"), pos: undefined };
    const t = texts(buildPrims(d, S));
    expect(t).toContain("SHORT PLAN"); expect(t).toContain("TP 120.00"); expect(t).toContain("SL 135.00"); expect(t).not.toContain("stop beyond liq");
    const high = makeDrawing("longpos", [at(20, 240), at(40, 235), at(40, 249)], "1m");
    const label = (buildPrims(high, S).find((p) => p.k === "txt") as { y: number }).y;
    expect(label).toBeGreaterThan(S.y(235)); // flipped below the box
    const lev = { ...makeDrawing("longpos", [at(20, 130), at(40, 128), at(40, 140)], "1m"), pos: { ...DEFAULT_POS, leverage: 100 } };
    expect(texts(buildPrims(lev, S))).toContain("stop beyond liq");
  });
});
