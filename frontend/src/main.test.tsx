// @vitest-environment jsdom
import { StrictMode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ render: vi.fn(), createRoot: vi.fn(), order: [] as string[] }));
vi.mock("react-dom/client", () => ({ default: { createRoot: h.createRoot } }));
vi.mock("./lib/backup", () => ({ makeBackup: vi.fn((why: string) => { h.order.push(`backup:${why}`); }) }));
vi.mock("./lib/faults", () => ({ installGlobalHandlers: vi.fn(() => { h.order.push("handlers"); }) }));
vi.mock("./components/Shell", () => ({ default: () => null }));
vi.mock("./components/ErrorBoundary", () => ({ default: () => null }));
vi.mock("./index.css", () => ({}));

beforeEach(() => { vi.resetModules(); h.order.length = 0; h.render.mockClear(); h.createRoot.mockReset().mockReturnValue({ render: h.render }); document.body.innerHTML = '<div id="root"></div>'; });

describe("main entry", () => {
  it("installs the global fault handlers, records a session-start backup, then renders the app in StrictMode inside an Application error boundary", async () => {
    await import("./main"); const root = document.getElementById("root");
    expect(h.order).toEqual(["handlers", "backup:session start"]); expect(h.createRoot).toHaveBeenCalledWith(root); expect(h.render).toHaveBeenCalledTimes(1);
    const tree = h.render.mock.calls[0][0] as { type: unknown; props: { children: { props: { label: string; children: { type: { name?: string } } } } } };
    expect(tree.type).toBe(StrictMode); expect(tree.props.children.props.label).toBe("Application");
  });
});
