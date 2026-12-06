import { describe, expect, it } from "vitest";
import fixtureJson from "../../../backend/tests/fixtures/btcusdt_1m_1572_aggtrades.json?raw";
import { applyTrade, coverageOf, FpCandle, levelOf, levelReadout, RawTrade, totals } from "./footprint";

/** Real Binance BTCUSDT aggTrades for one 1m candle (1,572 trades) + the exchange kline of that minute. Same fixture as the backend reconciliation test. */
const FX = JSON.parse(fixtureJson) as
  { tick: number; candle_start: number; kline: (string | number)[]; trades: [number, number, string, string, number][] };
const { tick: TICK, candle_start: T0 } = FX, MS = 6e4;
// the backend sends level = floor(price/tick); every fixture price is on the tick grid so rounding is exact here
const raw: RawTrade[] = FX.trades.map(([a, t, p, q, m]) => [a, t, Number(p), Number(q), m, Math.round(Number(p) / TICK)]);
const build = (group: number, trades = raw) => { const cs = new Map<number, FpCandle>(); for (const t of trades) applyTrade(cs, t, MS, group); return cs.get(T0)!; };

describe("footprint reconciliation on real aggTrades", () => {
  it("all 1,572 trades are in the candle and totals equal the exchange kline", () => {
    const c = build(1), tt = totals(c), vol = Number(FX.kline[5]), tb = Number(FX.kline[9]);
    expect(c.trades).toBe(1572);
    expect(tt.volume).toBeCloseTo(vol, 6); expect(tt.ask).toBeCloseTo(tb, 6); expect(tt.delta).toBeCloseTo(2 * tb - vol, 6);
    expect([tt.volume.toFixed(3), tt.delta.toFixed(3)]).toEqual(["106.206", "-7.938"]);
  });

  for (const group of [1, 5, 10]) it(`group ${group}x: each bucket equals an independent sum keyed by exact price; totals unchanged`, () => {
    const c = build(group), step = Math.round(TICK * group * 1e6); // integer micro-units: exact bucket arithmetic, no float division
    const naive = new Map<number, [number, number]>();
    for (const [, , p, q, m] of raw) { const k = Math.floor(Math.round(p * 1e6) / step), v = naive.get(k) ?? [0, 0]; v[m ? 0 : 1] += q; naive.set(k, v); }
    expect(c.levels.size).toBe(naive.size);
    for (const [k, [b, a]] of naive) { expect(c.levels.get(k)![0]).toBeCloseTo(b, 9); expect(c.levels.get(k)![1]).toBeCloseTo(a, 9); }
    expect(totals(c).volume).toBeCloseTo(106.206, 6); expect(totals(c).delta).toBeCloseTo(-7.938, 6); expect(c.trades).toBe(1572);
  });

  for (const group of [1, 5, 10]) it(`hover bucket (levelOf) is the cell the trade was aggregated into, for every trade (group ${group}x)`, () => {
    const c = build(group);
    for (const [, , p, q] of raw) { const cell = c.levels.get(levelOf(p, TICK, group)); expect(cell, `price ${p}`).toBeDefined(); expect(cell![0] + cell![1]).toBeGreaterThanOrEqual(q - 1e-12); }
  });

  it("documents the old defect: floor(price/(group*tick)) landed on the neighbouring row for many exact tick prices", () => {
    const wrong = raw.filter(([, , p]) => Math.floor(p / TICK) !== Math.round(p / TICK)).length;
    expect(wrong).toBeGreaterThan(0);
  });

  it("level readout separates traded / no-executions / outside-range / partial / unavailable", () => {
    const c = build(1), cov = coverageOf(T0, true, T0 - MS);
    const lvl = (p: number) => levelOf(p, TICK, 1);
    expect(levelReadout(c, lvl(62695.0), TICK, 1, cov).kind).toBe("traded");
    expect(levelReadout(c, lvl(62611.3), TICK, 1, cov)).toMatchObject({ kind: "no-executions", bid: 0, ask: 0 }); // inside 62610–62705, price skipped this tick
    expect(levelReadout(c, lvl(62312.8), TICK, 1, cov)).toMatchObject({ kind: "outside-range", bid: 0, ask: 0 }); // the hovered row from the report
    expect(levelReadout(c, lvl(62611.3), TICK, 1, coverageOf(T0, true, T0 + 5000)).kind).toBe("partial-zero"); // history began mid-candle: a zero is not proof
    expect(levelReadout(undefined, lvl(62611.3), TICK, 1, coverageOf(T0, false, T0)).kind).toBe("unavailable");
  });
});
