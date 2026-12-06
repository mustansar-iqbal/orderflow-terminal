import { describe, expect, it } from "vitest";
import { cumulativeDepth, depthPath } from "./depth";

describe("depth", () => {
  it("accumulates outward from the best level and drops invalid rows", () => {
    expect(cumulativeDepth([[100, 1], [99, 2], [98, 0], [NaN, 5]]).map((p) => p.cum)).toEqual([1, 3]);
  });
  it("path is null when empty, steps otherwise", () => {
    expect(depthPath([], (x) => x, (y) => y)).toBeNull();
    expect(depthPath(cumulativeDepth([[10, 1], [9, 1]]), (x) => x, (y) => y)).toBe("M10,0L10,0L10,1L9,1L9,2");
  });
});
