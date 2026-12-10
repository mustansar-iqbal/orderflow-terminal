import { useAi, useCurrentRun } from "../lib/ai/store";
import { Link } from "../lib/router";
import AnalysisView from "../components/ai/AnalysisView";
import { bedrockState } from "../components/ai/ConfirmRun";
import RunPanel from "../components/ai/RunPanel";
import { Badge, Card, Empty, Notice, Page, Stat, utc } from "../components/ui";

const STATE_TONE = { enabled: "ok", disabled: "warn", not_configured: "bad", unknown: "mute" } as const;

export default function AiIntelligence() {
  const { health, healthError, healthAt, healthChecked, runs, refreshHealth } = useAi(), cur = useCurrentRun();
  const st = bedrockState(health), last = runs[0];
  return (
    <Page title="AI Intelligence" subtitle="Seven-agent analysis of one live snapshot (paper only: an opinion, never an order). Results are the service's real output."
      actions={<Link to="/workflow" className="text-xs text-accent hover:underline">Open Agent Workflow →</Link>}>
      <Card title="AI service status" right={<button className="text-xs text-slate-400 hover:text-strong" onClick={() => void refreshHealth()}>Re-check (GET /health, no model call)</button>}>
        {!healthChecked ? <p className="text-slate-400">Checking…</p> : !health ? <Notice tone="bad">AI service unreachable{healthError ? `: ${healthError}` : ""}. Start it on port 8100 (the dev server proxies it at /ai-api). Last check {utc(healthAt)}.</Notice> : (
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <Stat label="Service" value={<Badge tone="ok">reachable</Badge>} sub={`${health.service} · symbol ${health.symbol}`} />
            <Stat label="Execution mode" value={health.execution_mode} sub="live trading does not exist" tone="text-up" />
            <Stat label="Provider" value={`${health.provider.provider} · ${health.provider.state}`} sub={health.provider.detail} />
            <Stat label="Bedrock" value={<Badge tone={STATE_TONE[st]}>{st}</Badge>} sub="as reported by /health; AWS access is never verified there. This UI cannot change it." />
            <Stat label="Retry configuration" value="not exposed" sub="/health does not report it" />
            <Stat label="Last analysis (this browser)" value={last ? last.status : "none yet"} sub={last ? utc(last.created_at) : "the service keeps results in memory only"} />
          </div>)}
      </Card>
      <Card title="Run"><RunPanel /></Card>
      {cur ? <AnalysisView r={cur} mode={health?.execution_mode} /> : <Empty>No analysis result yet. Use <b>Run Analysis</b>, or open an earlier run from <Link to="/history" className="text-accent">Analysis History</Link>.</Empty>}
    </Page>
  );
}
