import { beforeAll, beforeEach, describe, expect, it } from "vitest";

const mem = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => void mem.set(k, v), removeItem: (k) => void mem.delete(k), clear: () => mem.clear(), key: () => null, length: 0,
};
type Mods = { I: typeof import("./store"); L: typeof import("./layout"); P: typeof import("./panes"); X: typeof import(".") ; S: typeof import("../settings/store") };
let m: Mods;
beforeAll(async () => { m = { I: await import("./store"), L: await import("./layout"), P: await import("./panes"), X: await import("."), S: await import("../settings/store") }; });
beforeEach(() => { mem.clear(); m.L.useIndLayout.getState().reset(); m.I.useIndicators.getState().replaceAll([]); });

const st = () => m.I.useIndicators.getState();
const add = (...ids: string[]) => { ids.forEach((id) => st().add(id)); return st().list; };

describe("pane model", () => {
  it("defaults: price indicators on the chart, everything else in its own pane", () => {
    const l = add("ema", "rsi", "macd");
    expect(l.map((i) => i.pane === "main")).toEqual([true, false, false]);
    expect(new Set(l.map((i) => i.pane)).size).toBe(3);
  });
  it("compatible indicators share a pane; incompatible ones are refused", () => {
    const [, rsi, macd] = add("ema", "rsi", "macd"), stoch = (st().add("stoch"), st().list[3]);
    st().setPane(stoch.uid, rsi.pane);
    expect(st().list.find((i) => i.uid === stoch.uid)!.pane).toBe(rsi.pane);
    st().setPane(macd.uid, rsi.pane); // macd on a 0-100 axis is meaningless
    expect(st().list.find((i) => i.uid === macd.uid)!.pane).not.toBe(rsi.pane);
    st().setPane(rsi.uid, "main"); // oscillator cannot go on the price scale
    expect(st().list.find((i) => i.uid === rsi.uid)!.pane).not.toBe("main");
  });
  it("overlay can move to a pane and back", () => {
    const [ema] = add("ema");
    st().setPane(ema.uid, "new"); const p = st().list[0].pane; expect(p).not.toBe("main");
    st().setPane(ema.uid, "main"); expect(st().list[0].pane).toBe("main");
  });
  it("normalize rejects tampered pane ids and misfit sharing", () => {
    const n = m.X.normalizeInstance({ ...m.X.newInstance("rsi"), pane: "main" })!; expect(n.pane).not.toBe("main");
    expect(m.X.normalizeInstance({ ...m.X.newInstance("rsi"), pane: "<script>" })!.pane).toMatch(/^pane-/);
    const a = m.X.newInstance("rsi"), b = { ...m.X.newInstance("macd"), pane: a.pane };
    st().replaceAll([a, b]); expect(st().list[1].pane).not.toBe(a.pane);
  });
  it("duplicate, drag reorder, pane reorder", () => {
    const [ema, rsi, macd] = add("ema", "rsi", "macd");
    st().duplicate(rsi.uid); expect(st().list.map((i) => i.id)).toEqual(["ema", "rsi", "rsi", "macd"]);
    st().reorder(macd.uid, ema.uid); expect(st().list[0].uid).toBe(macd.uid);
    st().movePane(macd.pane, 1); expect(m.P.groupPanes(st().list).panes[0].members[0].id).toBe("rsi");
    expect(m.P.groupPanes(st().list).panes.at(-1)!.id).toBe(macd.pane);
  });
  it("sizes and collapse persist, are pruned with their pane, and reset restores defaults without removing indicators", () => {
    const [, rsi] = add("ema", "rsi"), L = m.L.useIndLayout.getState();
    L.setH(rsi.pane, 222); L.toggle(rsi.pane);
    expect(JSON.parse(mem.get("of.indlayout.v1")!)).toEqual({ h: { [rsi.pane]: 222 }, collapsed: { [rsi.pane]: true }, hidden: {}, custom: [] });
    st().resetLayout(); expect(m.L.useIndLayout.getState().h).toEqual({}); expect(st().list).toHaveLength(2);
    L.setH(rsi.pane, 100); st().remove(rsi.uid); expect(m.L.useIndLayout.getState().h).toEqual({});
  });
  it("clampH honours settings bounds even when min > max or value is junk", () => {
    expect(m.P.clampH(10, 60, 400, 130)).toBe(60); expect(m.P.clampH(900, 60, 400, 130)).toBe(400);
    expect(m.P.clampH(NaN, 60, 400, 130)).toBe(130); expect(m.P.clampH(100, 300, 200, 130)).toBe(200);
  });
});

