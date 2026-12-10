import { useStore } from "../../store";

export type V = boolean | number | string | string[];
export const CATS = ["Chart Settings", "Footprint", "Volume Profile", "Order Flow", "Levels", "Drawing Tools", "Indicators", "Order Book", "Liquidity Settings", "Support/Resistance", "Liquidations", "Large Trades", "CVD & Delta", "Absorption & Divergence", "Market Context", "Diagnostics", "Workspace & Layout"] as const;
export type Cat = (typeof CATS)[number];
/** Data collection, calculation, visualization and alerts are separate switches so hiding something never starves another feature. */
export type Stage = "Data" | "Calculation" | "Visualization" | "Alerts";
export interface Def {
  key: string; cat: Cat; stage: Stage; label: string; desc?: string; type: "bool" | "num" | "range" | "select" | "color" | "multi";
  def: V; min?: number; max?: number; step?: number; options?: { v: string | number; l: string }[]; hidden?: boolean;
  /** Bridge to state that lives elsewhere (existing stores) so there is a single source of truth. */
  get?: () => V; set?: (v: V) => void;
}

const b = (key: string, cat: Cat, stage: Stage, label: string, def: boolean, desc?: string, extra: Partial<Def> = {}): Def => ({ key, cat, stage, label, desc, type: "bool", def, ...extra });
const n = (key: string, cat: Cat, stage: Stage, label: string, def: number, min: number, max: number, step = 1, desc?: string, type: "num" | "range" = "num"): Def => ({ key, cat, stage, label, desc, type, def, min, max, step });
const c = (key: string, cat: Cat, label: string, def: string): Def => ({ key, cat, stage: "Visualization", label, type: "color", def });
const s = (key: string, cat: Cat, stage: Stage, label: string, def: string | number, options: [string | number, string][], desc?: string): Def => ({ key, cat, stage, label, desc, type: "select", def, options: options.map(([v, l]) => ({ v, l })) });
const m = (key: string, cat: Cat, stage: Stage, label: string, def: string[], options: [string, string][], desc?: string): Def => ({ key, cat, stage, label, desc, type: "multi", def, options: options.map(([v, l]) => ({ v, l })) });

const st = () => useStore.getState();
const bridgeOv = (field: "srOverlays" | "liqOverlays", k: string, ls: string) => ({
  get: () => (st()[field] as unknown as Record<string, boolean>)[k],
  set: (v: V) => { const nv = { ...(st()[field] as object), [k]: v }; localStorage.setItem(ls, JSON.stringify(nv)); st().set({ [field]: nv } as never); },
});

