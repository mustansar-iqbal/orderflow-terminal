/** Drawing model. Points are stored in market coordinates (epoch ms, price) — never pixels — so
 *  drawings stay pinned to the market under zoom / pan / resize / timeframe changes. */
export interface Pt { t: number; p: number }
export type Dash = 0 | 1 | 2; // solid | dashed | dotted
export type Cat = "Lines" | "Fibonacci" | "Geometric" | "Annotation" | "Measure";

export interface ToolDef { id: string; label: string; cat: Cat; n: number /* points; 0 = freehand */; key?: string }

export const TOOLS: ToolDef[] = [
  { id: "trend", label: "Trend Line", cat: "Lines", n: 2, key: "t" }, { id: "hline", label: "Horizontal Line", cat: "Lines", n: 1, key: "h" },
  { id: "hray", label: "Horizontal Ray", cat: "Lines", n: 1 }, { id: "vline", label: "Vertical Line", cat: "Lines", n: 1, key: "v" },
  { id: "extended", label: "Extended Line", cat: "Lines", n: 2 }, { id: "ray", label: "Ray", cat: "Lines", n: 2 },
  { id: "info", label: "Info Line", cat: "Lines", n: 2 }, { id: "cross", label: "Cross Line", cat: "Lines", n: 1 },
  { id: "arrow", label: "Arrow", cat: "Lines", n: 2 }, { id: "extray", label: "Extended Ray", cat: "Lines", n: 2 },
  { id: "fibret", label: "Fib Retracement", cat: "Fibonacci", n: 2, key: "f" }, { id: "fibext", label: "Fib Extension", cat: "Fibonacci", n: 2 },
  { id: "fibtbe", label: "Trend-Based Fib Extension", cat: "Fibonacci", n: 3 }, { id: "fibch", label: "Fib Channel", cat: "Fibonacci", n: 3 },
  { id: "fibtz", label: "Fib Time Zones", cat: "Fibonacci", n: 2 }, { id: "fibfan", label: "Fib Fan", cat: "Fibonacci", n: 2 },
  { id: "fibarc", label: "Fib Arcs", cat: "Fibonacci", n: 2 }, { id: "fibspiral", label: "Fib Spiral", cat: "Fibonacci", n: 2 },
  { id: "rect", label: "Rectangle", cat: "Geometric", n: 2, key: "r" }, { id: "ellipse", label: "Ellipse", cat: "Geometric", n: 2 },
  { id: "triangle", label: "Triangle", cat: "Geometric", n: 3 }, { id: "pchannel", label: "Parallel Channel", cat: "Geometric", n: 3 },
  { id: "regression", label: "Regression Trend", cat: "Geometric", n: 2 }, { id: "pitchfork", label: "Pitchfork", cat: "Geometric", n: 3 },
  { id: "schiff", label: "Schiff Pitchfork", cat: "Geometric", n: 3 }, { id: "mschiff", label: "Modified Schiff Pitchfork", cat: "Geometric", n: 3 },
  { id: "disjoint", label: "Disjoint Channel", cat: "Geometric", n: 4 },
  { id: "text", label: "Text", cat: "Annotation", n: 1 }, { id: "callout", label: "Callout", cat: "Annotation", n: 2 },
  { id: "pricelabel", label: "Price Label", cat: "Annotation", n: 1 }, { id: "pricenote", label: "Price Note", cat: "Annotation", n: 2 },
  { id: "arrowup", label: "Arrow Marker (up)", cat: "Annotation", n: 1 }, { id: "arrowdown", label: "Arrow Marker (down)", cat: "Annotation", n: 1 },
  { id: "flag", label: "Flag Marker", cat: "Annotation", n: 1 }, { id: "brush", label: "Brush", cat: "Annotation", n: 0 }, { id: "highlighter", label: "Highlighter", cat: "Annotation", n: 0 },
  { id: "pricerange", label: "Price Range", cat: "Measure", n: 2 }, { id: "daterange", label: "Date / Time Range", cat: "Measure", n: 2 },
  { id: "measure", label: "Price & % Change", cat: "Measure", n: 2, key: "m" }, { id: "barcount", label: "Bars Count", cat: "Measure", n: 2 },
  { id: "rr", label: "Risk / Reward", cat: "Measure", n: 3 }, { id: "longpos", label: "Long Position (plan)", cat: "Measure", n: 3 }, { id: "shortpos", label: "Short Position (plan)", cat: "Measure", n: 3 },
];
export const TOOL_BY_ID = Object.fromEntries(TOOLS.map((t) => [t.id, t])) as Record<string, ToolDef>;
export const CATS: Cat[] = ["Lines", "Fibonacci", "Geometric", "Annotation", "Measure"];

export interface FibLevel { v: number; color: string; visible: boolean }
export interface PosParams { account: number; riskPct: number; leverage: number; feeBps: number }
export interface Style { color: string; width: number; dash: Dash; fill: string; fillOpacity: number; text: string; fontSize: number; bg: string; align: "left" | "center" | "right" }

export interface Drawing {
  id: string; tool: string; pts: Pt[]; style: Style; locked: boolean; hidden: boolean;
  /** "*" = shown on every timeframe of the symbol; otherwise only on that interval */
  tf: string; fib?: FibLevel[]; pos?: PosParams; showPrices?: boolean; extendRight?: boolean;
}

export const FIB_PALETTE = ["#94a3b8", "#ef4444", "#f59e0b", "#22c55e", "#14b8a6", "#38bdf8", "#a78bfa", "#ec4899", "#f97316"];
export const mkLevels = (vs: number[]): FibLevel[] => vs.map((v, i) => ({ v, color: FIB_PALETTE[i % FIB_PALETTE.length], visible: true }));
export const FIB_DEFAULTS: Record<string, number[]> = {
  fibret: [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1], fibext: [0, 0.618, 1, 1.272, 1.618, 2, 2.618], fibtbe: [0, 0.382, 0.5, 0.618, 1, 1.272, 1.618, 2.618],
  fibch: [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1], fibfan: [0.382, 0.5, 0.618, 0.786, 1], fibarc: [0.382, 0.5, 0.618, 0.786, 1], fibtz: [], fibspiral: [],
};
export const DEFAULT_POS: PosParams = { account: 10000, riskPct: 1, leverage: 10, feeBps: 5 };

export const DEFAULT_STYLE: Style = { color: "#38bdf8", width: 2, dash: 0, fill: "#38bdf8", fillOpacity: 0.12, text: "", fontSize: 13, bg: "#1e293b", align: "left" };
export const SCOPE_ALL = "*";
