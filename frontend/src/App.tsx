import { useEffect, useState } from "react";
import Alerts from "./components/Alerts";
import ErrorBoundary, { FaultBanner } from "./components/ErrorBoundary";
import { InstanceMenu } from "./components/InstanceEditor";
import IndicatorsPanel from "./components/IndicatorsPanel";
import MarketContextPanel from "./components/MarketContextPanel";
import SettingsModal from "./components/SettingsModal";
import { useSetting, useSettings } from "./lib/settings/store";
import Diagnostics from "./components/Diagnostics";
import { LargeTrades, TapePanel } from "./components/Feeds";
import Liquidations from "./components/Liquidations";
import FootprintCanvas from "./components/FootprintCanvas";
import OrderFlowTable from "./components/OrderFlowTable";
import OrderBook from "./components/OrderBook";
import PriceChart from "./components/PriceChart";
import VolumeProfilePanel from "./components/VolumeProfilePanel";
import SrPanel from "./components/SrPanel";
import StatusBar from "./components/StatusBar";
import { DEFAULT_LAYOUT, Splitter, useLayout } from "./lib/layout";
import { useStore } from "./store";
import { startWs } from "./ws";

const TABS = [["large", "Large Trades"], ["sr", "Liquidity & S/R Levels"], ["ctx", "Market Context"], ["liq", "Liquidations"], ["tape", "Speed of Tape"], ["of", "Order Flow"], ["diag", "Diagnostics"]] as const;
type Tab = (typeof TABS)[number][0];
const btn = "px-2.5 h-6 rounded text-xs border border-line text-slate-400 hover:text-white";

const CHART_COL_MIN = 460; // px of window height always kept for header/status bars + chart column; the bottom panel yields first

export default function App() {
  useEffect(() => startWs(), []);
  const [winH, setWinH] = useState(innerHeight);
  useEffect(() => { const f = () => setWinH(innerHeight); addEventListener("resize", f); return () => removeEventListener("resize", f); }, []);
  const view = useStore((s) => s.view);
  const tab = useSetting<Tab>("ws.tab"), showBook = useSetting<boolean>("ws.showBook"), showBottom = useSetting<boolean>("ws.showBottom");
  const rightMode = useSetting<string>("ws.rightMode"), showOf = useSetting<boolean>("of.tab"), showCtx = useSetting<boolean>("ctx.show"), showDiag = useSetting<boolean>("diag.show");
  const setS = useSettings((s) => s.set), setTab = (t: Tab) => setS("ws.tab", t);
  const { layout: L0, patch, reset } = useLayout(), bottomMax = Math.max(80, Math.min(600, winH - CHART_COL_MIN)), L = { ...L0, bottom: Math.min(L0.bottom, bottomMax), showBook, showBottom }; // sizes: layout hook; visibility: settings (so presets control it)
  const tabs = TABS.filter(([id]) => (id !== "ctx" || showCtx) && (id !== "of" || showOf) && (id !== "diag" || showDiag));
  return (
    <div className="h-full flex flex-col bg-bg">
      <StatusBar />
      <div className="flex-1 min-h-0 flex">
        <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
          <div className="flex-1 min-h-0 flex flex-col relative">
            {/* One PriceChart for every view: footprint is a layer on it (shared time/price/crosshair, drawings and indicators kept); Split still pairs it with the legacy footprint canvas */}
            <div className="min-h-0 flex-1" style={view === "split" ? { flex: "none", height: L.chart } : undefined}><ErrorBoundary label="Chart"><PriceChart showDelta /></ErrorBoundary></div>
            {view === "split" && <Splitter axis="y" value={L.chart} onChange={(chart) => patch({ chart })} min={150} max={900} dir={1} reset={DEFAULT_LAYOUT.chart} />}
            {view === "split" && <div className="flex-1 min-h-0"><ErrorBoundary label="Footprint"><FootprintCanvas /></ErrorBoundary></div>}
            <ErrorBoundary label="Indicators"><IndicatorsPanel slot="float" /></ErrorBoundary>
          </div>
          {L.showBottom && <Splitter axis="y" value={L.bottom} onChange={(bottom) => patch({ bottom })} min={80} max={bottomMax} dir={-1} reset={DEFAULT_LAYOUT.bottom} />}
          <div className="bg-panel flex flex-col shrink-0" style={{ height: L.showBottom ? L.bottom : 32 }}>
            <div className="flex items-center h-8 shrink-0 border-b border-line px-1 gap-1">
              <div className="flex h-full min-w-0 flex-1 overflow-x-auto whitespace-nowrap" role="tablist">{tabs.map(([id, label]) => (
                <button key={id} role="tab" onClick={() => { setTab(id); setS("ws.showBottom", true); if ((id === "liq" || id === "sr") && L.bottom < 380) patch({ bottom: 380 }); }}
                  className={`px-3 h-full text-sm ${tab === id && L.showBottom ? "text-accent border-b-2 border-accent" : "text-slate-400 hover:text-white"}`}>{label}</button>
              ))}</div>
              <span className="flex shrink-0 items-center gap-1 pr-1">
                <button className={btn} onClick={() => setS("ws.showBook", !showBook)}>{L.showBook ? "Hide" : "Show"} Order Book</button>
                <button className={btn} onClick={() => setS("ws.showBottom", !showBottom)}>{L.showBottom ? "Collapse ▾" : "Expand ▴"}</button>
                <button className={btn} onClick={reset} title={`Reset sizes to default (${DEFAULT_LAYOUT.sidebar}/${DEFAULT_LAYOUT.bottom}px)`}>Reset layout</button>
              </span>
            </div>
            {L.showBottom && (
              <div className="flex-1 min-h-0 overflow-hidden"><ErrorBoundary key={tab} label="Panel">
                {tab === "large" && <LargeTrades />}{tab === "sr" && <SrPanel />}{tab === "liq" && <Liquidations />}
                {tab === "ctx" && <MarketContextPanel />}{tab === "tape" && <TapePanel />}{tab === "of" && <OrderFlowTable />}{tab === "diag" && <Diagnostics />}
              </ErrorBoundary></div>
            )}
          </div>
        </div>
        {L.showBook && <>
          <Splitter axis="x" value={L.sidebar} onChange={(sidebar) => patch({ sidebar })} min={220} max={640} dir={-1} reset={DEFAULT_LAYOUT.sidebar} />
          <aside className="shrink-0 bg-panel min-h-0" style={{ width: L.sidebar, maxWidth: "30vw" }}>{rightMode !== "profile" && <div className={rightMode === "both" ? "h-1/2 min-h-0" : "h-full"}><ErrorBoundary label="Order Book"><OrderBook /></ErrorBoundary></div>}
            {rightMode !== "book" && <div className={`min-h-0 ${rightMode === "both" ? "h-1/2 border-t border-line" : "h-full"}`}><ErrorBoundary label="Volume Profile"><VolumeProfilePanel /></ErrorBoundary></div>}</aside>
        </>}
        <ErrorBoundary label="Indicators"><IndicatorsPanel slot="dock" /></ErrorBoundary>
      </div>
      <Alerts /><FaultBanner /><ErrorBoundary label="Settings"><SettingsModal /></ErrorBoundary><ErrorBoundary label="Indicators"><InstanceMenu /></ErrorBoundary>
    </div>
  );
}
