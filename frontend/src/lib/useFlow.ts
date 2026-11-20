import { DEFAULT_FLOW, detectFlow, type FlowCfg, type Signal } from "./orderflow";
import { getS, useSettings } from "./settings/store";
import { live, useStore } from "../store";

/** Settings -> detector config. Reads through getS so bridged values are honoured. */
export const flowCfg = (): FlowCfg => ({
  ...DEFAULT_FLOW, lookback: getS("abs.lookback"), deltaZ: getS("abs.deltaZ"), maxMoveAtr: getS("abs.maxMoveAtr"), confirm: getS("abs.confirm"),
  pivot: getS("div.pivot"), divLookback: getS("div.lookback"), minCvdPct: getS("div.minCvd"), absorb: getS("abs.calc"), diverge: getS("div.calc"),
});

/** Detection runs on CLOSED candles only. The forming candle's open time changes exactly when a candle closes, so that (plus history/symbol/threshold
 *  changes) is the recompute trigger — not every tick. With both detectors off nothing is computed. */
let cache: { key: string; val: Signal[] } = { key: "", val: [] };
export function useFlowSignals(): Signal[] {
  const symbol = useStore((s) => s.symbol), interval = useStore((s) => s.interval);
  const vals = useSettings((s) => s.values), k = live.klines;
  const key = JSON.stringify([symbol, interval, k.length ? k[k.length - 1][0] : 0, k.length, k[0]?.[0], live.gen, ["abs.lookback", "abs.deltaZ", "abs.maxMoveAtr", "abs.confirm", "div.pivot", "div.lookback", "div.minCvd", "abs.calc", "div.calc"].map((x) => vals[x])]);
  if (cache.key !== key) { const c = flowCfg(); cache = { key, val: c.absorb || c.diverge ? detectFlow(k, c) : [] }; } // shared by chart markers, context panel and alerts
  return cache.val;
}
