import { describe, expect, it } from "vitest";
import { LabelBox, placeLabels } from "./labels";

const box = (id: string, y: number, pri: number, x = 0): LabelBox => ({ id, x, y, w: 100, h: 12, pri });

describe("placeLabels", () => {
  it("keeps the highest-priority label of an overlapping pile and reports the rest as hidden", () => {
    const r = placeLabels([box("a", 100, 1), box("b", 104, 9), box("c", 108, 5)], 10);
    expect([...r.shown]).toEqual(["b"]);
    expect(r.hidden.map((h) => h.id).sort()).toEqual(["a", "c"]);
  });
  it("keeps non-overlapping labels and honours the max count (largest first)", () => {
    const items = [box("a", 0, 1), box("b", 50, 3), box("c", 100, 2)];
    expect(placeLabels(items, 10).shown.size).toBe(3);
    expect([...placeLabels(items, 2).shown].sort()).toEqual(["b", "c"]);
    expect(placeLabels(items, 0).shown.size).toBe(0);
  });
  it("labels at different x do not collide", () => {
    expect(placeLabels([box("a", 10, 1, 0), box("b", 10, 2, 300)], 5).shown.size).toBe(2);
  });
});
