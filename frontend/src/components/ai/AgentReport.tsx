import type { AgentName, AnalysisResult, Evidence } from "../../lib/ai/types";
import { Badge } from "../ui";

type Rec = Record<string, unknown>;
const EV_GROUPS: [string, string][] = [["supporting_evidence", "Supporting evidence"], ["contradicting_evidence", "Contradicting evidence"], ["reliable_evidence", "Reliable evidence (verified sources only)"],
  ["incomplete_evidence", "Incomplete-data evidence (labelled, never confirmed)"], ["unverified_evidence", "Unverified evidence (never supports a direction)"], ["evidence", "Evidence"]];
const LISTS: [string, string][] = [["missing_data", "Missing data"], ["indicators_unavailable", "Indicators unavailable"], ["required_conditions", "Required conditions"], ["invalidation_conditions", "Invalidation conditions"],
  ["opposing_evidence_challenged", "Opposing evidence challenged"], ["missing_or_unreliable_data", "Missing / unreliable data"], ["invalidation_levels", "Invalidation levels"]];

export const reportOf = (r: AnalysisResult, a: AgentName): Rec | null => (r[a] as unknown as Rec | null) ?? null;
const headline = (rep: Rec): string => {
  const pick = (k: string) => (typeof rep[k] === "string" ? (rep[k] as string) : null);
  return [pick("direction") ?? pick("structure_bias") ?? pick("directional_bias") ?? pick("momentum") ?? (rep.side ? `${rep.side}: ${rep.conviction} conviction` : null), pick("decision")].filter(Boolean).join(" · ");
};

/** Structured output of one agent report. Shows exactly the fields the service returned (evidence ids = `source`), plus the raw JSON on demand. */
export default function AgentReport({ name, rep }: { name: AgentName; rep: Rec | null }) {
  if (!rep) return <p className="text-slate-400 text-xs">No report for {name}: the agent produced no validated output (see its execution record).</p>;
  const text = (rep.reasoning_summary ?? rep.thesis ?? rep.rationale) as string | undefined;
  const q = rep.data_quality as { level: string; issues: string[] } | undefined;
  return (
    <div className="flex flex-col gap-2 text-xs">
      <div className="flex flex-wrap items-center gap-2"><b className="text-slate-100 text-sm">{headline(rep) || name}</b>{q && <Badge tone={q.level === "good" ? "ok" : q.level === "degraded" ? "warn" : "bad"} title="agent-reported data quality">data quality: {q.level}</Badge>}</div>
      {text && <p className="text-slate-300">{text}</p>}
      {q?.issues?.length ? <ul className="list-disc pl-4 text-amber-300">{q.issues.map((x) => <li key={x}>{x}</li>)}</ul> : null}
      {EV_GROUPS.map(([k, label]) => { const ev = rep[k] as Evidence[] | undefined; return ev?.length ? (
        <div key={k}><div className="text-[10px] uppercase text-slate-500">{label}</div>
          <ul className="flex flex-col gap-0.5">{ev.map((e, i) => <li key={i} className="flex gap-2"><span className="mono px-1 rounded bg-bg border border-line text-sky-300 shrink-0" title="evidence / source id">{e.source}</span><span className="text-slate-300">{e.claim}</span></li>)}</ul></div>) : null; })}
      {LISTS.map(([k, label]) => { const l = rep[k] as unknown[] | undefined; return l?.length ? <div key={k}><div className="text-[10px] uppercase text-slate-500">{label}</div><ul className="list-disc pl-4 text-slate-300">{l.map((x, i) => <li key={i}>{String(x)}</li>)}</ul></div> : null; })}
      <details><summary className="cursor-pointer text-slate-500 hover:text-slate-300">Raw structured output (JSON)</summary><pre className="mono text-[11px] p-2 bg-bg border border-line rounded overflow-auto max-h-72">{JSON.stringify(rep, null, 2)}</pre></details>
    </div>
  );
}
