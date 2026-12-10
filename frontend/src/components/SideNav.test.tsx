import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ROUTES } from "../lib/router";

const mem = new Map<string, string>();
let fail = false; // simulates blocked storage (private mode / quota)
Object.assign(globalThis, {
  localStorage: {
    getItem: (k: string) => { if (fail) throw new Error("blocked"); return mem.get(k) ?? null; },
    setItem: (k: string, v: string) => { if (fail) throw new Error("quota"); mem.set(k, v); },
    removeItem: (k: string) => void mem.delete(k),
  },
});

let M: typeof import("./SideNav");
beforeAll(async () => { M = await import("./SideNav"); });
beforeEach(() => { mem.clear(); fail = false; });

const html = (collapsed: boolean, route: (typeof ROUTES)[number]["path"] | null = "/market") =>
  renderToStaticMarkup(createElement(M.default, { route, collapsed, onToggle: () => {} }));

describe("SideNav", () => {
  it("expanded: full width, visible labels, 'Collapse' toggle", () => {
    const h = html(false);
    expect(h).toContain("w-48"); expect(h).not.toContain("w-12");
    expect(h).toContain('aria-expanded="true"'); expect(h).toContain('aria-label="Collapse sidebar"'); expect(h).toContain(">Collapse<");
    for (const r of ROUTES) expect(h).toContain(`class="truncate">${r.label}<`);
  });
  it("collapsed: icon rail, labels kept for screen readers + tooltips, 'Expand' toggle", () => {
    const h = html(true);
    expect(h).toContain("w-12"); expect(h).not.toContain("w-48");
    expect(h).toContain('aria-expanded="false"'); expect(h).toContain('aria-label="Expand sidebar"'); expect(h).not.toContain(">Collapse<");
    for (const r of ROUTES) { expect(h).toContain(`class="sr-only">${r.label}<`); expect(h).toContain(`title="${r.label}"`); expect(h).toContain(`href="${r.path}"`); }
  });
  it("every route stays reachable in both states and only the active one is highlighted", () => {
    for (const c of [false, true]) {
      const h = html(c, "/orderflow");
      expect(h.match(/href="/g)).toHaveLength(ROUTES.length);
      expect(h.match(/border-accent/g)).toHaveLength(1);
    }
    expect(html(true, null)).not.toContain("border-accent");
  });
});

describe("SideNav toggle", () => {
  const toggleOf = (collapsed: boolean, onToggle: () => void) => {
    const nav = M.default({ route: "/", collapsed, onToggle }) as ReactElement<{ children: ReactElement<{ onClick: () => void }>[] }>;
    return nav.props.children[0].props.onClick;
  };
  it("the first control calls onToggle, from both states", () => {
    for (const c of [false, true]) { let n = 0; toggleOf(c, () => n++)(); expect(n).toBe(1); }
  });
});

describe("nav collapse persistence", () => {
  it("defaults to expanded and round-trips", () => {
    expect(M.loadNavCollapsed()).toBe(false);
    M.saveNavCollapsed(true); expect(mem.get(M.NAV_KEY)).toBe("1"); expect(M.loadNavCollapsed()).toBe(true);
    M.saveNavCollapsed(false); expect(M.loadNavCollapsed()).toBe(false);
  });
  it("garbage in storage means expanded", () => {
    mem.set(M.NAV_KEY, "yes"); expect(M.loadNavCollapsed()).toBe(false);
  });
  it("blocked storage never throws: load falls back to expanded, save is a no-op", () => {
    fail = true; vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(M.loadNavCollapsed()).toBe(false);
    expect(() => M.saveNavCollapsed(true)).not.toThrow();
  });
});
