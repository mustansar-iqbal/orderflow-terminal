import type { Kline } from "../../store";
import { bollinger, cci, donchian, keltner, macd, mfi, obv, roc, rsi, stoch, stochRsi, williamsR } from "./osc";
import { dmi, ichimoku, psar, supertrend, vwap, type Lines, type OHLCV } from "./trend";
import { wma } from "./ma";
import { atr, ema, nan, sma, stdev } from "./stats";

export type { Lines, OHLCV };
export interface ParamDef { key: string; label: string; def: number; min: number; max: number; step?: number }
export interface LineDef { key: string; label: string; color: string; kind?: "line" | "hist" | "dots"; width?: number }
export interface IndicatorDef {
  id: string; name: string; group: "Trend" | "Momentum" | "Volatility" | "Volume" | "Order Flow";
  panel: boolean; params: ParamDef[]; lines: LineDef[]; levels?: number[];
  calc: (d: OHLCV, p: Record<string, number>) => Lines;
}

export const toOhlcv = (k: readonly Kline[]): OHLCV => ({
  t: k.map((x) => x[0]), o: k.map((x) => x[1]), h: k.map((x) => x[2]), l: k.map((x) => x[3]), c: k.map((x) => x[4]), v: k.map((x) => x[5]), tb: k.map((x) => x[6]),
});

const P = (key: string, label: string, def: number, min = 1, max = 500, step = 1): ParamDef => ({ key, label, def, min, max, step });
const len = P("len", "Length", 20);
const L = (key: string, label: string, color: string, kind?: LineDef["kind"], width?: number): LineDef => ({ key, label, color, kind, width });
const delta = (d: OHLCV) => d.v.map((v, i) => 2 * d.tb[i] - v); // taker-buy minus taker-sell volume per candle

