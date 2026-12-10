import type { ISeriesApi, ISeriesPrimitive, ISeriesPrimitiveAxisView } from "lightweight-charts";
import { useEffect, useRef } from "react";
import { INTERVAL_MS } from "../lib/footprint";
import { useNow } from "../lib/feedStatus";
import { getS, useSetting } from "../lib/settings/store";
import { live, useStore } from "../store";

/** Time left until the open candle closes: mm:ss, or hh:mm:ss from one hour up. Never negative (a late close tick shows 00:00). */
export const fmtRemain = (ms: number): string => {
  const t = Math.max(0, Math.ceil(ms / 1000)), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), p = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${p(m)}:${p(t % 60)}` : `${p(m)}:${p(t % 60)}`;
};

const noop = () => {};
const LABEL_GAP = 19; // px below the last-price tag (one label height)

/**
 * TradingView-style countdown printed on the price axis, directly under the last-price tag. It is a series primitive, i.e. drawn by the chart itself
 * (not a DOM overlay), so the crosshair price label passes over it exactly like it passes over the last-price tag. Neutral grey on purpose.
 */
export default function CandleTimer({ series, rev }: { series: ISeriesApi<"Candlestick">; rev: number }) {
  const interval = useStore((x) => x.interval), on = useSetting<boolean>("chart.candleTimer"), now = useNow(1000);
  const refresh = useRef<() => void>(noop);
  useEffect(() => {
    const y = () => { const k = live.klines[live.klines.length - 1]; return k ? series.priceToCoordinate(k[4]) : null; };
    const span = () => INTERVAL_MS[useStore.getState().interval];
    const show = () => getS<boolean>("chart.candleTimer") && y() !== null && !!span();
    const view: ISeriesPrimitiveAxisView = {
      coordinate: () => -1e4, // fixed-coordinate labels must not reserve a slot in the automatic layout
      fixedCoordinate: () => (y() ?? 0) + LABEL_GAP,
      text: () => { const k = live.klines[live.klines.length - 1]; return k ? fmtRemain(k[0] + span() - Date.now()) : ""; },
      textColor: () => "#ffffff", backColor: () => "#475569", visible: show, tickVisible: () => false,
    };
    const views = [view];
    const prim: ISeriesPrimitive = { priceAxisViews: () => views, attached: (p) => { refresh.current = p.requestUpdate; } };
    series.attachPrimitive(prim);
    return () => { refresh.current = noop; series.detachPrimitive(prim); };
  }, [series]);
  useEffect(() => refresh.current(), [now, rev, interval, on]); // text changes every second; the library only redraws when asked
  return null;
}
