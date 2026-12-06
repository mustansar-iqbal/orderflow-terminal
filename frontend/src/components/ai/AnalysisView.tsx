import { decisionOf, riskReward } from "../../lib/ai/derive";
import type { AnalysisResult, TraderProposal } from "../../lib/ai/types";
import { Badge, Card, Notice, num, Stat, utc } from "../ui";
import AgentReport from "./AgentReport";

const DEC_TONE = { LONG: "text-up", SHORT: "text-down", WAIT: "text-amber-400" } as const;
const AGENTS = ["trend", "structure", "orderflow", "momentum", "bull", "bear"] as const;

function Levels({ t, label }: { t: TraderProposal; label: string }) {
  const rr = riskReward(t);
  return (
    <div className="flex flex-col gap-2">
      <div className="text-[10px] uppercase text-slate-500">{label}</div>
      {t.decision === "NO_TRADE" ? <p className="text-xs text-slate-300">NO_TRADE: {t.no_trade_reason}</p> : (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <Stat label="Entry zone" value={`${num(t.entry_low)} – ${num(t.entry_high)}`} />
          <Stat label="Stop loss" value={num(t.stop_loss)} tone="text-down" />
          <Stat label="Take profit" value={t.take_profits.length ? t.take_profits.map((x) => num(x)).join(" / ") : "—"} tone="text-up" />
          <Stat label="Setup expiry" value={`${t.setup_expiry_minutes ?? "—"} min`} />
          <Stat label="Risk / reward" value={rr ? rr.rewards.map((x) => `1:${x.rr.toFixed(2)}`).join(" / ") : "—"} sub="derived here from the levels; the service returns no R:R field" title="risk = |entry mid − stop|, reward = |target − entry mid|" />
        </div>)}
      <p className="text-xs text-slate-300">{t.rationale}</p>
      <p className="text-xs text-slate-400">Bull/bear disagreement: {t.bull_bear_disagreement}</p>
      {t.missing_data_and_limitations.length > 0 && <ul className="list-disc pl-4 text-xs text-amber-300">{t.missing_data_and_limitations.map((x) => <li key={x}>{x}</li>)}</ul>}
    </div>
  );
}

