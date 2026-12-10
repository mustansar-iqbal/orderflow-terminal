import { describe, expect, it, vi } from "vitest";

const hook = vi.hoisted(() => ({ unsub: () => {}, value: undefined as unknown, cb: undefined as undefined | (() => void) }));
vi.mock("react", () => ({
  useSyncExternalStore: (sub: (cb: () => void) => () => void, get: () => unknown) => { hook.unsub = sub(hook.cb!); hook.value = get(); return hook.value; },
}));
import { setHoverLine, useHoverLine } from "./hoverLine";

describe("hoverLine", () => {
  it("notifies subscribers only when the value changes, and stops after unsubscribe", () => {
    hook.cb = vi.fn();
    expect(useHoverLine()).toBeNull();
    setHoverLine(5);
    expect(hook.cb).toHaveBeenCalledTimes(1);
    expect(useHoverLine()).toBe(5);
    setHoverLine(5);
    expect(hook.cb).toHaveBeenCalledTimes(1); // unchanged value: no extra notification
    hook.unsub();
    setHoverLine(null);
    expect(hook.cb).toHaveBeenCalledTimes(1);
  });
});
