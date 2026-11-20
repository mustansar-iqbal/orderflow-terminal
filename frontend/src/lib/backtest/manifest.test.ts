import { describe, expect, it } from "vitest";
import { buildManifest, canonical, type ManifestInput } from "./manifest";

const ok: ManifestInput = {
  git: { commit: "a".repeat(40), dirty: false }, strategy: { id: "s", version: "1.0.0", params: { x: 1 } },
  datasets: [{ id: "BTCUSDT/aggTrades/2026-10", sha256: "b".repeat(64) }], indicators: [{ id: "ema", params: { len: 21 } }],
  warmupBars: 350, costs: { takerFeeBps: 4, makerFeeBps: 2, slippageBps: 1, funding: "none" }, startTime: 1, endTime: 2,
};
describe("run manifest", () => {
  it("same inputs -> same runId; wall-clock time does not affect it; indicator versions are filled in", async () => {
    const a = await buildManifest(ok, 111), b = await buildManifest({ ...ok, strategy: { ...ok.strategy, params: { x: 1 } } }, 999);
    expect(a.runId).toBe(b.runId); expect(a.runId).toMatch(/^[0-9a-f]{64}$/); expect(a.manifest.indicators[0].version).toBe("1");
  });
  it("any change to code, data, params, warm-up or costs changes the runId", async () => {
    const base = (await buildManifest(ok, 0)).runId;
    const variants: ManifestInput[] = [
      { ...ok, git: { ...ok.git, dirty: true } }, { ...ok, datasets: [{ ...ok.datasets[0], sha256: "c".repeat(64) }] },
      { ...ok, strategy: { ...ok.strategy, params: { x: 2 } } }, { ...ok, warmupBars: 400 }, { ...ok, costs: { ...ok.costs, slippageBps: 2 } },
      { ...ok, indicators: [{ id: "ema", params: { len: 22 } }] },
    ];
    for (const v of variants) expect((await buildManifest(v, 0)).runId).not.toBe(base);
  });
  it("key order does not matter (canonical JSON)", () => expect(canonical({ b: 1, a: { d: 2, c: 3 } })).toBe(canonical({ a: { c: 3, d: 2 }, b: 1 })));
  it.each([
    ["short git hash", { ...ok, git: { commit: "abc", dirty: false } }], ["missing dataset checksum", { ...ok, datasets: [{ id: "x", sha256: "" }] }],
    ["no datasets", { ...ok, datasets: [] }], ["unknown indicator", { ...ok, indicators: [{ id: "zzz", params: {} }] }],
    ["negative fee", { ...ok, costs: { ...ok.costs, takerFeeBps: -1 } }], ["inverted range", { ...ok, startTime: 5, endTime: 5 }],
  ])("refuses to record an unreproducible run: %s", async (_n, bad) => { await expect(buildManifest(bad as ManifestInput, 0)).rejects.toThrow(/manifest:/); });
});
