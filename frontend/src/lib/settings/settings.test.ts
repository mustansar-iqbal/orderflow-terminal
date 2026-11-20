import { beforeAll, beforeEach, describe, expect, it } from "vitest";

const mem = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => void mem.set(k, v), removeItem: (k) => void mem.delete(k), clear: () => mem.clear(), key: () => null, length: 0,
};
type Mods = { S: typeof import("./store"); D: typeof import("./defs"); I: typeof import("../indicators/store"); M: typeof import("../../store") };
let m: Mods;
beforeAll(async () => { m = { S: await import("./store"), D: await import("./defs"), I: await import("../indicators/store"), M: await import("../../store") }; });
beforeEach(() => { mem.clear(); m.S.useSettings.setState({ values: {}, presets: {}, activePreset: "" }); m.I.useIndicators.getState().replaceAll([]); m.S.useSettings.getState().resetAll(); mem.clear(); });

describe("settings", () => {
  it("every category has controls and every definition has a unique key and a valid default", () => {
    const keys = new Set<string>();
    for (const d of m.D.DEFS) { expect(keys.has(d.key), d.key).toBe(false); keys.add(d.key); expect(m.S.coerce(d, d.def), `${d.key} default valid`).toEqual(d.def); }
    for (const c of m.D.CATS) expect(m.D.DEFS.some((d) => d.cat === c), c).toBe(true);
    for (const s of ["Data", "Calculation", "Visualization", "Alerts"]) expect(m.D.DEFS.some((d) => d.stage === s), s).toBe(true);
  });
  it("set validates/clamps and persists; reset restores", () => {
    const { set, resetCat } = m.S.useSettings.getState();
    set("draw.width", 99); expect(m.S.getS("draw.width")).toBe(6);
    set("draw.width", "abc"); expect(m.S.getS("draw.width")).toBe(6); // rejected, unchanged
    set("chart.up", "red"); expect(m.S.getS("chart.up")).toBe("#0ecb81");
    set("chart.up", "#ff0000"); set("sr.nSupport", 5);
    expect(JSON.parse(mem.get("of.settings.v1")!).values["chart.up"]).toBe("#ff0000");
    resetCat("Chart Settings"); expect(m.S.getS("chart.up")).toBe("#0ecb81"); expect(m.S.getS("sr.nSupport")).toBe(5); // other categories untouched
  });
  it("bridged settings write through to the existing stores (single source of truth)", () => {
    m.S.useSettings.getState().set("sr.walls", false); expect(m.M.useStore.getState().srOverlays.walls).toBe(false); expect(m.S.getS("sr.walls")).toBe(false);
    m.S.useSettings.getState().set("liq.clusters", false); expect(m.M.useStore.getState().liqOverlays.clusters).toBe(false);
    m.S.useSettings.getState().set("ws.view", "split"); expect(m.M.useStore.getState().view).toBe("split");
  });
  it("each feature switch is independent (toggling one leaves the others)", () => {
    const g = m.S.useSettings.getState();
    g.set("abs.show", false); expect(m.S.getS("abs.calc")).toBe(true); expect(m.S.getS("abs.alert")).toBe(false);
    g.set("abs.calc", false); expect(m.S.getS("div.calc")).toBe(true); expect(m.S.getS("abs.show")).toBe(false);
  });
  it("multi-select rejects unknown options", () => {
    m.S.useSettings.getState().set("lt.sides", ["buy", "bogus"]); expect(m.S.getS("lt.sides")).toEqual(["buy"]);
  });
  it("export → reset → import restores values and indicators; bad files rejected", () => {
    const g = m.S.useSettings.getState();
    g.set("draw.risk", 2.5); m.I.useIndicators.getState().add("rsi"); const json = g.exportJson();
    g.resetAll(); m.I.useIndicators.getState().replaceAll([]); expect(m.S.getS("draw.risk")).toBe(1);
    expect(g.importJson(json).ok).toBe(true); expect(m.S.getS("draw.risk")).toBe(2.5); expect(m.I.useIndicators.getState().list.map((i) => i.id)).toEqual(["rsi"]);
    expect(g.importJson("nope").ok).toBe(false); expect(g.importJson(JSON.stringify({ kind: "x" })).ok).toBe(false);
  });
  it("tampered stored values are ignored on import", () => {
    m.S.useSettings.getState().importJson(JSON.stringify({ kind: "of-settings", values: { "draw.width": 1e9, "evil.key": 1, "chart.bg": "javascript:1" } }));
    expect(m.S.getS("draw.width")).toBe(6); expect(m.S.getS("chart.bg")).toBe("#0b0e11");
  });
});

