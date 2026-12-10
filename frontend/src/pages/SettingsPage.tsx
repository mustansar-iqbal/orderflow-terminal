import { useEffect, useState } from "react";
import { bedrockState } from "../components/ai/ConfirmRun";
import { Badge, btn, Card, Notice, Page, Stat, utc } from "../components/ui";
import { AI_BASE } from "../lib/ai/client";
import { useAi } from "../lib/ai/store";
import { useUi } from "../lib/ui";
import { useStore } from "../store";

interface BackendHealth { status: string; feed_ok: boolean; last_event_age_s: number | null; active_symbols: string[]; market_data?: { status: string; reasons: string[] } }

/** Read-only status of every service plus the existing display-settings modal. No toggle here can change Bedrock, execution mode or any server setting. */
export default function SettingsPage() {
  const [be, setBe] = useState<BackendHealth | "error" | null>(null), { health, healthChecked, refreshHealth, runs, clearRuns } = useAi(), { symbol, interval, ws } = useStore();
  useEffect(() => { const c = new AbortController(); fetch("/api/health", { signal: c.signal }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status))))).then(setBe).catch((e) => { if (e?.name !== "AbortError") setBe("error"); }); return () => c.abort(); }, []);
  const st = bedrockState(health);
  return (
    <Page title="Settings" subtitle="Service status and configuration (read-only). Server-side settings are changed through their own deployment, never from this UI.">
      <Card title="Execution"><div className="grid grid-cols-2 md:grid-cols-4 gap-3"><Stat label="Execution mode" value={health?.execution_mode ?? "—"} tone={health ? "text-up" : undefined} sub="the only mode the AI service accepts; no live trading exists" /><Stat label="Symbol (AI service)" value={health?.symbol ?? "—"} sub="pinned by the service" /><Stat label="Selected symbol" value={symbol} sub={`timeframe ${interval}`} /></div></Card>
      <div className="grid gap-3 md:grid-cols-2">
        <Card title="Terminal backend" right={<Badge tone={ws === "open" ? "ok" : "bad"}>WebSocket {ws}</Badge>}>
          {be === null ? <p className="text-slate-400">Checking GET /api/health…</p> : be === "error" ? <Notice tone="bad">GET /api/health failed.</Notice> : (
            <div className="grid grid-cols-2 gap-3"><Stat label="Status" value={be.status} /><Stat label="Feed OK" value={String(be.feed_ok)} sub="WebSocket freshness only" /><Stat label="Market data" value={be.market_data?.status ?? "—"} sub={be.market_data?.reasons.join("; ")} /><Stat label="Last event age" value={be.last_event_age_s === null ? "—" : `${be.last_event_age_s.toFixed(1)}s`} /></div>)}
        </Card>
        <Card title="AI service" right={<button className="text-xs normal-case text-slate-400 hover:text-strong" onClick={() => void refreshHealth()}>Re-check</button>}>
          {!healthChecked ? <p className="text-slate-400">Checking…</p> : !health ? <Notice tone="bad">Unreachable at {AI_BASE}/health.</Notice> : (
            <div className="grid grid-cols-2 gap-3"><Stat label="Service" value={health.service} sub={utc(health.server_ms)} /><Stat label="Provider" value={`${health.provider.provider} · ${health.provider.state}`} /><Stat label="Bedrock" value={st} sub="read-only; enabled only via the service's own authorised configuration" /><Stat label="Detail" value={<span className="text-xs whitespace-normal">{health.provider.detail}</span>} /></div>)}
        </Card>
      </div>
      <Card title="Frontend"><div className="grid grid-cols-2 md:grid-cols-3 gap-3 text-xs"><Stat label="AI proxy base" value={AI_BASE} sub="VITE_AI_BASE; dev server forwards to VITE_AI (default http://127.0.0.1:8100)" /><Stat label="Backend API" value="/api, /ws" sub="same-origin proxy (VITE_BACKEND)" /><Stat label="Credentials in browser" value="none" sub="AWS access lives only in the AI service" /></div></Card>
      <Card title="Display settings and local data">
        <div className="flex flex-wrap gap-2 items-center"><button className={btn} onClick={() => useUi.getState().open("settings")}>Open chart / indicator / alert settings</button>
          <button className={btn} disabled={!runs.length} onClick={() => { if (confirm("Remove locally cached AI runs from this browser?")) clearRuns(); }}>Clear cached AI runs ({runs.length})</button></div>
      </Card>
    </Page>
  );
}
