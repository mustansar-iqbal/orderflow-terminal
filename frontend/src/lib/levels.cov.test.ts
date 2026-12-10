import { describe, expect, it } from "vitest";
import type { Kline } from "../store";
import { computeLevels } from "./levels";
import { DAY_MS } from "./profile";

const k = (t: number): Kline => [t, 10, 12, 8, 11, 1, 1];
const CFG = { pd: true, pw: false, sess: false, ib: false, or: false, ibMin: 60, orMin: 30 };

describe("computeLevels", () => {
  it("omits a window with no loaded candle inside it (history gap) instead of guessing", () => {
    const d0 = 20_000 * DAY_MS; // a UTC midnight
    const levels = computeLevels([k(d0 - 3 * DAY_MS), k(d0 + 3600_000)], 3600_000, CFG); // nothing during the previous day
    expect(levels).toEqual([]);
  });
});
