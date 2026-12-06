import { useState } from "react";
import { workflowNodes, type NodeId, type NodeState, type WfNode } from "../lib/ai/derive";
import { useAi, useCurrentRun } from "../lib/ai/store";
import { Link } from "../lib/router";
import AgentReport, { reportOf } from "../components/ai/AgentReport";
import { Badge, Card, Empty, Notice, Page, utc, type Tone } from "../components/ui";
import type { AgentName } from "../lib/ai/types";

const TONE: Record<NodeState, Tone> = { completed: "ok", failed: "bad", blocked: "warn", skipped: "mute", pending: "mute" };
const COLS = ["Collect", "Analysts (parallel)", "Researchers (parallel)", "Code debate", "Trader", "Decision"];
const AGENTS: NodeId[] = ["trend", "structure", "orderflow", "momentum", "bull", "bear", "trader"];

export default function AgentWorkflow() {
  const r = useCurrentRun(), running = useAi((s) => s.running), unknown = useAi((s) => s.pending?.state === "unknown"), [sel, setSel] = useState<NodeId>("trader");
  const nodes = workflowNodes(r), node = nodes.find((n) => n.id === sel) as WfNode;
  const ex = node.execution;
  return (
    <Page title="Agent Workflow" subtitle="Pipeline of the real analysis run. States come from the persisted result (executions), never from guessed live progress."
      actions={r && <span className="text-xs text-slate-400">run <span className="mono text-slate-200">{r.analysis_run_id}</span> · {utc(r.created_at)}</span>}>
      <Notice tone="info">Real analysis results only. The offline synthetic demo (<span className="mono">ai/demo</span>) is a separate tool and is never mixed into this view.</Notice>
      {unknown && <Notice tone="bad">A previous analysis request has an UNKNOWN outcome and may still be running. Nothing is shown for it here; see AI Intelligence.</Notice>}
      {running && <Notice>A real analysis request is in flight. The service exposes no per-agent events, so no agent is marked running; the completed workflow appears when the result arrives.</Notice>}
      {!r && <Empty>No analysis loaded: every stage is pending. Run one from <Link to="/ai-intelligence" className="text-accent">AI Intelligence</Link> or open one from <Link to="/history" className="text-accent">Analysis History</Link>.</Empty>}
      <div className="overflow-x-auto"><div className="grid grid-cols-6 gap-2 min-w-[1000px]">
        {COLS.map((c, ci) => (
          <div key={c} className="flex flex-col gap-2"><div className="text-[10px] uppercase text-slate-500 text-center">{c}</div>
            <div className="flex-1 flex flex-col justify-center gap-2 relative">
              {nodes.filter((n) => n.column === ci).map((n) => (
                <button key={n.id} onClick={() => setSel(n.id)} aria-pressed={sel === n.id} aria-label={`${n.label}: ${n.state}`}
                  className={`text-left bg-panel border rounded p-2 hover:border-accent ${sel === n.id ? "border-accent" : "border-line"}`}>
                  <div className="flex items-center justify-between gap-1"><b className="text-slate-100 text-xs">{n.label}</b><Badge tone={TONE[n.state]}>{n.state === "pending" ? "awaiting result" : n.state}</Badge></div>
                  <div className="text-[11px] text-slate-400">{n.role}</div>
                  {n.execution && <div className="mono text-[10px] text-slate-500 mt-1">{n.execution.latency_ms === null ? "—" : `${(n.execution.latency_ms / 1000).toFixed(1)}s`} · {n.execution.input_tokens ?? "—"}/{n.execution.output_tokens ?? "—"} tok</div>}
                </button>))}
              {ci < 5 && <span aria-hidden className="absolute -right-2 top-1/2 -translate-y-1/2 text-slate-600 z-10">›</span>}
            </div></div>))}
      </div></div>
      <Card title={node.label} right={<Badge tone={TONE[node.state]}>{node.state === "pending" ? "awaiting result" : node.state}</Badge>}>
        <div className="flex flex-col gap-2 text-xs">
          <p className="text-slate-400">{node.role}. Starts after: {node.deps.length ? node.deps.join(", ") : "nothing (entry point)"}.{node.note ? ` ${node.note}.` : ""}</p>
          {ex && <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mono"><span>status: {ex.status}</span><span>tokens in/out: {ex.input_tokens ?? "—"} / {ex.output_tokens ?? "—"}</span><span>duration: {ex.latency_ms === null ? "not recorded" : `${(ex.latency_ms / 1000).toFixed(2)}s`}</span><span>model: {ex.model_id ?? "—"}</span></div>}
          {ex?.error_code && <Notice tone="bad">{ex.error_code}{ex.error_detail ? `: ${ex.error_detail}` : ""}</Notice>}
          {r && AGENTS.includes(node.id) && <><p className="text-slate-500">Input summary: not recorded in the result (the service stores prompts nowhere).</p><AgentReport name={node.id as AgentName} rep={reportOf(r, node.id as AgentName) as Record<string, unknown> | null} /></>}
          {r && node.id === "debate" && (r.debate ? <pre className="mono text-[11px] p-2 bg-bg border border-line rounded overflow-auto max-h-72">{JSON.stringify(r.debate, null, 2)}</pre> : <p className="text-slate-400">No debate: it needs both validated researcher theses.</p>)}
          {r && node.id === "final" && <p className="text-slate-200">Status <b>{r.status}</b>{r.wait_reasons.length ? `: ${r.wait_reasons.join("; ")}` : ""}</p>}
          {!r && <p className="text-slate-400">Nothing to show until a result exists.</p>}
        </div>
      </Card>
    </Page>
  );
}
