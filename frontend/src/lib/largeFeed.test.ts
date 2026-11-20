import { describe, expect, it } from "vitest";
import { ltClear, ltIngest, ltNew, ltPause, ltRearm, ltResume, ltVisible } from "./largeFeed";
import type { LargeTrade } from "../store";

const cfg = { max: 3, retentionMs: 0 };
const T0 = 1_000_000;
const ev = (id: number, ts = T0 + id, kind: "executed" | "inferred" = "executed"): LargeTrade => ({ id, ts, price: 100, qty: 1, side: "buy", usd: 300_000, kind } as LargeTrade);
const armed = (floor = 100) => ltRearm(ltNew("BTCUSDT", T0), floor, T0);

describe("live-only large trade feed", () => {
  it("startup: nothing is admitted until armed, and history at/below the floor never is", () => {
    expect(ltIngest(ltNew("BTCUSDT", T0), [ev(5)], cfg).items).toEqual([]);
    const f = ltIngest(armed(100), [ev(90), ev(100), ev(101)], cfg);
    expect(f.items.map((x) => x.id)).toEqual([101]);
  });
  it("rejects inferred (non-executed) events", () => {
    expect(ltIngest(armed(), [ev(101, T0, "inferred"), { ...ev(102), kind: undefined } as unknown as LargeTrade], cfg).items).toEqual([]);
  });
  it("duplicates are shown once, also across batches", () => {
    let f = ltIngest(armed(), [ev(101), ev(101)], cfg);
    f = ltIngest(f, [ev(101), ev(102)], cfg);
    expect(f.items.map((x) => x.id)).toEqual([101, 102]);
  });
  it("orders by exchange time, newest first, and caps at max visible", () => {
    let f = ltIngest(armed(), [ev(103, T0 + 30), ev(101, T0 + 10), ev(102, T0 + 20), ev(104, T0 + 40)], cfg);
    expect(ltVisible(f, T0 + 50, cfg).map((x) => x.id)).toEqual([104, 103, 102]);
    f = ltIngest(f, [ev(105, T0 + 5)], cfg); // late delivery keeps chronological position
    expect(f.items.map((x) => x.id)).toEqual([102, 103, 104]);
  });
  it("retention hides old events", () => {
    const f = ltIngest(armed(), [ev(101, T0 + 0), ev(102, T0 + 90_000)], { max: 10, retentionMs: 60_000 });
    expect(ltVisible(f, T0 + 100_000, { max: 10, retentionMs: 60_000 }).map((x) => x.id)).toEqual([102]);
  });
  it("pause drops (counts) incoming events and resume does NOT backfill them", () => {
    let f = ltPause(ltIngest(armed(), [ev(101)], cfg));
    f = ltIngest(f, [ev(102), ev(103)], cfg);
    expect(f.items.map((x) => x.id)).toEqual([101]);
    expect(f.skipped).toBe(2);
    f = ltResume(f, 110, T0 + 5);
    expect(f.paused).toBe(false);
    f = ltIngest(f, [ev(102), ev(103), ev(111)], cfg); // 102/103 re-sent (e.g. replay): still rejected
    expect(f.items.map((x) => x.id)).toEqual([101, 111]);
    expect(f.notices.at(-1)!.text).toMatch(/2 large trades during the pause/);
  });
  it("reconnect re-arm at the new snapshot id excludes everything executed during the outage and records a warning", () => {
    let f = ltIngest(armed(), [ev(101)], cfg);
    f = ltRearm(f, 500, T0 + 9, "Connection lost");
    f = ltIngest(f, [ev(300), ev(499), ev(501)], cfg);
    expect(f.items.map((x) => x.id)).toEqual([101, 501]);
    expect(f.notices.at(-1)!.text).toBe("Connection lost");
    expect(ltRearm(f, 10, T0).floorId).toBe(500); // floor never goes backwards
  });
  it("clear empties the list and cleared trades cannot reappear", () => {
    let f = ltClear(ltIngest(armed(), [ev(101)], cfg));
    expect(f.items).toEqual([]);
    f = ltIngest(f, [ev(101), ev(102)], cfg);
    expect(f.items.map((x) => x.id)).toEqual([102]);
  });
});
