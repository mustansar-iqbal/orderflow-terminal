import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { DEFAULT_CLUSTER, type Liq } from "./liq";

vi.hoisted(() => { (globalThis as { localStorage?: unknown }).localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} }; });

const mk = (id: string, symbol: string, usd: number, ts: number): Liq => ({ id, ts, symbol, side: "LONG", price: 100, qty: usd / 100, usd, ev_ts: ts, recv: ts, src: "t" });

/** Runs a hook inside a real (server) React render and returns its value. */
function render<T>(hook: () => T): T {
  let out!: T;
  renderToString(createElement(() => { out = hook(); return null; }));
  return out;
}

/** renderToString reads zustand's INITIAL state (server snapshot), so seed that object in place as well as the live state. */
const seed = (p: Partial<ReturnType<typeof import("../store").useStore.getState>>) => { S.useStore.setState(p); Object.assign(S.useStore.getInitialState(), p); };

let M: typeof import("./useLiq"), S: typeof import("../store");
beforeAll(async () => { M = await import("./useLiq"); S = await import("../store"); });

describe("useLiq hooks", () => {
  it("useSymbolLiqs keeps only the selected symbol", () => {
    seed({ symbol: "BTCUSDT", liqs: [mk("1", "BTCUSDT", 5e5, 1), mk("2", "ETHUSDT", 5e5, 2)] });
    expect(render(M.useSymbolLiqs).map((x) => x.id)).toEqual(["1"]);
  });
  it("useLiqClusters is shared across consumers and recomputes when liqs, cfg or symbol change", () => {
    const liqs = [mk("1", "BTCUSDT", 5e5, 1000), mk("2", "BTCUSDT", 5e5, 1500), mk("3", "ETHUSDT", 5e5, 1200)];
    seed({ symbol: "BTCUSDT", liqs, liqCluster: DEFAULT_CLUSTER });
    const a = render(M.useLiqClusters);
    expect(render(M.useLiqClusters)).toBe(a); // same inputs: memo hit
    seed({ liqs: [...liqs] });
    const b = render(M.useLiqClusters);
    expect(b).not.toBe(a);
    seed({ liqCluster: { ...DEFAULT_CLUSTER } });
    const c = render(M.useLiqClusters);
    expect(c).not.toBe(b);
    seed({ symbol: "ETHUSDT" });
    expect(render(M.useLiqClusters)).not.toBe(c);
  });
});