export const DEFS: Def[] = [
  // Chart
  s("price.source", "Chart Settings", "Visualization", "Header / price-line source", "last", [["last", "Last traded price (aggTrade)"], ["mark", "Mark price"], ["mid", "Mid (best bid + ask) / 2"]], "Which Binance price the header and the chart's current-price line show. Last traded is the default; mark and index are always listed separately"),
  c("chart.up", "Chart Settings", "Up candle colour", "#0ecb81"), c("chart.down", "Chart Settings", "Down candle colour", "#f6465d"),
  c("chart.bg", "Chart Settings", "Background (default follows light / dark theme)", "#0b0e11"), b("chart.grid", "Chart Settings", "Visualization", "Show grid", true), c("chart.gridColor", "Chart Settings", "Grid colour (default follows theme)", "#1c2128"),
  s("chart.scaleMode", "Chart Settings", "Visualization", "Price scale", 0, [[0, "Normal"], [1, "Logarithmic"], [2, "Percentage"]]),
  s("chart.crosshair", "Chart Settings", "Visualization", "Crosshair", 0, [[0, "Free"], [1, "Magnet to OHLC"]]),
  b("chart.volume", "Chart Settings", "Visualization", "Volume histogram", true), b("chart.candleTimer", "Chart Settings", "Visualization", "Candle close countdown", true, "Time left until the open candle closes, under the last price on the price axis"), b("chart.seconds", "Chart Settings", "Visualization", "Show seconds on time axis", false),
  n("chart.rightOffset", "Chart Settings", "Visualization", "Right margin / future space (bars)", 6, 0, 60, 1, "Space kept right of the newest candle when following live and on Go to Live / Reset view"),
  b("chart.scaleCandlesOnly", "Chart Settings", "Visualization", "Price scale from candles only", true, "On = indicator lines drawn on the price pane (VWAP, MAs, bands) never stretch the price axis, so candles stay full-height. Off = the axis also fits those lines"),
  b("chart.autoFollow", "Chart Settings", "Visualization", "Auto-follow latest candle", true, "Off = new candles never move the view; use Go to Live to return. Live data keeps updating either way"),
  n("chart.defaultBars", "Chart Settings", "Visualization", "Default visible candles", 200, 20, 1000, 10, "Zoom level used on load, timeframe change to live, and Reset view"),
  // Drawing
  s("draw.magnet", "Drawing Tools", "Calculation", "Magnet mode", "off", [["off", "Off"], ["weak", "Weak (snap within 12px)"], ["strong", "Strong (always snap to OHLC)"]], "Snaps drawing anchors to the nearest candle open/high/low/close"),
  b("draw.keep", "Drawing Tools", "Calculation", "Keep tool active after drawing", false), c("draw.color", "Drawing Tools", "Default drawing colour", "#38bdf8"), n("draw.width", "Drawing Tools", "Visualization", "Default line width", 2, 1, 6),
  b("draw.allTf", "Drawing Tools", "Visualization", "New drawings visible on all timeframes", true, "Off = only on the timeframe they were drawn on"),
  n("draw.account", "Drawing Tools", "Calculation", "Planning: account size (USDT)", 10000, 1, 1e9, 100, "Used only by Long/Short planning tools"), n("draw.risk", "Drawing Tools", "Calculation", "Planning: risk per trade (%)", 1, 0.01, 100, 0.1),
  n("draw.leverage", "Drawing Tools", "Calculation", "Planning: leverage (×)", 10, 1, 125), n("draw.fee", "Drawing Tools", "Calculation", "Planning: taker fee (bps per side)", 5, 0, 100, 0.5),
  // Footprint (rendered on the main chart from executed aggTrades only; tick grouping is the Group selector in the top bar)
  s("fp.mode", "Footprint", "Visualization", "Cell mode", "bidask", [["bidask", "Bid × Ask"], ["volume", "Volume"], ["delta", "Delta"], ["deltavol", "Delta + Volume"], ["imbalance", "Imbalance (same row)"], ["diagonal", "Diagonal imbalance"], ["stacked", "Stacked imbalance"], ["profile", "Volume profile per candle"]]),
  n("fp.ratio", "Footprint", "Calculation", "Imbalance ratio (×)", 3, 1.1, 20, 0.5, "Dominant side must be at least this multiple of the opposite side"),
  n("fp.minVol", "Footprint", "Calculation", "Imbalance minimum volume", 0, 0, 1e6, 1, "Dominant side must trade at least this much"),
  n("fp.stack", "Footprint", "Calculation", "Stacked imbalance: minimum consecutive levels", 3, 2, 12),
  s("fp.normalize", "Footprint", "Visualization", "Colour intensity relative to", "candle", [["candle", "Busiest level of each candle"], ["visible", "Busiest level on screen"]]),
  n("fp.opacity", "Footprint", "Visualization", "Cell opacity", 0.55, 0.1, 1, 0.05, undefined, "range"),
  n("fp.cellWidth", "Footprint", "Visualization", "Cell width (% of bar spacing)", 94, 50, 100, 2, undefined, "range"),
  n("fp.fontSize", "Footprint", "Visualization", "Font size (px)", 10, 8, 16),
  s("fp.decimals", "Footprint", "Visualization", "Decimals", "auto", [["auto", "Auto"], [0, "0"], [1, "1"], [2, "2"], [3, "3"]]),
  b("fp.compact", "Footprint", "Visualization", "Compact numbers (1.2k)", true),
  c("fp.buyColor", "Footprint", "Buy / ask colour", "#0ecb81"), c("fp.sellColor", "Footprint", "Sell / bid colour", "#f6465d"),
  b("fp.poc", "Footprint", "Visualization", "Highlight each candle's POC", true), b("fp.footer", "Footprint", "Visualization", "Delta / volume footer", true),
  b("fp.strip", "Footprint", "Visualization", "OHLC strip beside each cluster", true, "Exchange candle open/close/high/low drawn at the cluster's left edge"),
  // Volume profile (built from executed aggTrades only: candles without trade coverage add nothing; price rows follow the Group selector)
  b("vp.visible", "Volume Profile", "Visualization", "Visible-range profile", false, "Profile of everything currently on screen, anchored to the right edge; follows pan/zoom"),
  b("vp.session", "Volume Profile", "Visualization", "Session profiles", false, "One profile per UTC session, drawn from the session open"),
  b("vp.fixed", "Volume Profile", "Visualization", "Fixed-range profile", false, "Range stored with 'Fix to visible' in the Profile menu"),
  b("vp.composite", "Volume Profile", "Visualization", "Composite profile (last N sessions)", false, "All trades of the last N sessions merged into one profile, drawn at the right edge"),
  n("vp.compositeDays", "Volume Profile", "Calculation", "Composite: sessions", 5, 2, 30),
  b("vp.developing", "Volume Profile", "Visualization", "Developing POC / VAH / VAL", false, "Step lines of each session's POC / value area as it builds, candle by candle"),
  n("vp.sessionHour", "Volume Profile", "Calculation", "Session open (UTC hour)", 0, 0, 23, 1, "0 = UTC day"),
  n("vp.vaPct", "Volume Profile", "Calculation", "Value area (% of volume)", 70, 50, 95, 1),
  b("vp.split", "Volume Profile", "Visualization", "Buy / sell split", true, "Off = single volume colour. Per-candle profile is the 'Volume Profile' footprint mode"),
  n("vp.width", "Volume Profile", "Visualization", "Max profile width (px)", 130, 40, 400, 10),
  n("vp.opacity", "Volume Profile", "Visualization", "Opacity", 0.5, 0.1, 1, 0.05, undefined, "range"),
  n("vp.rowPx", "Volume Profile", "Visualization", "Minimum row height (px)", 3, 1, 12, 1, "Finer price rows are merged for drawing; POC / value area are still computed on the full-resolution rows"),
  b("vp.poc", "Volume Profile", "Visualization", "POC line", true), b("vp.va", "Volume Profile", "Visualization", "VAH / VAL lines", true), b("vp.vaShade", "Volume Profile", "Visualization", "Shade value area", true),
  b("vp.hvn", "Volume Profile", "Visualization", "High-volume nodes (HVN)", false), b("vp.lvn", "Volume Profile", "Visualization", "Low-volume nodes (LVN)", false),
  n("vp.hvnRatio", "Volume Profile", "Calculation", "HVN: min volume (× mean row)", 1.5, 1, 5, 0.1), n("vp.lvnRatio", "Volume Profile", "Calculation", "LVN: max volume (× mean row)", 0.5, 0.05, 1, 0.05),
  b("vp.labels", "Volume Profile", "Visualization", "Price labels on POC / VAH / VAL", true),
  c("vp.buyColor", "Volume Profile", "Buy colour", "#0ecb81"), c("vp.sellColor", "Volume Profile", "Sell colour", "#f6465d"), c("vp.pocColor", "Volume Profile", "POC colour", "#fcd535"),
  c("vp.vaColor", "Volume Profile", "VAH / VAL colour", "#38bdf8"), c("vp.hvnColor", "Volume Profile", "HVN colour", "#a78bfa"), c("vp.lvnColor", "Volume Profile", "LVN colour", "#94a3b8"),
  s("vp.panelSource", "Volume Profile", "Visualization", "Side-panel profile source", "visible", [["visible", "Visible range"], ["session", "Current session"], ["composite", "Composite"], ["fixed", "Fixed range"]], "Used when the right panel shows Volume Profile (Settings → Panels & Layout)"),
  { key: "vp.fixedFrom", cat: "Volume Profile", stage: "Data", label: "Fixed range start (epoch ms)", type: "num", def: 0, min: 0, max: 4e12, hidden: true },
  { key: "vp.fixedTo", cat: "Volume Profile", stage: "Data", label: "Fixed range end (epoch ms)", type: "num", def: 0, min: 0, max: 4e12, hidden: true },
  // Order flow panes
  s("of.deltaMode", "Order Flow", "Visualization", "Delta pane histogram", "delta", [["delta", "Delta (buy − sell)"], ["pct", "Delta % of volume"]], "% mode makes thin and heavy candles comparable; the CVD line stays in volume"),
  b("of.stackedMarks", "Order Flow", "Visualization", "Mark stacked imbalances on the delta pane", false, "▲ stacked buy imbalance / ▼ stacked sell imbalance per candle, from executed trades (uses Footprint ratio / stack settings)"),
  b("of.tab", "Order Flow", "Visualization", "Show Order Flow tab", true, "Recent candles: delta, delta %, buy / sell volume, stacked imbalances and signals"),
  n("of.rows", "Order Flow", "Visualization", "Order Flow tab: candles listed", 100, 20, 500, 10),
  // Levels (computed from loaded candles; UTC day / Monday-UTC week)
  b("lv.pd", "Levels", "Visualization", "Previous day high / low", false), b("lv.pw", "Levels", "Visualization", "Previous week high / low", false),
  b("lv.sess", "Levels", "Visualization", "Current session high / low", false),
  b("lv.ib", "Levels", "Visualization", "Initial balance high / low", false, "High / low of the first N minutes of the session"), n("lv.ibMin", "Levels", "Calculation", "Initial balance: minutes", 60, 5, 240, 5),
  b("lv.or", "Levels", "Visualization", "Opening range high / low", false), n("lv.orMin", "Levels", "Calculation", "Opening range: minutes", 15, 1, 120, 1),
  b("lv.avwap", "Levels", "Visualization", "Anchored VWAP", false, "Anchor with 'Anchor VWAP at view start' in the Levels menu. Session VWAP / EMA / SMA are in the Indicators library"),
  { key: "lv.avwapFrom", cat: "Levels", stage: "Data", label: "Anchored VWAP anchor (epoch ms)", type: "num", def: 0, min: 0, max: 4e12, hidden: true },
  b("lv.labels", "Levels", "Visualization", "Level labels", true), n("lv.width", "Levels", "Visualization", "Line width", 1, 1, 4),
  c("lv.pdColor", "Levels", "Previous day colour", "#e0b341"), c("lv.pwColor", "Levels", "Previous week colour", "#f0883e"), c("lv.sessColor", "Levels", "Session colour", "#8b949e"),
  c("lv.ibColor", "Levels", "Initial balance colour", "#58a6ff"), c("lv.orColor", "Levels", "Opening range colour", "#bc8cff"), c("lv.avwapColor", "Levels", "Anchored VWAP colour", "#ff7b72"),
  // Indicators
  b("ind.enabled", "Indicators", "Calculation", "Calculate & render indicators", true, "Off stops all indicator maths; the list is kept"), n("ind.paneHeight", "Indicators", "Visualization", "Default indicator pane height (px)", 130, 60, 400, 10),
  n("ind.paneMin", "Indicators", "Visualization", "Minimum pane height (px)", 60, 40, 300, 10, "Drag handles cannot shrink a pane below this"), n("ind.paneMax", "Indicators", "Visualization", "Maximum pane height (px)", 400, 100, 800, 10),
  n("ind.mainMinH", "Indicators", "Visualization", "Minimum main chart height (px)", 260, 120, 800, 10, "Indicator panes scroll instead of squeezing the candles below this"),
  n("ind.panesMaxPct", "Indicators", "Visualization", "Max share of chart area for panes (%)", 30, 10, 80, 5, undefined, "range"),
  b("ind.labels", "Indicators", "Visualization", "Show indicator labels", true, "Hides the legend and pane titles; indicators keep running (manage them from the Indicators panel)"),
  b("ind.values", "Indicators", "Visualization", "Show latest values in labels", true), b("ind.legendOpen", "Indicators", "Visualization", "Expand the price-chart indicator legend", true),
  s("ind.scaleValues", "Indicators", "Visualization", "Last-value tags on the price scale", "panes", [["off", "Off"], ["panes", "Pane indicators"], ["all", "All indicators"]], "Primary line of each indicator"),
  // Order book (sorting & filters live in the book's own header and are persisted there)
  b("ws.showBook", "Order Book", "Visualization", "Show order book panel", true, "Sorting, filters, grouping and top-N are in the Order Book header", { }),
  s("ws.rightMode", "Workspace & Layout", "Visualization", "Right panel content", "book", [["book", "Order book"], ["profile", "Volume profile"], ["both", "Order book + volume profile"]], "Hide the whole panel with the 'Show order book panel' switch"),
  // Liquidity / S&R
  b("sr.walls", "Liquidity Settings", "Visualization", "Show order-book walls on chart", true, undefined, bridgeOv("srOverlays", "walls", "srOverlays")),
  b("sr.wallLabels", "Liquidity Settings", "Visualization", "Wall labels", true, "Off keeps the wall lines but drops their text"),
  b("sr.zoneLabels", "Liquidity Settings", "Visualization", "Zone labels", true), b("sr.zoneFills", "Liquidity Settings", "Visualization", "Zone fills", true, "Off draws zone outlines only, so candles stay uncovered"),
  n("ov.maxLabels", "Liquidity Settings", "Visualization", "Max visible labels per overlay", 8, 0, 50, 1, "Crowded labels beyond this are hidden (largest kept); hover the lines/markers for details"),
  n("ov.labelGap", "Liquidity Settings", "Visualization", "Label spacing (px)", 18, 10, 48, 2, "Higher = fewer, cleaner labels", "range"),
  n("liqty.minWallUsd", "Liquidity Settings", "Visualization", "Min wall size to display (USD)", 0, 0, 1e8, 50000, "Display filter only; backend still collects every wall"),
  n("liqty.maxDistPct", "Liquidity Settings", "Visualization", "Max wall distance from price (%)", 5, 0.1, 50, 0.1, undefined, "range"),
  b("sr.zones", "Support/Resistance", "Visualization", "Show S/R zones on chart", true, undefined, bridgeOv("srOverlays", "zones", "srOverlays")),
  b("sr.trades", "Support/Resistance", "Visualization", "Show large-trade markers on chart (live-only, new executions since activation)", false, undefined, bridgeOv("srOverlays", "trades", "srOverlays")),
  n("sr.nSupport", "Support/Resistance", "Visualization", "Nearest support zones shown", 3, 0, 20), n("sr.nResistance", "Support/Resistance", "Visualization", "Nearest resistance zones shown", 3, 0, 20),
  n("sr.minScore", "Support/Resistance", "Visualization", "Min confluence score shown", 0, 0, 100, 1, "Heuristic score, not a probability", "range"),
  // Liquidations
  b("liq.markers", "Liquidations", "Visualization", "Liquidation markers", true, undefined, bridgeOv("liqOverlays", "markers", "liqOverlays")),
  b("liq.large", "Liquidations", "Visualization", "Large-liquidation markers", true, undefined, bridgeOv("liqOverlays", "large", "liqOverlays")),
  b("liq.zones", "Liquidations", "Visualization", "Liquidation zones", false, undefined, bridgeOv("liqOverlays", "zones", "liqOverlays")),
  b("liq.clusters", "Liquidations", "Visualization", "Liquidation clusters", true, undefined, bridgeOv("liqOverlays", "clusters", "liqOverlays")),
  n("liq.alertUsd", "Liquidations", "Alerts", "Alert on single liquidation ≥ (USD, 0 = off)", 0, 0, 1e9, 10000, "Binance forceOrder is a throttled snapshot stream: events can be missing"),
  { key: "data.liqHistory", cat: "Liquidations", stage: "Data", label: "Observed liquidations kept in memory", desc: "Bounds client memory; older events are dropped", type: "num", def: 2000, min: 100, max: 20000, step: 100,
    get: () => st().liqMax, set: (v) => { const x = Number(v); localStorage.setItem("liqMax", String(x)); st().set({ liqMax: x, liqs: st().liqs.slice(0, x) }); } },
  // Large trades
  n("data.largeBuffer", "Large Trades", "Data", "Historical large trades kept in memory", 100, 20, 2000, 20, "HISTORICAL mode only; bounded buffer. The backend decides what counts as large"),
  n("lt.maxVisible", "Large Trades", "Visualization", "LIVE feed: max visible events", 50, 5, 500, 5, "Oldest events drop off when exceeded"),
  n("lt.retentionMin", "Large Trades", "Visualization", "LIVE feed: keep events for (minutes, 0 = until max count)", 30, 0, 1440, 5),
  b("lt.markerHist", "Large Trades", "Visualization", "Also show HISTORICAL large-trade markers on chart", false, "Separate from live markers: trades executed before this session was activated, drawn hollow and labelled HISTORICAL"),
  n("lt.minUsd", "Large Trades", "Visualization", "Min notional to list (USD)", 0, 0, 1e9, 10000, "Display filter on trades the backend already classified as large"),
  m("lt.sides", "Large Trades", "Visualization", "Sides shown", ["buy", "sell"], [["buy", "Buy (aggressor)"], ["sell", "Sell (aggressor)"]]),
  // CVD & Delta
  b("cvd.show", "CVD & Delta", "Visualization", "Show Delta / CVD pane", true), n("cvd.height", "CVD & Delta", "Visualization", "Delta / CVD pane height (px)", 160, 60, 500, 10, "Also: drag the handle above the pane"), b("cvd.collapsed", "CVD & Delta", "Visualization", "Collapse Delta / CVD pane to its title bar", false), b("cvd.line", "CVD & Delta", "Visualization", "Show CVD line", true), b("cvd.bars", "CVD & Delta", "Visualization", "Show delta bars", true),
  // Absorption & divergence
  b("abs.calc", "Absorption & Divergence", "Calculation", "Detect absorption / exhaustion", true), b("abs.show", "Absorption & Divergence", "Visualization", "Show absorption markers", true),
  n("abs.lookback", "Absorption & Divergence", "Calculation", "Volume/delta baseline lookback (candles)", 50, 10, 500), n("abs.deltaZ", "Absorption & Divergence", "Calculation", "Min |delta| z-score", 1.5, 0.5, 6, 0.1),
  n("abs.maxMoveAtr", "Absorption & Divergence", "Calculation", "Max price progress (× ATR)", 0.35, 0.05, 2, 0.05), n("abs.confirm", "Absorption & Divergence", "Calculation", "Confirmation candles", 2, 0, 10),
  b("div.calc", "Absorption & Divergence", "Calculation", "Detect CVD divergence", true), b("div.show", "Absorption & Divergence", "Visualization", "Show divergence markers", true),
  n("div.pivot", "Absorption & Divergence", "Calculation", "Pivot strength (bars each side)", 3, 1, 10), n("div.lookback", "Absorption & Divergence", "Calculation", "Max bars between pivots", 40, 8, 200), n("div.minCvd", "Absorption & Divergence", "Calculation", "Min CVD change (% of avg volume×bars)", 5, 0, 100),
  b("abs.alert", "Absorption & Divergence", "Alerts", "Alert on new confirmed signals", false),
  // Market context
  b("ctx.calc", "Market Context", "Calculation", "Compute market context", true), b("ctx.show", "Market Context", "Visualization", "Show Market Context tab", true),
  n("ctx.imbalance", "Market Context", "Calculation", "Book imbalance threshold (±)", 0.15, 0.02, 0.9, 0.01), n("ctx.trendBars", "Market Context", "Calculation", "Trend lookback (candles)", 50, 10, 300),
  n("ctx.nearPct", "Market Context", "Calculation", "'Nearby' distance (% of price)", 0.3, 0.05, 5, 0.05), n("ctx.recentMin", "Market Context", "Calculation", "Recent window for trades/liqs (min)", 15, 1, 240),
  // Diagnostics
  n("diag.staleMs", "Diagnostics", "Calculation", "Stale-data threshold (ms)", 5000, 1000, 60000, 500), b("diag.show", "Diagnostics", "Visualization", "Show diagnostics tab", true),
  m("alert.kinds", "Diagnostics", "Alerts", "Alert channels", ["toast"], [["toast", "On-screen toast"], ["sound", "Beep"]]),
  // Workspace (panel sizes are persisted by the layout hook; visibility/tab/view are settings so presets can drive them)
  b("ws.showBottom", "Workspace & Layout", "Visualization", "Show bottom panel", true), s("ws.view", "Workspace & Layout", "Visualization", "Main view", "chart", [["chart", "Chart"], ["footprint", "Footprint"], ["split", "Chart + Footprint"]], undefined),
  { key: "ws.tab", cat: "Workspace & Layout", stage: "Visualization", label: "Bottom tab", type: "select", def: "large", hidden: true, options: ["large", "sr", "ctx", "liq", "tape", "of", "diag"].map((v) => ({ v, l: v })) },
];
// ws.view bridges the existing store field (persisted under "view")
const view = DEFS.find((d) => d.key === "ws.view")!;
view.get = () => st().view; view.set = (v) => { st().set({ view: v as "chart" }); localStorage.setItem("view", String(v)); };

export const DEF_BY_KEY: Record<string, Def> = Object.fromEntries(DEFS.map((d) => [d.key, d]));