describe("workspace presets", () => {
  it("order-flow presets switch profile/level/footprint features on, and Clean Chart switches them all off again", () => {
    const g = m.S.useSettings.getState();
    g.applyPreset("Auction Market Theory");
    expect(m.S.getS("vp.session")).toBe(true); expect(m.S.getS("lv.ib")).toBe(true); expect(m.S.getS("ws.rightMode")).toBe("both"); expect(m.S.getS("ws.view")).toBe("footprint");
    g.applyPreset("Footprint Analysis"); expect(m.S.getS("of.stackedMarks")).toBe(true); expect(m.S.getS("vp.session")).toBe(false); expect(m.S.getS("lv.ib")).toBe(false);
    g.applyPreset("Clean Chart"); for (const k of ["vp.visible", "of.stackedMarks", "lv.pd"]) expect(m.S.getS(k)).toBe(false);
    expect(m.S.getS("ws.view")).toBe("chart");
  });
  it("ships the required presets and applies layout + indicators", () => {
    expect(Object.keys(m.S.BUILTIN_PRESETS)).toEqual(["Clean Chart", "Multi-Indicator Analysis", "Scalping", "Order Flow", "Footprint Analysis", "Auction Market Theory", "Liquidity Analysis", "Liquidation Analysis", "Technical Analysis", "Full Dashboard"]);
    const g = m.S.useSettings.getState();
    g.applyPreset("Technical Analysis");
    expect(m.S.getS("ws.showBook")).toBe(false); expect(m.S.getS("sr.zones")).toBe(false); expect(m.I.useIndicators.getState().list.map((i) => i.id)).toEqual(["ema", "sma", "rsi", "macd", "bb"]);
    g.applyPreset("Liquidation Analysis"); expect(m.S.getS("ws.tab")).toBe("liq"); expect(m.S.getS("liq.zones")).toBe(true); expect(m.I.useIndicators.getState().list).toEqual([]);
    g.applyPreset("Order Flow"); expect(m.S.getS("ws.view")).toBe("split");
  });
  it("presets do not touch unrelated user preferences", () => {
    const g = m.S.useSettings.getState(); g.set("chart.up", "#123456"); g.set("abs.deltaZ", 3);
    for (const n of Object.keys(m.S.BUILTIN_PRESETS)) g.applyPreset(n);
    expect(m.S.getS("chart.up")).toBe("#123456"); expect(m.S.getS("abs.deltaZ")).toBe(3);
  });
  it("custom presets snapshot the workspace, survive reload, and built-ins stay editable via override", () => {
    const g = m.S.useSettings.getState();
    g.applyPreset("Scalping"); g.set("ws.showBook", false); g.savePreset("Scalping"); // edit built-in
    g.applyPreset("Full Dashboard"); expect(m.S.getS("ws.showBook")).toBe(true);
    g.applyPreset("Scalping"); expect(m.S.getS("ws.showBook")).toBe(false);
    expect(JSON.parse(mem.get("of.settings.v1")!).presets.Scalping.values["ws.showBook"]).toBe(false);
    g.resetPreset("Scalping"); g.applyPreset("Scalping"); expect(m.S.getS("ws.showBook")).toBe(true); // override removed -> built-in again
  });
});

describe("indicator store", () => {
  it("add / param clamp / template save + load / persistence", () => {
    const I = m.I.useIndicators.getState();
    I.add("ema"); I.add("ema"); const [a, b] = m.I.useIndicators.getState().list; expect(a.uid).not.toBe(b.uid);
    I.setParam(a.uid, "len", 9999); expect(m.I.useIndicators.getState().list[0].params.len).toBe(500);
    I.saveTemplate("mine"); I.replaceAll([]); I.loadTemplate("mine"); expect(m.I.useIndicators.getState().list.length).toBe(2);
    expect(JSON.parse(mem.get("of.indicators.v1")!).length).toBe(2);
  });
});
