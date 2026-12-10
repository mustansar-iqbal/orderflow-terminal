import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../backup", () => ({ makeBackup: vi.fn() }));

const KEY = "of.drawings.v1";
const IV = 60000;
let mem: Map<string, string>, setItemFails: boolean;

const fresh = async () => { vi.resetModules(); return import("./store"); };
const pts = [{ t: IV, p: 100 }, { t: 2 * IV, p: 110 }];

beforeEach(() => {
  mem = new Map(); setItemFails = false;
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { if (setItemFails) throw new Error("quota"); mem.set(k, v); },
    removeItem: (k: string) => void mem.delete(k),
  });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("persistence", () => {
  it("loads a stored db and ignores objects missing sets/active", async () => {
    const db = { active: { BTC: "Swing" }, sets: { BTC: { Swing: [] } } };
    mem.set(KEY, JSON.stringify(db));
    expect((await fresh()).useDrawings.getState().db).toEqual(db);
    for (const bad of [{ sets: {} }, { active: {} }, 5, null]) {
      mem.set(KEY, JSON.stringify(bad));
      expect((await fresh()).useDrawings.getState().db).toEqual({ active: {}, sets: {} });
    }
  });
  it("tolerates corrupt JSON and a missing localStorage", async () => {
    mem.set(KEY, "{bad");
    expect((await fresh()).useDrawings.getState().db).toEqual({ active: {}, sets: {} }); expect(console.warn).toHaveBeenCalledWith("drawings: corrupt storage ignored", expect.any(SyntaxError));
    vi.stubGlobal("localStorage", undefined);
    expect((await fresh()).useDrawings.getState().db).toEqual({ active: {}, sets: {} });
  });
  it("a failing write is reported but never throws", async () => {
    const { useDrawings, makeDrawing } = await fresh();
    useDrawings.getState().setSymbol("BTC"); setItemFails = true;
    expect(() => useDrawings.getState().add(makeDrawing("trend", pts, "1m"))).not.toThrow();
    expect(console.warn).toHaveBeenCalledWith("drawings: persist failed", expect.any(Error)); expect(useDrawings.getState().list()).toHaveLength(1);
  });
});

describe("store actions", () => {
  const setup = async () => {
    const m = await fresh(); const st = () => m.useDrawings.getState();
    st().setSymbol("BTC");
    return { ...m, st, mk: (tool = "trend") => m.makeDrawing(tool, pts, "1m") };
  };
  it("defaults before anything is stored", async () => {
    const { st } = await setup();
    expect(st().setName()).toBe("Default"); expect(st().setNames()).toEqual(["Default"]); expect(st().list()).toEqual([]);
  });
  it("uses the Default set when sets exist but no active name is stored", async () => {
    const { useDrawings, makeDrawing } = await setup();
    const d = makeDrawing("trend", pts, "1m");
    useDrawings.setState({ db: { active: {}, sets: { BTC: { Default: [d] } } } });
    expect(useDrawings.getState().list()).toEqual([d]);
  });
  it("live edits fall back to the Default set name", async () => {
    const { st, mk } = await setup();
    const d = mk(); st().live([d]);
    expect(st().db.sets.BTC.Default).toEqual([d]);
  });
  it("patch can skip history; patching one drawing leaves the others untouched", async () => {
    const { st, mk } = await setup();
    const a = mk(), b = mk("rect"); st().add(a); st().add(b);
    const pastLen = st().past.length;
    st().patch(a.id, { hidden: true }, false);
    expect(st().list().map((d) => d.hidden)).toEqual([true, false]); expect(st().past).toHaveLength(pastLen);
  });
  it("endDrag without a change (or without a snapshot) records no undo step", async () => {
    const { st, mk } = await setup();
    st().add(mk()); const n = st().past.length;
    st().endDrag(); expect(st().past).toHaveLength(n);
    st().snapshot(); st().endDrag(); expect(st().past).toHaveLength(n);
    st().snapshot(); st().live(st().list().map((d) => ({ ...d }))); st().endDrag(); expect(st().past).toHaveLength(n);
  });
  it("remove ignores empty / fully-locked requests", async () => {
    const { st, mk } = await setup();
    const a = mk(); st().add(a); st().remove([]); expect(st().list()).toHaveLength(1);
    st().patch(a.id, { locked: true }); st().remove([a.id]); expect(st().list()).toHaveLength(1);
  });
  it("select replaces or extends the selection", async () => {
    const { st } = await setup();
    st().select(["a"]); st().select(["b", "a"], true); expect(st().selected).toEqual(["a", "b"]); st().select(["c"]); expect(st().selected).toEqual(["c"]);
  });
  it("undo/redo/paste are no-ops on empty history / clipboard", async () => {
    const { st } = await setup();
    st().undo(); st().redo(); st().paste(1, 1); expect(st().list()).toEqual([]); expect(st().past).toEqual([]); expect(st().future).toEqual([]);
  });
  it("createSet rejects blank and duplicate names; switchSet changes the active set", async () => {
    const { st } = await setup();
    st().createSet("  "); expect(st().setNames()).toEqual(["Default"]);
    st().createSet("A"); st().createSet("A"); expect(st().setNames()).toEqual(["Default", "A"]); expect(st().setName()).toBe("A");
    st().switchSet("Default"); expect(st().setName()).toBe("Default");
  });
  it("renameSet renames the active set and refuses blank / same / taken names", async () => {
    const { st, mk } = await setup();
    st().add(mk()); st().createSet("B"); st().switchSet("Default");
    st().renameSet(" "); st().renameSet("Default"); st().renameSet("B"); expect(st().setNames()).toEqual(["Default", "B"]);
    st().renameSet("  Main "); expect(st().setName()).toBe("Main"); expect(st().list()).toHaveLength(1); expect(st().setNames()).toEqual(["Default", "B", "Main"]);
    expect(st().db.sets.BTC.Default).toBeUndefined();
  });
  it("renameSet on a symbol without sets creates an empty set", async () => {
    const { st } = await setup();
    st().renameSet("Fresh"); expect(st().setName()).toBe("Fresh"); expect(st().list()).toEqual([]);
  });
  it("hide-all / lock-all toggle", async () => {
    const { st } = await setup();
    st().toggleHideAll(); st().toggleLockAll(); expect(st()).toMatchObject({ hideAll: true, lockAll: true });
    st().toggleHideAll(); st().toggleLockAll(); expect(st()).toMatchObject({ hideAll: false, lockAll: false });
  });
  it("importJson turns a non-Error throw into a generic message", async () => {
    const { st } = await setup();
    vi.spyOn(JSON, "parse").mockImplementation(() => { throw "weird"; });
    expect(st().importJson("{}")).toEqual({ ok: false, error: "invalid JSON" });
  });
});
