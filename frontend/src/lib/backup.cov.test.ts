import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mem = new Map<string, string>();
let failSet: (k: string, v: string) => boolean = () => false;
let keyList: (string | null)[] | null = null;
let ghostKey = false; // key() lists a key whose value getItem cannot find
vi.stubGlobal("localStorage", {
  getItem: (k: string) => (ghostKey && k === "ghost" ? null : mem.get(k) ?? null),
  setItem: (k: string, v: string) => { if (failSet(k, v)) throw new Error("QuotaExceeded"); mem.set(k, v); },
  removeItem: (k: string) => void mem.delete(k),
  key: (i: number) => (keyList ? keyList[i] ?? null : [...mem.keys()][i] ?? null),
  get length() { return keyList ? keyList.length : mem.size; },
});
import { deleteBackup, listBackups, makeBackup } from "./backup";

beforeEach(() => { mem.clear(); failSet = () => false; keyList = null; ghostKey = false; vi.spyOn(console, "warn").mockImplementation(() => {}); });
afterEach(() => vi.restoreAllMocks());

describe("backup edge cases", () => {
  it("ignores stored backups that are not an array or are malformed", () => {
    mem.set("of.backups.v1", JSON.stringify({ not: "array" })); expect(listBackups()).toEqual([]);
    mem.set("of.backups.v1", JSON.stringify([null, { id: 1, data: {} }, { id: "a" }, { id: "b", data: "x" }, { id: "ok", at: 1, reason: "r", data: { k: "v" } }]));
    expect(listBackups().map((b) => b.id)).toEqual(["ok"]);
  });
  it("makeBackup returns null when there is nothing to snapshot", () => {
    expect(makeBackup("empty")).toBeNull();
    keyList = [null, ""]; // storage reports keys that are null / empty
    expect(makeBackup("empty")).toBeNull();
  });
  it("snapshots an unreadable value as an empty string", () => {
    keyList = ["ghost"]; ghostKey = true;
    expect(makeBackup("ghost")?.data).toEqual({ ghost: "" });
  });
  it("drops the oldest backups until the write fits, and gives up (null + warning) when nothing fits", () => {
    mem.set("a", "1"); makeBackup("one");
    mem.set("a", "2"); makeBackup("two");
    mem.set("a", "3");
    failSet = (k, v) => k === "of.backups.v1" && (JSON.parse(v) as unknown[]).length > 1; // only room for one backup
    expect(makeBackup("three")?.reason).toBe("three");
    expect(listBackups().map((b) => b.reason)).toEqual(["three"]);
    mem.set("a", "4");
    failSet = (k) => k === "of.backups.v1";
    expect(makeBackup("four")).toBeNull();
    expect(console.warn).toHaveBeenCalledWith("backup could not be stored (storage full)");
  });
  it("deleteBackup tolerates an unknown id", () => {
    mem.set("a", "1"); const b = makeBackup("one")!;
    mem.set("a", "2"); makeBackup("two");
    deleteBackup("nope"); expect(listBackups()).toHaveLength(2);
    deleteBackup(b.id); expect(listBackups().map((x) => x.reason)).toEqual(["two"]);
  });
});
