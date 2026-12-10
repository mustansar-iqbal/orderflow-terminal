import type { IChartApi, ISeriesApi, Logical } from "lightweight-charts";
import { INTERVAL_MS } from "../lib/footprint";
import { anchoredVwap } from "../lib/backtest/pit";
import { computeLevels, type LevelKind } from "../lib/levels";
import { getS, useSettings } from "../lib/settings/store";
import { live, useStore } from "../store";
import { pal } from "../lib/theme";
import Layer, { MONO, type Frame } from "./layerKit";

const COLOR: Record<LevelKind, string> = { pd: "lv.pdColor", pw: "lv.pwColor", sess: "lv.sessColor", ib: "lv.ibColor", or: "lv.orColor" };

/** Reference levels (previous day / week, session, initial balance, opening range) and anchored VWAP, from the loaded candles. Display only. */
export default function LevelsLayer({ chart, series, rev }: { chart: IChartApi; series: ISeriesApi<"Candlestick">; rev: number }) {
  const vals = useSettings((s) => s.values), interval = useStore((s) => s.interval);
  const paint = (g: CanvasRenderingContext2D, f: Frame) => {
    const k = live.klines, ts = chart.timeScale(), ms = INTERVAL_MS[interval];
    const cfg = { pd: getS<boolean>("lv.pd"), pw: getS<boolean>("lv.pw"), sess: getS<boolean>("lv.sess"), ib: getS<boolean>("lv.ib"), or: getS<boolean>("lv.or"), ibMin: getS<number>("lv.ibMin"), orMin: getS<number>("lv.orMin") };
    const av = getS<boolean>("lv.avwap"), from = getS<number>("lv.avwapFrom");
    if (!k.length || !(cfg.pd || cfg.pw || cfg.sess || cfg.ib || cfg.or || av)) return;
    const lw = getS<number>("lv.width"), labels = getS<boolean>("lv.labels"), idxOf = (t: number) => { let lo = 0, hi = k.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (k[m][0] < t) lo = m + 1; else hi = m; } return lo; };
    g.font = MONO(10); g.textBaseline = "alphabetic"; g.textAlign = "right";
    for (const l of computeLevels(k, ms, cfg)) {
      const y = series.priceToCoordinate(l.price), x0 = ts.logicalToCoordinate(idxOf(l.from) as Logical); if (y === null || y < 0 || y > f.plotH) continue;
      const col = getS<string>(COLOR[l.kind]), xs = Math.max(0, x0 ?? 0);
      g.save(); g.strokeStyle = col; g.globalAlpha = 0.85; g.lineWidth = lw; g.setLineDash(l.forming ? [2, 3] : l.kind === "pd" || l.kind === "pw" ? [] : [6, 3]); g.beginPath(); g.moveTo(xs, y); g.lineTo(f.plotW, y); g.stroke(); g.restore();
      if (labels) { const t = `${l.label} ${l.price.toFixed(live.precision)}${l.forming ? " …" : ""}`, tw = g.measureText(t).width; g.fillStyle = pal().label; g.fillRect(f.plotW - tw - 6, y - 11, tw + 4, 11); g.fillStyle = col; g.fillText(t, f.plotW - 4, y - 2); }
    }
    if (av && from > 0) {
      const v = anchoredVwap(k, from), col = getS<string>("lv.avwapColor"); let open = false;
      g.save(); g.strokeStyle = col; g.lineWidth = lw + 0.5; g.beginPath();
      v.forEach((p, i) => { if (!Number.isFinite(p)) return; const x = ts.logicalToCoordinate(i as Logical), y = series.priceToCoordinate(p); if (x === null || y === null) return; if (open) g.lineTo(x, y); else { g.moveTo(x, y); open = true; } });
      g.stroke(); g.restore();
      const lastV = v[v.length - 1], ly = Number.isFinite(lastV) ? series.priceToCoordinate(lastV) : null;
      if (labels && ly !== null && ly >= 0 && ly <= f.plotH) { const t = `AVWAP ${lastV.toFixed(live.precision)}`, tw = g.measureText(t).width; g.fillStyle = pal().label; g.fillRect(f.plotW - tw - 6, ly - 11, tw + 4, 11); g.fillStyle = col; g.fillText(t, f.plotW - 4, ly - 2); }
    }
  };
  return <Layer chart={chart} series={series} paint={paint} deps={[rev, vals, interval]} z={2} />;
}