/** Renders one AnalysisResult exactly as returned by POST/GET /analysis. Fields the service does not return (confidence %, symbol, per-agent input) are stated as such, never filled in. */
export default function AnalysisView({ r, mode }: { r: AnalysisResult; mode?: string }) {
  const d = decisionOf(r), dq = r.data_quality;
  return (
    <div className="flex flex-col gap-3" data-testid="analysis-view">
      <Card title="Result" right={<Badge tone={r.status === "COMPLETE" ? "ok" : "warn"}>{r.status}</Badge>}>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <Stat label="Decision" value={d} tone={`${DEC_TONE[d]} text-2xl font-bold`} sub={d === "WAIT" ? "a valid result: nothing actionable" : "opinion on one snapshot, not an order"} />
          <Stat label="Run ID" value={r.analysis_run_id} title={r.analysis_run_id} /><Stat label="Snapshot ID" value={r.snapshot_id} title={r.snapshot_id} />
          <Stat label="Execution mode" value={mode ?? "—"} sub={mode ? "from service /health (not part of the result)" : "service health unavailable"} />
          <Stat label="Created" value={utc(r.created_at)} /><Stat label="Decision time" value={utc(r.decision_time)} />
          <Stat label="Model" value={r.model_id ?? "—"} sub={`${r.model_calls} model call${r.model_calls === 1 ? "" : "s"}`} />
          <Stat label="Tokens in / out" value={`${r.total_input_tokens ?? "—"} / ${r.total_output_tokens ?? "—"}`} sub={`${(r.total_latency_ms / 1000).toFixed(1)} s total`} />
          <Stat label="Confidence" value="not returned" sub="the service has no confidence field; see researcher conviction (ordinal)" />
        </div>
      </Card>

      {r.status === "WAIT" && <Card title="Why WAIT"><ul className="list-disc pl-4 text-xs text-amber-300">{r.wait_reasons.map((x) => <li key={x}>{x}</li>)}</ul></Card>}
      {r.trader && <Card title={d === "WAIT" && r.trader.decision !== "NO_TRADE" ? "Trader proposal (NOT actionable: levels missing or inconsistent)" : "Trader proposal (actionable)"}><Levels t={r.trader} label={`${r.trader.decision} · paper only, opinion on one snapshot`} /></Card>}
      {r.withheld_trader_proposal_audit_only && (
        <Card title="Withheld proposal (audit only)"><Notice>Blocked by a code-side gate. This is NOT a decision and must not be traded.</Notice><div className="mt-2"><Levels t={r.withheld_trader_proposal_audit_only} label="withheld by gate" /></div></Card>)}

      {r.debate && <Card title="Debate (computed in code, no model call)">
        <div className="grid md:grid-cols-3 gap-3"><Stat label="Bull conviction" value={r.debate.bull_conviction} /><Stat label="Bear conviction" value={r.debate.bear_conviction} /><Stat label="Stronger side" value={r.debate.stronger_side} /></div>
        <ul className="list-disc pl-4 text-xs text-slate-300 mt-2">{r.debate.disagreements.map((x) => <li key={x}>{x}</li>)}</ul>
        {r.debate.shared_limitations.length > 0 && <><div className="text-[10px] uppercase text-slate-500 mt-2">Shared limitations</div><ul className="list-disc pl-4 text-xs text-slate-300">{r.debate.shared_limitations.map((x) => <li key={x}>{x}</li>)}</ul></>}
      </Card>}

      <Card title="Data quality (snapshot)">
        <div className="flex flex-wrap gap-2 mb-2"><Badge tone={dq.last_price_available ? "ok" : "bad"}>last price {dq.last_price_available ? "ok" : "missing"}</Badge><Badge tone={dq.order_book_available ? "ok" : "warn"}>order book {dq.order_book_available ? "ok" : "unavailable"}</Badge>
          <Badge tone={dq.liquidations_available ? "ok" : "warn"}>liquidations {dq.liquidations_available ? "available (informational only)" : "unavailable"}</Badge><Badge tone={dq.feed_ok === null ? "mute" : dq.feed_ok ? "ok" : "bad"}>feed {dq.feed_ok === null ? "unknown" : dq.feed_ok ? "ok" : "not ok"}</Badge></div>
        <div className="overflow-auto"><table className="w-full text-xs mono"><thead className="text-slate-500 text-left"><tr><th>TF</th><th>candles</th><th>complete</th><th>stale</th><th title="footprint candles whose coverage was verified">fp verified</th><th>incomplete</th><th>unverified</th><th>id gaps</th><th>missing buckets</th></tr></thead>
          <tbody>{dq.timeframes.map((t) => <tr key={t.timeframe} className="border-t border-line/50"><td>{t.timeframe}</td><td>{t.candle_count}</td><td className={t.candles_complete ? "text-up" : "text-amber-400"}>{String(t.candles_complete)}</td><td className={t.candles_stale ? "text-down" : ""}>{String(t.candles_stale)}</td>
            <td>{t.footprint_verified}</td><td className={t.footprint_incomplete ? "text-amber-400" : ""}>{t.footprint_incomplete}</td><td className={t.footprint_unverified ? "text-down" : ""}>{t.footprint_unverified}</td><td>{t.footprint_id_gaps ?? "—"}</td><td>{t.footprint_missing_buckets}</td></tr>)}</tbody></table></div>
        {[...dq.snapshot_errors, ...dq.notes].length > 0 && <ul className="list-disc pl-4 text-xs text-amber-300 mt-2">{[...dq.snapshot_errors, ...dq.notes].map((x) => <li key={x}>{x}</li>)}</ul>}
      </Card>

      <Card title="Agent reports">
        <div className="flex flex-col gap-2">{AGENTS.map((a) => { const rep = r[a]; return (
          <details key={a} className="border border-line rounded" open={a === "orderflow"}><summary className="px-3 py-1.5 cursor-pointer text-slate-200 flex gap-2 items-center"><span className="capitalize font-semibold">{a}</span>{!rep && <Badge tone="mute">no report</Badge>}</summary>
            <div className="p-3 border-t border-line"><AgentReport name={a} rep={rep as unknown as Record<string, unknown> | null} /></div></details>); })}</div>
      </Card>

      <Card title="Executions (validation, tokens, duration)">
        <div className="overflow-auto"><table className="w-full text-xs mono"><thead className="text-slate-500 text-left"><tr><th>agent</th><th>status</th><th>tokens in</th><th>tokens out</th><th>duration</th><th>error</th></tr></thead>
          <tbody>{r.executions.map((e) => <tr key={e.agent} className="border-t border-line/50"><td>{e.agent}</td><td className={e.status === "ok" ? "text-up" : e.status === "failed" ? "text-down" : "text-amber-400"}>{e.status}</td><td>{e.input_tokens ?? "—"}</td><td>{e.output_tokens ?? "—"}</td>
            <td>{e.latency_ms === null ? "—" : `${(e.latency_ms / 1000).toFixed(1)}s`}</td><td className="text-amber-300 whitespace-normal">{e.error_code ? `${e.error_code}${e.error_detail ? `: ${e.error_detail}` : ""}` : ""}</td></tr>)}</tbody></table></div>
      </Card>

      <Card title="Limitations"><ul className="list-disc pl-4 text-xs text-slate-300">{r.limitations.map((x) => <li key={x}>{x}</li>)}</ul><p className="text-[11px] text-slate-500 mt-2">{r.disclaimer}</p></Card>
    </div>
  );
}