export const INDICATORS: IndicatorDef[] = [
  { id: "sma", name: "SMA", group: "Trend", panel: false, params: [len], lines: [L("v", "SMA", "#f59e0b")], calc: (d, p) => ({ v: sma(d.c, p.len) }) },
  { id: "ema", name: "EMA", group: "Trend", panel: false, params: [P("len", "Length", 21)], lines: [L("v", "EMA", "#38bdf8")], calc: (d, p) => ({ v: ema(d.c, p.len) }) },
  { id: "wma", name: "WMA", group: "Trend", panel: false, params: [len], lines: [L("v", "WMA", "#a78bfa")], calc: (d, p) => ({ v: wma(d.c, p.len) }) },
  { id: "vwap", name: "VWAP (session, UTC)", group: "Trend", panel: false, params: [], lines: [L("v", "VWAP", "#e879f9")], calc: (d) => ({ v: vwap(d) }) },
  { id: "avwap", name: "Anchored VWAP", group: "Volume", panel: false, params: [P("back", "Anchor: bars back", 100, 1, 5000)],
    lines: [L("v", "AVWAP", "#fb7185")], calc: (d, p) => ({ v: vwap(d, Math.max(0, d.c.length - p.back), false) }) },
  { id: "supertrend", name: "Supertrend", group: "Trend", panel: false, params: [P("len", "ATR length", 10), P("mult", "Multiplier", 3, 0.1, 20, 0.1)],
    lines: [L("up", "Up", "#22c55e"), L("down", "Down", "#ef4444")], calc: (d, p) => supertrend(d, p.len, p.mult) },
  { id: "ichimoku", name: "Ichimoku Cloud (lines)", group: "Trend", panel: false, params: [P("conv", "Conversion", 9), P("base", "Base", 26), P("spanB", "Span B", 52), P("disp", "Displacement", 26)],
    lines: [L("tenkan", "Tenkan", "#38bdf8"), L("kijun", "Kijun", "#ef4444"), L("spanA", "Span A", "#22c55e"), L("spanB", "Span B", "#f97316"), L("chikou", "Chikou", "#a78bfa")],
    calc: (d, p) => ichimoku(d, p.conv, p.base, p.spanB, p.disp) },
  { id: "psar", name: "Parabolic SAR", group: "Trend", panel: false, params: [P("step", "Step", 0.02, 0.001, 1, 0.001), P("max", "Max", 0.2, 0.01, 1, 0.01)],
    lines: [L("v", "SAR", "#facc15", "dots")], calc: (d, p) => ({ v: psar(d, p.step, p.max) }) },
  { id: "adx", name: "ADX / DMI", group: "Trend", panel: true, params: [P("len", "DI length", 14), P("adx", "ADX smoothing", 14)],
    lines: [L("adx", "ADX", "#f59e0b"), L("plus", "+DI", "#22c55e"), L("minus", "-DI", "#ef4444")], levels: [20, 40], calc: (d, p) => dmi(d, p.len, p.adx) },
  { id: "rsi", name: "RSI", group: "Momentum", panel: true, params: [P("len", "Length", 14)], lines: [L("v", "RSI", "#a78bfa")], levels: [30, 50, 70], calc: (d, p) => ({ v: rsi(d.c, p.len) }) },
  { id: "macd", name: "MACD", group: "Momentum", panel: true, params: [P("fast", "Fast", 12), P("slow", "Slow", 26), P("sig", "Signal", 9)],
    lines: [L("hist", "Histogram", "#64748b", "hist"), L("macd", "MACD", "#38bdf8"), L("signal", "Signal", "#f59e0b")], levels: [0], calc: (d, p) => macd(d.c, p.fast, p.slow, p.sig) },
  { id: "stoch", name: "Stochastic", group: "Momentum", panel: true, params: [P("k", "%K", 14), P("d", "%D", 3), P("smooth", "Smooth", 3)],
    lines: [L("k", "%K", "#38bdf8"), L("d", "%D", "#f59e0b")], levels: [20, 80], calc: (d, p) => stoch(d, p.k, p.d, p.smooth) },
  { id: "stochrsi", name: "Stochastic RSI", group: "Momentum", panel: true, params: [P("rsi", "RSI length", 14), P("stoch", "Stoch length", 14), P("k", "%K", 3), P("d", "%D", 3)],
    lines: [L("k", "%K", "#38bdf8"), L("d", "%D", "#f59e0b")], levels: [20, 80], calc: (d, p) => stochRsi(d.c, p.rsi, p.stoch, p.k, p.d) },
  { id: "cci", name: "CCI", group: "Momentum", panel: true, params: [len], lines: [L("v", "CCI", "#22d3ee")], levels: [-100, 0, 100], calc: (d, p) => ({ v: cci(d, p.len) }) },
  { id: "willr", name: "Williams %R", group: "Momentum", panel: true, params: [P("len", "Length", 14)], lines: [L("v", "%R", "#fb923c")], levels: [-80, -20], calc: (d, p) => ({ v: williamsR(d, p.len) }) },
  { id: "roc", name: "ROC", group: "Momentum", panel: true, params: [P("len", "Length", 12)], lines: [L("v", "ROC %", "#34d399")], levels: [0], calc: (d, p) => ({ v: roc(d.c, p.len) }) },
  { id: "bb", name: "Bollinger Bands", group: "Volatility", panel: false, params: [len, P("mult", "StdDev", 2, 0.1, 10, 0.1)],
    lines: [L("upper", "Upper", "#38bdf8"), L("mid", "Basis", "#f59e0b"), L("lower", "Lower", "#38bdf8")], calc: (d, p) => bollinger(d.c, p.len, p.mult) },
  { id: "atr", name: "ATR", group: "Volatility", panel: true, params: [P("len", "Length", 14)], lines: [L("v", "ATR", "#f472b6")], calc: (d, p) => ({ v: atr(d.h, d.l, d.c, p.len) }) },
  { id: "keltner", name: "Keltner Channels", group: "Volatility", panel: false, params: [len, P("atr", "ATR length", 10), P("mult", "Multiplier", 2, 0.1, 10, 0.1)],
    lines: [L("upper", "Upper", "#a78bfa"), L("mid", "Basis", "#f59e0b"), L("lower", "Lower", "#a78bfa")], calc: (d, p) => keltner(d, p.len, p.atr, p.mult) },
  { id: "donchian", name: "Donchian Channels", group: "Volatility", panel: false, params: [len],
    lines: [L("upper", "Upper", "#22c55e"), L("mid", "Mid", "#f59e0b"), L("lower", "Lower", "#ef4444")], calc: (d, p) => donchian(d, p.len) },
  { id: "stdev", name: "Standard Deviation", group: "Volatility", panel: true, params: [len], lines: [L("v", "StDev", "#94a3b8")], calc: (d, p) => ({ v: stdev(d.c, p.len) }) },
  { id: "volume", name: "Volume", group: "Volume", panel: true, params: [], lines: [L("v", "Volume", "#64748b", "hist")], calc: (d) => ({ v: d.v }) },
  { id: "volma", name: "Volume MA", group: "Volume", panel: true, params: [len], lines: [L("v", "Vol", "#64748b", "hist"), L("ma", "MA", "#f59e0b")], calc: (d, p) => ({ v: d.v, ma: sma(d.v, p.len) }) },
  { id: "obv", name: "OBV", group: "Volume", panel: true, params: [], lines: [L("v", "OBV", "#38bdf8")], calc: (d) => ({ v: obv(d) }) },
  { id: "mfi", name: "MFI", group: "Volume", panel: true, params: [P("len", "Length", 14)], lines: [L("v", "MFI", "#2dd4bf")], levels: [20, 80], calc: (d, p) => ({ v: mfi(d, p.len) }) },
  { id: "delta", name: "Delta (taker buy − sell)", group: "Order Flow", panel: true, params: [], lines: [L("v", "Delta", "#38bdf8", "hist")], levels: [0], calc: (d) => ({ v: delta(d) }) },
  { id: "voldelta", name: "Volume Delta %", group: "Order Flow", panel: true, params: [], lines: [L("v", "Δ%", "#22d3ee", "hist")], levels: [0], calc: (d) => ({ v: delta(d).map((x, i) => (d.v[i] ? (100 * x) / d.v[i] : 0)) }) },
  { id: "cvdk", name: "CVD (loaded candles)", group: "Order Flow", panel: true, params: [],
    lines: [L("v", "CVD", "#f59e0b")], calc: (d) => { let a = 0; const o = nan(d.c.length); delta(d).forEach((x, i) => { a += x; o[i] = a; }); return { v: o }; } },
];