describe("custom panes, hidden panes, single-indicator templates", () => {
  it("a custom pane survives while empty, accepts a compatible indicator, and deleting it keeps the indicator", () => {
    const [, rsi, macd] = add("ema", "rsi", "macd"), id = st().addPane(), L = () => m.L.useIndLayout.getState();
    expect(m.P.groupPanes(st().list, L().custom).panes.at(-1)).toEqual({ id, members: [] });
    st().setPane(rsi.uid, id); expect(st().list.find((i) => i.uid === rsi.uid)!.pane).toBe(id);
    st().setPane(macd.uid, id); expect(st().list.find((i) => i.uid === macd.uid)!.pane).not.toBe(id); // other scale family
    L().setH(id, 180); L().toggleHidden(id);
    expect(JSON.parse(mem.get("of.indlayout.v1")!)).toMatchObject({ custom: [id], hidden: { [id]: true }, h: { [id]: 180 } });
    st().deletePane(id);
    expect(st().list).toHaveLength(3); expect(st().list.find((i) => i.uid === rsi.uid)!.pane).not.toBe(id);
    expect(L().custom).toEqual([]); expect(L().hidden).toEqual({}); expect(L().h).toEqual({});
  });
  it("hidden/custom ids from tampered storage are sanitised", () => {
    m.L.useIndLayout.getState().replace({ custom: ["ok-1", "<img>", 5], hidden: { a: true, b: 1 }, h: { a: "x" } });
    const l = m.L.useIndLayout.getState(); expect(l.custom).toEqual(["ok-1"]); expect(l.hidden).toEqual({ a: true }); expect(l.h).toEqual({});
  });
  it("a single-indicator template is added without touching the rest of the list", () => {
    const [ema] = add("ema", "rsi"); st().setParam(ema.uid, "len", 55); st().patch(ema.uid, { colors: { line: "#112233" } });
    st().saveTemplate("slow ema", ema.uid); expect(st().templates["slow ema"]).toHaveLength(1);
    const before = st().list.map((i) => i.uid); st().loadTemplate("slow ema", true);
    expect(st().list).toHaveLength(3); expect(st().list.slice(0, 2).map((i) => i.uid)).toEqual(before);
    const added = st().list[2]; expect(added.params.len).toBe(55); expect(added.uid).not.toBe(ema.uid); expect(added.pane).toBe("main");
  });
});

describe("layout presets", () => {
  it("Multi-Indicator Analysis runs 11 indicators with RSI+Stoch sharing a pane, and saved presets keep sizes", () => {
    const g = m.S.useSettings.getState(); g.applyPreset("Multi-Indicator Analysis");
    const l = st().list, { main, panes } = m.P.groupPanes(l);
    expect(l.length).toBeGreaterThanOrEqual(10); expect(main.length).toBe(5);
    expect(panes.find((p) => p.members.length === 2)!.members.map((i) => i.id)).toEqual(["rsi", "stoch"]);
    const sized = panes[0].id; m.L.useIndLayout.getState().setH(sized, 200);
    g.savePreset("mine"); m.L.useIndLayout.getState().reset(); g.applyPreset("Clean Chart"); g.applyPreset("mine");
    expect(Object.values(m.L.useIndLayout.getState().h)).toContain(200);
  });
});

describe("fitHeights", () => {
  it("leaves heights alone when they fit, shrinks proportionally toward min otherwise, never below min", () => {
    expect(m.P.fitHeights([130, 130], 60, 300)).toEqual([130, 130]);
    expect(m.P.fitHeights([130, 130], 60, 200)).toEqual([100, 100]);
    expect(m.P.fitHeights([200, 100], 60, 200)).toEqual([122, 78]);
    const r = m.P.fitHeights([130, 130, 130], 60, 100);
    expect(r).toEqual([60, 60, 60]); // can't fit -> floor at min, stack scrolls
  });
});
