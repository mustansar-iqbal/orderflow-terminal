import { useMemo, useState } from "react";
import { summarize } from "../lib/ai/derive";
import { useAi } from "../lib/ai/store";
import { Link } from "../lib/router";
import AnalysisView from "../components/ai/AnalysisView";
import { Badge, btn, Card, Empty, Notice, Page, utc } from "../components/ui";

const DEC = { LONG: "text-up", SHORT: "text-down", WAIT: "text-amber-400" } as const;

export default function AnalysisHistory() {
  const { runs, selectedId, health, fetchError, select, fetchById, clearRuns } = useAi();
  const [q, setQ] = useState(""), [id, setId] = useState("");
  const rows = useMemo(() => runs.map(summarize).filter((s) => !q.trim() || `${s.id} ${s.snapshotId} ${s.status} ${s.decision} ${s.modelId ?? ""} ${s.createdAt}`.toLowerCase().includes(q.trim().toLowerCase())), [runs, q]);
  const sel = runs.find((r) => r.analysis_run_id === selectedId) ?? null;
  return (
    <Page title="Analysis History" subtitle="Runs this browser has received (cached locally, newest 10). The service keeps results in memory only and has no list endpoint.">
      <Notice tone="info">Only <span className="mono">GET /analysis/{"{analysis_run_id}"}</span> exists on the service: it returns a run if it is still in the service's bounded in-memory store (lost on restart). Nothing is fetched until you click.</Notice>
      <div className="flex flex-wrap gap-2 items-center">
        <input aria-label="Search runs" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search run id, status, decision, model…" className="bg-bg border border-line rounded px-2 h-8 w-72 text-slate-200" />
        <form className="flex gap-1" onSubmit={(e) => { e.preventDefault(); if (id.trim()) void fetchById(id.trim()); }}>
          <input aria-label="Run id to fetch" value={id} onChange={(e) => setId(e.target.value)} placeholder="analysis_run_id (fetch from service)" className="bg-bg border border-line rounded px-2 h-8 w-72 mono text-slate-200" />
          <button className={btn} disabled={!id.trim()}>Fetch</button>
        </form>
        <button className={`${btn} ml-auto`} disabled={!runs.length} onClick={() => { if (confirm("Remove the locally cached runs from this browser? The service is not affected.")) clearRuns(); }}>Clear local cache</button>
      </div>
      {fetchError && <Notice tone="bad">{fetchError}</Notice>}
      {!runs.length ? <Empty>No runs cached in this browser yet. Results appear here after a run on <Link to="/ai-intelligence" className="text-accent">AI Intelligence</Link>, or fetch a known run id above.</Empty> : (
        <Card title={`Runs (${rows.length}${rows.length !== runs.length ? ` of ${runs.length}` : ""})`}>
          <div className="overflow-auto"><table className="w-full text-xs mono">
            <thead className="text-slate-500 text-left"><tr><th>Run ID</th><th>Date / time (UTC)</th><th>Symbol</th><th>Decision</th><th>Status</th><th>Model</th><th>Tokens in / out</th><th>Mode</th></tr></thead>
            <tbody>{rows.map((s) => (
              <tr key={s.id} tabIndex={0} aria-selected={s.id === sel?.analysis_run_id} onClick={() => select(s.id)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); select(s.id); } }}
                className={`border-t border-line/50 cursor-pointer hover:bg-line/30 ${s.id === sel?.analysis_run_id ? "bg-line/40" : ""}`}>
                <td title={s.id}>{s.id.slice(0, 12)}…</td><td>{utc(s.createdAt)}</td><td title="the result carries no symbol; shown from service /health">{health?.symbol ?? "—"}</td><td className={DEC[s.decision]}>{s.decision}</td>
                <td><Badge tone={s.status === "COMPLETE" ? "ok" : "warn"}>{s.status}</Badge></td><td>{s.modelId ?? "—"}</td><td>{s.tokensIn ?? "—"} / {s.tokensOut ?? "—"}</td><td title="from service /health, not part of the result">{health?.execution_mode ?? "—"}</td></tr>))}</tbody></table></div>
          {!rows.length && <p className="text-slate-400 mt-2">No run matches the search.</p>}
        </Card>)}
      {sel && <>
        <div className="flex flex-wrap gap-2 items-center"><button className={btn} onClick={() => void fetchById(sel.analysis_run_id)} title="One GET /analysis/{id}; verifies the run is still held by the service">Re-fetch from service</button>
          <Link to="/workflow" className="text-xs text-accent hover:underline">View in Agent Workflow →</Link><span className="text-xs text-slate-500">showing the cached copy</span></div>
        <AnalysisView r={sel} mode={health?.execution_mode} />
      </>}
    </Page>
  );
}
