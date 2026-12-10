import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react", async (orig) => ({
  ...(await orig<typeof import("react")>()),
  useSyncExternalStore: (sub: (cb: () => void) => () => void, get: () => string) => { sub(() => {})(); return get(); },
}));
import { Link, navigate, usePathname } from "./router";

const listeners = new Map<string, () => void>();
const loc = { pathname: "/" };

beforeEach(() => {
  loc.pathname = "/"; listeners.clear();
  vi.stubGlobal("location", loc);
  vi.stubGlobal("history", { pushState: vi.fn((_s: unknown, _t: string, p: string) => { loc.pathname = p; }) });
  vi.stubGlobal("PopStateEvent", class { constructor(public type: string) {} });
  vi.stubGlobal("addEventListener", (t: string, h: () => void) => void listeners.set(t, h));
  vi.stubGlobal("removeEventListener", (t: string, h: () => void) => { if (listeners.get(t) === h) listeners.delete(t); });
  vi.stubGlobal("dispatchEvent", vi.fn((e: { type: string }) => { listeners.get(e.type)?.(); return true; }));
});
afterEach(() => vi.unstubAllGlobals());

describe("navigate / usePathname", () => {
  it("pushes history and fires popstate; same path is a no-op", () => {
    navigate("/market");
    expect(history.pushState).toHaveBeenCalledWith(null, "", "/market");
    expect(dispatchEvent).toHaveBeenCalledTimes(1);
    navigate("/market");
    expect(history.pushState).toHaveBeenCalledTimes(1);
  });
  it("usePathname subscribes to popstate, unsubscribes, and reads the current pathname", () => {
    loc.pathname = "/orderbook";
    expect(usePathname()).toBe("/orderbook");
    expect(listeners.size).toBe(0); // the mocked hook subscribed then cleaned up
  });
});

describe("Link", () => {
  const ev = (o: Partial<{ defaultPrevented: boolean; button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }> = {}) =>
    ({ defaultPrevented: false, button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, preventDefault: vi.fn(), ...o });
  const click = (e: ReturnType<typeof ev>) => {
    const el = Link({ to: "/history", className: "c", title: "t", children: "x" });
    (el.props as { onClick: (e: unknown) => void }).onClick(e);
    return el;
  };
  it("renders a real anchor and navigates on a plain left click", () => {
    const e = ev(), el = click(e);
    expect(el.type).toBe("a"); expect(el.props).toMatchObject({ href: "/history", className: "c", title: "t" });
    expect(e.preventDefault).toHaveBeenCalled(); expect(loc.pathname).toBe("/history");
  });
  it("leaves modified / non-left / already-handled clicks to the browser", () => {
    for (const o of [{ defaultPrevented: true }, { button: 1 }, { metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }]) {
      const e = ev(o); click(e);
      expect(e.preventDefault).not.toHaveBeenCalled(); expect(loc.pathname).toBe("/");
    }
  });
});
