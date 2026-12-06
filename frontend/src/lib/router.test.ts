import { describe, expect, it } from "vitest";
import { matchRoute, ROUTES } from "./router";

describe("matchRoute", () => {
  it("maps every nav path (and tolerates a trailing slash)", () => {
    expect(ROUTES).toHaveLength(11);
    for (const r of ROUTES) { expect(matchRoute(r.path)).toBe(r.path); if (r.path !== "/") expect(matchRoute(`${r.path}/`)).toBe(r.path); }
  });
  it("unknown paths are null (404 page), never a silent redirect", () => { expect(matchRoute("/nope")).toBeNull(); expect(matchRoute("/ai-api/health")).toBeNull(); });
  it("no route path is a prefix of a dev-proxy key (/api, /ws, /ai-api)", () => {
    for (const r of ROUTES) for (const k of ["/api", "/ws", "/ai-api"]) expect(r.path.startsWith(k)).toBe(false);
  });
});
