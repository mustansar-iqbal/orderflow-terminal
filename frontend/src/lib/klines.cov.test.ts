import { describe, expect, it } from "vitest";
import type { Kline } from "../store";
import { prependOlder } from "./klines";

const k = (t: number): Kline => [t, 10, 11, 9, 10, 5, 2];

describe("prependOlder", () => {
  it("with nothing loaded yet, any valid batch is accepted (sorted, de-duplicated)", () => {
    expect(prependOlder([], [k(120000), k(60000), k(60000)], 60000).map((x) => x[0])).toEqual([60000, 120000]);
  });
});
