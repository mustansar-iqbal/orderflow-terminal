import { describe, expect, it } from "vitest";
import { INDICATORS } from ".";
import { calc, convergence, firstFinite, genKlines, paramSets, prefixLag } from "./audit/audit";
import { INDICATOR_META, missingMeta } from "./meta";

describe("indicator metadata stays in lock-step with the registry", () => {
  it("every one of the 28 indicators has metadata and there are no orphans", () => {
    expect(missingMeta()).toEqual([]);
    expect(Object.keys(INDICATOR_META).sort()).toEqual(INDICATORS.map((d) => d.id).sort());
  });
  it("display-only lines exist on the indicator, and only Ichimoku Chikou is display-only", () => {
    const d = Object.entries(INDICATOR_META).filter(([, m]) => m.displayOnly.length).map(([id, m]) => `${id}.${m.displayOnly.join(",")}`);
    expect(d).toEqual(["ichimoku.chikou"]);
  });
  it("only avwap is flagged non-causal (registry anchor moves with the series end)", () => {
    expect(Object.entries(INDICATOR_META).filter(([, m]) => !m.causal).map(([id]) => id)).toEqual(["avwap"]);
  });
});

describe.each(INDICATORS.map((d) => [d.id, d] as const))("%s metadata vs measured behaviour", (id, def) => {
  const m = INDICATOR_META[id], K = genKlines(300, 11), big = [21, 22, 23].map((s) => genKlines(2500, s));
  it.each(Object.entries(paramSets(def)))("firstValid matches the real first finite index (%s params)", (_n, p) => {
    const out = calc(def, K, p);
    for (const [line, idx] of Object.entries(m.firstValid(p))) expect(firstFinite(out[line]), `${id}.${line}`).toBe(idx);
  });
  it("causal flag is true exactly when all non-display-only lines are prefix-invariant", () => {
    const lag = prefixLag(def, K, paramSets(def).default, 2);
    const variant = Object.entries(lag).filter(([l, r]) => r.count > 0 && !m.displayOnly.includes(l));
    expect(variant.length === 0, `${id}: ${JSON.stringify(variant)}`).toBe(m.causal);
  });
  if (!m.originDependent && !m.sessionMs && id !== "avwap") it.each(Object.entries(paramSets(def)))("converge() is an upper bound of the measured convergence (%s params)", (_n, p) => {
    for (const k of big) for (const [line, v] of Object.entries(convergence(def, k, p, 300))) {
      expect(v, `${id}.${line} never converged`).toBeGreaterThanOrEqual(0);
      expect(v, `${id}.${line} needs ${v} bars but meta says ${m.converge(p)}`).toBeLessThanOrEqual(m.converge(p));
    }
  });
});
