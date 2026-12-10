import { lazy, Suspense, useEffect, useState, type ComponentType } from "react";
import Alerts from "./Alerts";
import { bedrockState } from "./ai/ConfirmRun";
import ErrorBoundary, { FaultBanner } from "./ErrorBoundary";
import { InstanceMenu } from "./InstanceEditor";
import SettingsModal from "./SettingsModal";
import SideNav, { loadNavCollapsed, saveNavCollapsed } from "./SideNav";
import SymbolPicker from "./SymbolPicker";
import { Badge, type Tone } from "./ui";
import App from "../App";
import { useAi } from "../lib/ai/store";
import { marketDataView, useFeedStatus, useNow } from "../lib/feedStatus";
import { Link, matchRoute, ROUTES, usePathname, type RoutePath } from "../lib/router";
import { useTheme } from "../lib/theme";
import { useUi } from "../lib/ui";
import { useStore } from "../store";
import { startWs } from "../ws";

const PAGES: Record<RoutePath, ComponentType> = {
  "/": lazy(() => import("../pages/Dashboard")), "/market": App, "/orderflow": lazy(() => import("../pages/Orderflow")), "/orderbook": lazy(() => import("../pages/OrderBookPage")),
  "/liquidations": lazy(() => import("../pages/LiquidationsPage")), "/ai-intelligence": lazy(() => import("../pages/AiIntelligence")), "/workflow": lazy(() => import("../pages/AgentWorkflow")),
  "/history": lazy(() => import("../pages/AnalysisHistory")), "/backtesting": lazy(() => import("../pages/Backtesting")), "/strategy-lab": lazy(() => import("../pages/StrategyLab")), "/settings": lazy(() => import("../pages/SettingsPage")),
};
const FEED_TONE: Record<string, Tone> = { LIVE: "ok", DEGRADED: "warn", CONNECTING: "info", RECONNECTING: "warn", "STALE DATA": "warn", DISCONNECTED: "bad", ERROR: "bad" };
const Dot = ({ tone, label, title }: { tone: "ok" | "warn" | "bad" | "mute"; label: string; title: string }) => (
  <span className="flex items-center gap-1.5 whitespace-nowrap" title={title}><i className={`inline-block w-2 h-2 rounded-full ${{ ok: "bg-up", warn: "bg-amber-400", bad: "bg-down", mute: "bg-slate-500" }[tone]}`} />{label}</span>
);

const THEME_UI = { system: ["◐", "System"], light: ["☀", "Light"], dark: ["☾", "Dark"] } as const;
/** Cycles System → Light → Dark. System (default) follows the OS and updates live when it changes. */
export function ThemeToggle() {
  const { pref, mode, cycle } = useTheme(), [icon, name] = THEME_UI[pref];
  return <button aria-label={`Theme: ${name}. Click to change`} title={`Theme: ${name}${pref === "system" ? ` (OS is ${mode})` : ""} — click to switch System / Light / Dark`}
    className="px-2 h-7 rounded border border-line hover:text-strong whitespace-nowrap" onClick={cycle}>{icon} {name}</button>;
}

