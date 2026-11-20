import { beforeEach, describe, expect, it } from "vitest";

const mem = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => void mem.set(k, v), removeItem: (k) => void mem.delete(k), clear: () => mem.clear(),
  key: (i) => [...mem.keys()][i] ?? null, get length() { return mem.size; },
} as Storage;
const B = await import("./backup");
beforeEach(() => mem.clear());

describe("backup / restore", () => {
  it("snapshots every key except itself, skips identical snapshots, restores exactly and is itself undoable", () => {
    mem.set("of.indicators.v1", "[28 indicators]"); mem.set("of.drawings.v1", "{drawings}");
    expect(B.makeBackup("a")).not.toBeNull();
    expect(B.makeBackup("same")).toBeNull();
    mem.set("of.indicators.v1", "[]"); mem.set("junk", "x"); // "destructive" change
    const good = B.listBackups().find((b) => b.reason === "a")!;
    expect(Object.keys(good.data).sort()).toEqual(["of.drawings.v1", "of.indicators.v1"]);
    expect(B.restoreBackup(good.id)).toBe(true);
    expect(mem.get("of.indicators.v1")).toBe("[28 indicators]"); expect(mem.has("junk")).toBe(false);
    const undo = B.listBackups().find((b) => b.reason === "before restore")!; // the damaged state was kept too
    expect(undo.data["of.indicators.v1"]).toBe("[]");
    expect(B.restoreBackup("missing")).toBe(false);
  });
  it("keeps only the newest 20, tolerates corrupt storage, and deletes", () => {
    for (let i = 0; i < 25; i++) { mem.set("k", String(i)); B.makeBackup(`b${i}`); }
    const l = B.listBackups(); expect(l).toHaveLength(20); expect(l[0].reason).toBe("b24");
    B.deleteBackup(l[0].id); expect(B.listBackups()).toHaveLength(19);
    mem.set("of.backups.v1", "{not json"); expect(B.listBackups()).toEqual([]);
  });
  it("destructive store actions take a backup first", async () => {
    mem.set("of.indicators.v1", JSON.stringify([{ id: "ema" }]));
    const { useIndicators } = await import("./indicators/store");
    useIndicators.getState().replaceAll([]);
    expect(B.listBackups().some((b) => b.reason === "before indicator list replaced" && b.data["of.indicators.v1"].includes("ema"))).toBe(true);
  });
});
