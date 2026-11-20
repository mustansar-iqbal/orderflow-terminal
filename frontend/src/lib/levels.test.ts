import { describe, expect, it } from "vitest";
import type { Kline } from "../store";
import { computeLevels, weekStart, type LevelCfg } from "./levels";
import { DAY_MS } from "./profile";

const H = 3_600_000, ALL: LevelCfg = { pd: true, pw: true, sess: true, ib: true, or: true, ibMin: 60, orMin: 15 };
/** hourly candles from `t0`; candle i has low 100+i, high 110+i */
const hourly = (t0: number, n: number): Kline[] => Array.from({ length: n }, (_, i) => [t0 + i * H, 105, 110 + i, 100 + i, 105, 1, 0.5]);
const by = (l: ReturnType<typeof computeLevels>, id: string) => l.find((x) => x.id === id);

describe("weekStart", () => { it("is Monday 00:00 UTC", () => { const w = weekStart(Date.UTC(2026, 10, 21, 12)); expect(new Date(w).getUTCDay()).toBe(1); expect(w % DAY_MS).toBe(0); }); });

describe("computeLevels", () => {
  // 2026-11-19 00:00Z (Thu) .. 2026-11-21 05:00Z: 2 full days + 6 candles of today
  const t0 = Date.UTC(2026, 10, 19), k = hourly(t0, 48 + 6), d0 = t0 + 2 * DAY_MS;
  it("previous day high/low come from exactly the previous UTC day", () => {
    const l = computeLevels(k, H, ALL); expect(by(l, "pdH")!.price).toBe(110 + 47 - 0 /* last candle of prev day = index 47 */); expect(by(l, "pdL")!.price).toBe(100 + 24);
    expect(by(l, "pdH")!.from).toBe(t0 + DAY_MS); expect(by(l, "pdH")!.forming).toBe(false);
  });
  it("session high/low cover today only; IB / OR windows are first N minutes", () => {
    const l = computeLevels(k, H, ALL);
    expect(by(l, "sessH")!.price).toBe(110 + 53); expect(by(l, "sessL")!.price).toBe(100 + 48);
    expect(by(l, "ibH")!.price).toBe(110 + 48); expect(by(l, "ibL")!.price).toBe(100 + 48); expect(by(l, "ibH")!.forming).toBe(false);
    expect(by(l, "orH")!.from).toBe(d0); expect(by(l, "sessH")!.forming).toBe(true);
  });
  it("a window that is still open is flagged forming", () => { const l = computeLevels(hourly(t0, 48 + 1), 30 * 60_000 /* pretend 30m candles */, { ...ALL, ibMin: 120 }); expect(by(l, "ibH")!.forming).toBe(true); });
  it("never guesses: omits levels whose source window starts before the loaded history", () => {
    const l = computeLevels(k.slice(30), H, ALL); expect(by(l, "pdH")).toBeUndefined(); expect(by(l, "pwH")).toBeUndefined(); expect(by(l, "sessH")).toBeDefined();
  });
  it("respects the on/off switches", () => { expect(computeLevels(k, H, { ...ALL, pd: false, pw: false, sess: false, ib: false, or: false })).toEqual([]); });
  it("empty input -> none; daily candles use the previous candle for PD and skip intraday windows", () => {
    expect(computeLevels([], H, ALL)).toEqual([]);
    const d = computeLevels(hourly(t0, 3).map((x, i) => [t0 + i * DAY_MS, x[1], x[2], x[3], x[4], x[5], x[6]] as Kline), DAY_MS, ALL);
    expect(by(d, "pdH")!.price).toBe(111); expect(by(d, "ibH")).toBeUndefined();
  });
  it("previous week spans the previous Mon-Sun", () => {
    const wk = weekStart(Date.UTC(2026, 10, 21)), ks = hourly(wk - 7 * DAY_MS, 7 * 24 + 5), l = computeLevels(ks, H, ALL);
    expect(by(l, "pwH")!.from).toBe(wk - 7 * DAY_MS); expect(by(l, "pwH")!.price).toBe(110 + 7 * 24 - 1);
  });
});
