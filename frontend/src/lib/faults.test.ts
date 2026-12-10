import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installGlobalHandlers, useFaults } from "./faults";

type Handler = (e: unknown) => void;
const handlers = new Map<string, Handler>();

beforeEach(() => {
  handlers.clear();
  vi.stubGlobal("window", {
    addEventListener: (t: string, h: Handler) => void handlers.set(t, h),
    removeEventListener: (t: string, h: Handler) => { if (handlers.get(t) === h) handlers.delete(t); },
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  useFaults.setState({ list: [] });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("useFaults", () => {
  it("de-duplicates by message, keeps the newest 4 and dismisses by id", () => {
    const { push, dismiss } = useFaults.getState();
    push("a"); push("a");
    expect(useFaults.getState().list).toHaveLength(1);
    for (const m of ["b", "c", "d", "e"]) push(m);
    expect(useFaults.getState().list.map((f) => f.msg)).toEqual(["b", "c", "d", "e"]);
    dismiss(useFaults.getState().list[0].id);
    expect(useFaults.getState().list.map((f) => f.msg)).toEqual(["c", "d", "e"]);
  });
});

describe("installGlobalHandlers", () => {
  it("surfaces window errors (own message, or fallback text) and logs them", () => {
    const off = installGlobalHandlers();
    handlers.get("error")!({ error: new Error("x"), message: "boom" });
    handlers.get("error")!({ error: undefined, message: "" });
    expect(useFaults.getState().list.map((f) => f.msg)).toEqual(["boom", "Unexpected error"]);
    expect(console.error).toHaveBeenCalledTimes(2);
    off();
  });
  it("surfaces unhandled rejections for Error and non-Error reasons", () => {
    installGlobalHandlers();
    handlers.get("unhandledrejection")!({ reason: new Error("nope") });
    handlers.get("unhandledrejection")!({ reason: "plain" });
    expect(useFaults.getState().list.map((f) => f.msg)).toEqual(["Unhandled promise rejection: nope", "Unhandled promise rejection: plain"]);
  });
  it("returns an uninstaller that removes both listeners", () => {
    const off = installGlobalHandlers();
    expect(handlers.size).toBe(2);
    off();
    expect(handlers.size).toBe(0);
  });
});
