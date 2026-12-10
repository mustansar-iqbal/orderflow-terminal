import { afterEach, describe, expect, it, vi } from "vitest";

const mem = new Map<string, string>();
const store = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
vi.stubGlobal("localStorage", store);
afterEach(() => mem.clear());

/** Fresh module instance so `loadDrawer()` re-reads whatever the test put in storage. */
const load = async () => { vi.resetModules(); return import("./ui"); };

describe("drawer prefs", () => {
  it("loads defaults when nothing is stored", async () => {
    const { useUi, DRAWER_W } = await load();
    expect(useUi.getState().drawer).toEqual({ mode: "float", w: DRAWER_W.def, collapsed: false });
  });
  it("loads and clamps stored prefs (width, mode, collapsed)", async () => {
    mem.set("of.drawer.v1", JSON.stringify({ mode: "dock", w: 9999, collapsed: true }));
    expect((await load()).useUi.getState().drawer).toEqual({ mode: "dock", w: 720, collapsed: true });
    mem.set("of.drawer.v1", JSON.stringify({ mode: "weird", w: 10, collapsed: "yes" }));
    expect((await load()).useUi.getState().drawer).toEqual({ mode: "float", w: 300, collapsed: false });
    mem.set("of.drawer.v1", JSON.stringify({ w: "abc" }));
    expect((await load()).useUi.getState().drawer.w).toBe(380); // non-numeric width -> default
  });
  it("falls back to defaults on corrupt storage", async () => {
    mem.set("of.drawer.v1", "{nope");
    expect((await load()).useUi.getState().drawer).toEqual({ mode: "float", w: 380, collapsed: false });
  });
});

describe("useUi actions", () => {
  it("open / close toggle modals; settings keeps the search query", async () => {
    const { useUi } = await load(), s = () => useUi.getState();
    s().open("settings", "grid"); expect(s()).toMatchObject({ settings: true, settingsQuery: "grid" });
    s().open("settings"); expect(s().settingsQuery).toBe("");
    s().open("ind"); expect(s().ind).toBe(true);
    s().close("ind"); s().close("settings"); expect(s()).toMatchObject({ ind: false, settings: false });
  });
  it("setDrawer merges, clamps and persists; a failing storage only warns", async () => {
    const { useUi } = await load(), s = () => useUi.getState();
    s().setDrawer({ mode: "dock", w: 5000 });
    expect(s().drawer).toEqual({ mode: "dock", w: 720, collapsed: false });
    expect(JSON.parse(mem.get("of.drawer.v1")!)).toEqual(s().drawer);
    s().setDrawer({ collapsed: true }); expect(s().drawer.w).toBe(720); // width kept when not provided
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal("localStorage", { ...store, setItem: () => { throw new Error("full"); } });
    s().setDrawer({ w: 400 });
    expect(warn).toHaveBeenCalled(); expect(s().drawer.w).toBe(400);
    vi.stubGlobal("localStorage", store); warn.mockRestore();
  });
  it("setTab and edit (expanding a collapsed drawer)", async () => {
    const { useUi } = await load(), s = () => useUi.getState();
    s().setTab("library"); expect(s().tab).toBe("library");
    s().setDrawer({ collapsed: true });
    s().edit("u1");
    expect(s()).toMatchObject({ ind: true, tab: "active", editUid: "u1" }); expect(s().drawer.collapsed).toBe(false);
    s().edit(null); expect(s().editUid).toBeNull();
  });
});
