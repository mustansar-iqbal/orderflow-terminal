import { describe, expect, it } from "vitest";
import type { LargeTrade } from "../store";
import { ltIngest, ltNew, ltPause, ltRearm, ltResume } from "./largeFeed";

const ev = (id: number, ts = id): LargeTrade => ({ id, ts, price: 100, qty: 1, side: "buy", usd: 1e6, kind: "executed" });
const armed = () => ltRearm(ltNew("BTCUSDT", 0), 0, 0);
const CFG = { max: 10, retentionMs: 1e9 };

describe("largeFeed edge cases", () => {
  it("orders trades with the same timestamp by id", () => {
    const f = ltIngest(armed(), [ev(3, 100), ev(2, 100), ev(1, 100)], CFG);
    expect(f.items.map((x) => x.id)).toEqual([1, 2, 3]);
  });
  it("bounds the de-duplication memory (oldest ids are forgotten first)", () => {
    const evs = Array.from({ length: 5002 }, (_, i) => ev(i + 1));
    const f = ltIngest(armed(), evs, { max: 3, retentionMs: 1e9 });
    expect(f.seen.size).toBe(5000); expect(f.seen.has(1)).toBe(false); expect(f.seen.has(5002)).toBe(true);
    expect(f.items.map((x) => x.id)).toEqual([5000, 5001, 5002]);
  });
  it("resume notice reports nothing, one, or several trades missed during the pause", () => {
    const text = (n: number) => {
      let f = ltPause(armed());
      f = ltIngest(f, Array.from({ length: n }, (_, i) => ev(i + 1)), CFG);
      return ltResume(f, 100, 0).notices.at(-1)!.text;
    };
    expect(text(0)).toBe("Resumed live at 00:00:00");
    expect(text(1)).toBe("Resumed live at 00:00:00 · 1 large trade during the pause were not recorded");
    expect(text(2)).toBe("Resumed live at 00:00:00 · 2 large trades during the pause were not recorded");
  });
});