function Header({ onMarket }: { onMarket: boolean }) {
  const { symbol, interval, ws, lastEventAt } = useStore(), status = useStore((s) => s.status), feed = useFeedStatus(), mv = marketDataView(feed.status, status?.market_data);
  const { health, healthChecked, pending } = useAi(), st = bedrockState(health), now = useNow(1000);
  const ai = pending?.state === "unknown" ? (["bad", "AI run UNKNOWN"] as const) : !healthChecked ? (["mute", "AI checking"] as const) : !health ? (["bad", "AI unreachable"] as const) : st === "enabled" ? (["ok", "AI ready"] as const) : (["warn", `AI ${st.replace("_", " ")}`] as const);
  return (
    <header className="shrink-0 bg-panel border-b border-line flex flex-wrap items-center gap-x-4 gap-y-1 px-3 min-h-11 py-1 text-xs text-slate-300">
      <Link to="/" className="font-bold text-accent text-sm tracking-wide whitespace-nowrap" title="Dashboard">◆ Orderflow Terminal</Link>
      {onMarket ? <b className="text-slate-100 text-sm" title="Change the symbol in the chart toolbar below">{symbol}</b> : <SymbolPicker />}
      <span title="Timeframe (change it in the Market Analysis or Orderflow toolbar)" className="text-slate-400">TF <b className="mono text-slate-100">{interval}</b></span>
      <Badge tone={FEED_TONE[mv.badge] ?? "mute"} title={mv.note || feed.detail}>Market {mv.badge}</Badge>
      <Dot tone={ws === "open" ? "ok" : ws === "closed" ? "bad" : "warn"} label={`Backend ${ws}`} title="WebSocket to the terminal backend" />
      {pending?.state === "unknown" ? <Link to="/ai-intelligence"><Dot tone={ai[0]} label={ai[1]} title="A previous analysis request has an unknown outcome and may still be running. Click to review." /></Link> : <Dot tone={ai[0]} label={ai[1]} title={health ? `${health.provider.provider}: ${health.provider.state} · ${health.execution_mode}` : "GET /health of the AI service"} />}
      <span className="ml-auto flex items-center gap-3">
        <span title="Last message received from the backend" className="text-slate-400">updated <b className="mono text-slate-200">{lastEventAt ? `${Math.max(0, Math.round((now - lastEventAt) / 1000))}s ago` : "—"}</b></span>
        <ThemeToggle />
        <button aria-label="Open settings" title="Display settings" className="px-2 h-7 rounded border border-line hover:text-strong" onClick={() => useUi.getState().open("settings")}>⚙ Settings</button>
      </span>
    </header>
  );
}

export default function Shell() {
  const path = usePathname(), route = matchRoute(path), Page = route ? PAGES[route] : null, refreshHealth = useAi((s) => s.refreshHealth);
  useEffect(() => startWs(), []);
  const [navMin, setNavMin] = useState(loadNavCollapsed);
  useEffect(() => saveNavCollapsed(navMin), [navMin]);
  useEffect(() => { void refreshHealth(); const i = setInterval(() => { if (!document.hidden) void refreshHealth(); }, 30_000); return () => clearInterval(i); }, [refreshHealth]);
  const nav = (cls: (on: boolean) => string, short: boolean) => ROUTES.map((r) => (
    <Link key={r.path} to={r.path} title={r.label} className={cls(r.path === route)}><span aria-hidden className="w-5 text-center shrink-0">{r.icon}</span><span className={short ? "" : "truncate"}>{r.label}</span></Link>));
  return (
    <div className="h-full flex flex-col bg-bg">
      <Header onMarket={route === "/market"} />
      <nav aria-label="Primary" className="md:hidden shrink-0 flex overflow-x-auto bg-panel border-b border-line">
        {nav((on) => `flex items-center gap-1 px-3 h-9 whitespace-nowrap text-xs ${on ? "text-accent border-b-2 border-accent" : "text-slate-400 hover:text-strong"}`, true)}
      </nav>
      <div className="flex-1 min-h-0 flex">
        <SideNav route={route} collapsed={navMin} onToggle={() => setNavMin(!navMin)} />
        <main className="flex-1 min-w-0 min-h-0 relative">
          {Page ? <ErrorBoundary key={route} label={ROUTES.find((r) => r.path === route)?.label ?? "Page"}><Suspense fallback={<div role="status" className="p-4 text-slate-400">Loading…</div>}><Page /></Suspense></ErrorBoundary>
            : <div role="alert" className="p-6 text-slate-300">No page at <span className="mono">{path}</span>. <Link to="/" className="text-accent underline">Go to Dashboard</Link></div>}
        </main>
      </div>
      <Alerts /><FaultBanner /><ErrorBoundary label="Settings"><SettingsModal /></ErrorBoundary><ErrorBoundary label="Indicators"><InstanceMenu /></ErrorBoundary>
    </div>
  );
}