export const INDICATOR_BY_ID = Object.fromEntries(INDICATORS.map((i) => [i.id, i])) as Record<string, IndicatorDef>;

/** Scale family. Indicators may share a pane (or sit on the price chart) only when their values are comparable on one axis. */
const SHARED_UNIT: Record<string, string> = { rsi: "pct100", stoch: "pct100", stochrsi: "pct100", mfi: "pct100", adx: "pct100", volume: "volume", volma: "volume", atr: "pricerange", stdev: "pricerange" };
export const unitOf = (id: string): string => (INDICATOR_BY_ID[id]?.panel ? SHARED_UNIT[id] ?? id : "price"); // not in table: only same-indicator instances share
export const canOverlay = (id: string): boolean => unitOf(id) === "price";

export interface IndicatorInstance { uid: string; id: string; params: Record<string, number>; colors: Record<string, string>; width: number; style: 0 | 1 | 2; visible: boolean; pane: string; showLabel: boolean }

export const ownPane = (uid: string) => `pane-${uid}`;
/** Default placement: price-scale indicators on the chart, everything else in its own pane. */
export const defaultPane = (id: string, uid: string) => (canOverlay(id) ? "main" : ownPane(uid));

export const newInstance = (id: string): IndicatorInstance => {
  const def = INDICATOR_BY_ID[id], uid = `${id}-${Math.random().toString(36).slice(2, 8)}`;
  return { uid, id, params: Object.fromEntries(def.params.map((p) => [p.key, p.def])), colors: Object.fromEntries(def.lines.map((l) => [l.key, l.color])), width: 1, style: 0, visible: true, pane: defaultPane(id, uid), showLabel: true };
};

/** Clamp user-provided params into each definition's valid range (also rejects NaN). Integer-step params (lengths) are rounded: a length of 2.5 has no meaning. */
export const sanitizeParams = (def: IndicatorDef, p: Record<string, number>): Record<string, number> =>
  Object.fromEntries(def.params.map((d) => {
    const v = Number(p?.[d.key]), c = Number.isFinite(v) ? Math.min(d.max, Math.max(d.min, v)) : d.def;
    return [d.key, Number.isInteger(d.step ?? 1) ? Math.round(c) : c];
  }));

/** Rebuild a possibly stale/hand-edited/imported instance into a safe one; null when the indicator no longer exists. Every write to the store goes through this. */
export const normalizeInstance = (raw: unknown): IndicatorInstance | null => {
  const r = raw as Partial<IndicatorInstance> | null, def = r && typeof r.id === "string" ? INDICATOR_BY_ID[r.id] : undefined;
  if (!r || !def) return null;
  const base = newInstance(def.id), uid = typeof r.uid === "string" && r.uid ? r.uid : base.uid;
  return {
    uid, id: def.id, params: sanitizeParams(def, r.params ?? {}),
    colors: { ...base.colors, ...(r.colors && typeof r.colors === "object" ? r.colors : {}) },
    width: Number.isFinite(r.width) ? Math.min(4, Math.max(1, Math.round(r.width as number))) : 1,
    style: r.style === 1 || r.style === 2 ? r.style : 0, visible: r.visible !== false, showLabel: r.showLabel !== false,
    pane: typeof r.pane === "string" && /^[\w-]{1,48}$/.test(r.pane) && (r.pane !== "main" || canOverlay(def.id)) ? r.pane : defaultPane(def.id, uid),
  };
};
