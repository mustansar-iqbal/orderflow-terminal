/* Panel renderers. Pure functions of (scenario data, state). All numbers shown come from window.DEMO_DATA, which runner.py produced by running the real pipeline. */
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"}[c]));
const num = (x, d = 1) => x == null ? "-" : Number(x).toLocaleString("en-US", {minimumFractionDigits: d, maximumFractionDigits: d});
const ROLES = {
  trend: "Higher-timeframe trend (4h / 1h / 15m closed candles).", structure: "Market structure: BOS / CHOCH events, zones, invalidation levels (1m-15m).",
  orderflow: "Verified footprint + live book. Only `reliable` ids may support a direction; incomplete / unverified stay labelled.",
  momentum: "Momentum and volatility regime from closed candles. The snapshot carries no indicators.",
  bull: "Independent researcher: strongest honest LONG case from the digest + four analyst reports. Never sees the bear thesis.",
  bear: "Independent researcher: strongest honest SHORT case. Receives the byte-identical input as the bull researcher.",
  trader: "Turns both theses + code-built debate into ONE proposal (LONG / SHORT / NO_TRADE). Real code gates may still withhold it."};
const KIND = a => a === "trader" || ["trend", "structure", "orderflow", "momentum", "bull", "bear"].includes(a) ? "sim" : "real";
const pill = (t, c = "") => `<span class="pill ${c}">${esc(t)}</span>`;
const chips = ids => ids.length ? ids.map(i => pill(i, "syn")).join(" ") : '<span class="note">none</span>';
const evTable = (items, empty = "none") => items?.length ? `<table>${items.map(e => `<tr><td>${esc(e.claim)}</td><td>${pill(e.source, "syn")}</td></tr>`).join("")}</table>` : `<span class="note">${empty}</span>`;
const list = xs => xs?.length ? `<ul>${xs.map(x => `<li>${esc(x)}</li>`).join("")}</ul>` : '<span class="note">none</span>';
const sc = () => DEMO_DATA.scenarios[S.key];
const rr = p => { if (!p || p.decision === "NO_TRADE") return null; const m = (p.entry_low + p.entry_high) / 2, risk = Math.abs(m - p.stop_loss); return {mid: m, risk, r: p.take_profits.map(t => Math.abs(t - m) / risk)}; };

function validationTable(a) {
  if (!a.validation.length) return '<span class="note">not run</span>';
  return `<table><tr><th>Existing validator (real code, synthetic input)</th><th>Result</th></tr>${a.validation.map(v => `<tr><td>${esc(v.rule)}${v.detail ? `<div class="note">${esc(v.detail)}</div>` : ""}</td>
    <td class="${v.result === "passed" ? "ok" : v.result === "BLOCKED" ? "blk" : "no"}">${v.result === "passed" ? "&#10003; passed" : esc(v.result)}</td></tr>`).join("")}</table>`;
}

function agentView(name, st) {
  const a = sc().agents[name], r = a.report;
  const head = `<div class="row"><b style="font-size:17px">${esc(a.title)}</b>${pill(st.toUpperCase(), st === "completed" ? "real" : st === "running" ? "syn" : st === "pending" ? "" : "sim")}
    ${KIND(name) === "sim" ? pill("MOCK PROVIDER: mock-deterministic-v1", "sim") + pill(`latency ${a.latency_ms_simulated} ms (simulated)`, "sim") : ""}${pill("NO REAL MODEL CALL", "real")}</div>
    <div class="note" style="margin:4px 0 6px">${esc(ROLES[name])}</div>`;
  if (st === "pending") return head + `<div class="empty">Pending - this agent has not started. ${name === "bull" || name === "bear" ? "It waits for all four analysts." : name === "trader" ? "It waits for both researchers and the debate." : "It starts as soon as the snapshot is collected."}</div>`;
  if (st === "running") return head + `<div class="empty ai pulse">Running - the mock provider is answering; the real guards run when the reply arrives.</div><h3>Input packet summary</h3>${list(a.input_summary)}`;
  if (!r) return head + `<h3>Result</h3><div class="box">${esc(a.error_code || "not run")}: ${esc(a.error_detail || "an earlier stage did not complete")}</div><h3>Validation</h3>${validationTable(a)}`;
  const isR = name === "bull" || name === "bear", ids = a.source_ids;
  let h = head;
  if (a.status === "failed") h += `<div class="box warn" style="border-color:var(--warn)">&#9888; ${esc(a.error_code)}: ${esc(a.error_detail)}${a.withheld_audit_only ? "<br><b>Shown below for audit only - it is NOT a decision.</b>" : ""}</div>`;
  h += `<h3>Input packet summary</h3>${list(a.input_summary)}<div class="note">input sha256 ${esc(a.input_sha256)} - ${a.input_chars?.toLocaleString()} chars</div>`;
  h += `<h3>Synthetic input values <span class="pill syn">SYNTHETIC</span></h3><table>${Object.entries(a.facts || {}).map(([k, v]) => `<tr><td>${esc(k)}</td><td class="mono">${esc(JSON.stringify(v))}</td></tr>`).join("")}</table>`;
  if (S.evidence) {
    h += `<h3>Relevant evidence ids (what this agent's own packet carried)</h3><div class="row">reliable ${chips(ids.reliable)}</div><div class="row" style="margin-top:3px">incomplete ${chips(ids.incomplete)}</div><div class="row" style="margin-top:3px">unverified ${chips(ids.unverified)}</div>`;
    if (isR) {
      h += `<h3>${name === "bull" ? "Bull" : "Bear"} case - supporting arguments</h3>${evTable(r.evidence)}<h3>Contradicting evidence / opposing case challenged</h3>${list(r.opposing_evidence_challenged)}`;
      h += `<h3>Risks and assumptions</h3><div class="cols"><div class="box"><b>Required conditions</b>${list(r.required_conditions)}</div><div class="box"><b>Invalidation</b>${list(r.invalidation_conditions)}</div></div><div class="box" style="margin-top:6px"><b>Missing / unreliable data</b>${list(r.missing_or_unreliable_data)}</div>`;
    } else if (name === "orderflow") {
      h += `<h3>Reliable evidence</h3>${evTable(r.reliable_evidence)}<h3>Incomplete (labelled, never directional)</h3>${evTable(r.incomplete_evidence)}<h3>Unverified (never supports a direction)</h3>${evTable(r.unverified_evidence)}<h3>Missing data</h3>${list(r.missing_data)}`;
    } else if (name === "trader") {
      h += `<h3>Supporting evidence</h3>${evTable(r.supporting_evidence)}<h3>Contradicting evidence</h3>${evTable(r.contradicting_evidence)}<h3>Limitations</h3>${list(r.missing_data_and_limitations)}`;
    } else h += `<h3>Supporting evidence</h3>${evTable(r.supporting_evidence)}<h3>Contradicting evidence</h3>${evTable(r.contradicting_evidence)}`;
  }
  if (S.reasoning) {
    h += `<h3>Mock reasoning summary <span class="pill sim">MOCK MODEL OUTPUT</span></h3><div class="box">${esc(r.reasoning_summary || r.thesis || r.rationale)}</div><h3>Structured output (validated by the real Pydantic schema)</h3><pre>${esc(JSON.stringify(r, null, 1))}</pre>`;
  }
  return h + `<h3>Validation results</h3>${validationTable(a)}`;
}

function debateView() {
  const d = sc().debate, A = sc().agents;
  if (!d) return '<div class="empty">Debate has not run: it needs both researcher theses.</div>';
  const votes = ["trend", "structure", "orderflow", "momentum"].map(n => [n, A[n].report?.direction || A[n].report?.structure_bias || A[n].report?.directional_bias || A[n].report?.momentum]);
  const col = v => v === "bullish" ? "up" : v === "bearish" ? "dn" : "warn";
  const side = (k, t) => `<div class="box"><b class="${k === "bull" ? "up" : "dn"}">${esc(t.title)}</b> ${pill("conviction " + t.report.conviction.toUpperCase())}<div style="margin:6px 0">${esc(t.report.thesis)}</div>${S.evidence ? "<b>Evidence</b>" + evTable(t.report.evidence) : ""}</div>`;
  return `<div class="row"><b style="font-size:17px">Debate</b>${pill("CODE-ONLY: synthesize_debate()", "real")}${pill("NOT a model call", "real")}</div>
   <div class="note" style="margin:4px 0 8px">Deterministic comparison of the two finished theses (real code, <code>analysis.synthesize_debate</code>). No tokens, no prompt, no extra model call.</div>
   <div class="cols">${side("bull", A.bull)}${side("bear", A.bear)}</div>
   <h3>Evidence comparison - what each side could build on</h3>
   <table><tr><th>Analyst</th><th>Reported bias</th><th>Supports</th></tr>${votes.map(([n, v]) => `<tr><td>${esc(n)}</td><td class="${col(v)}">${esc(v)}</td><td>${v === "bullish" ? "bull" : v === "bearish" ? "bear" : "neither"}</td></tr>`).join("")}</table>
   <h3>Conflicting arguments</h3>${list(d.disagreements)}<h3>Shared limitations</h3>${list(d.shared_limitations)}
   <div class="box" style="margin-top:10px"><b>Debate conclusion:</b> stronger side <b class="${d.stronger_side === "bull" ? "up" : d.stronger_side === "bear" ? "dn" : "warn"}">${esc(d.stronger_side.toUpperCase())}</b> (bull ${esc(d.bull_conviction)} vs bear ${esc(d.bear_conviction)}). The debate does not decide; it only feeds the trader.</div>`;
}

function traderView(st) {
  const a = sc().agents.trader, r = a.report, s = sc();
  if (st === "pending") return '<div class="empty">The trader waits for both researchers and the debate.</div>';
  if (st === "running") return '<div class="empty ai pulse">Trader is composing a proposal (mock provider)...</div>';
  if (!r) return `<div class="box warn">Trader did not run: ${esc(a.error_detail || "an earlier stage did not complete")}</div>`;
  const withheld = !!a.withheld_audit_only, x = rr(r), stronger = s.debate?.stronger_side;
  const levels = r.decision === "NO_TRADE" ? '<div class="box">No entry, stop or targets: the schema forbids price levels on NO_TRADE.</div>' :
    `<table><tr><td>Entry zone</td><td class="mono">${num(r.entry_low)} - ${num(r.entry_high)} ${pill("SYNTHETIC", "syn")}</td></tr><tr><td>Stop loss</td><td class="mono dn">${num(r.stop_loss)}</td></tr>
     ${r.take_profits.map((t, i) => `<tr><td>Take-profit ${i + 1}</td><td class="mono up">${num(t)} <span class="note">(${num(x.r[i], 2)} R)</span></td></tr>`).join("")}<tr><td>Setup expiry</td><td>${r.setup_expiry_minutes} min</td></tr></table>`;
  const conv = stronger && stronger !== "balanced" ? `${s.debate[stronger + "_conviction"].toUpperCase()} (${stronger} researcher)` : "none - balanced";
  return `<div class="row"><b style="font-size:17px">Trader</b>${pill("MOCK MODEL OUTPUT", "sim")}${pill("ALL TRADE VALUES SYNTHETIC", "syn")}${pill("SIMULATION ONLY", "real")}</div>
   ${withheld ? `<div class="box" style="border-color:var(--warn);margin:8px 0"><b class="warn">&#9888; Proposal WITHHELD by a code-side gate (audit only, never actionable):</b><br>${esc(s.wait_reasons.join(" | "))}</div>` : ""}
   <h3>Directional assessment</h3><div class="row"><span class="big ${r.decision === "NO_TRADE" ? "WAIT" : r.decision}" style="font-size:30px;${withheld ? "text-decoration:line-through;opacity:.6" : ""}">${esc(r.decision.replace("NO_TRADE", "NO TRADE"))}</span><span class="note">${esc(r.bull_bear_disagreement)}</span></div>
   <h3>Entry / stop / take-profit</h3>${levels}
   <h3>Risk / reward</h3>${x ? `<div class="box">Risk per unit ${num(x.risk)} USD (synthetic). Reward:risk ${x.r.map(v => num(v, 2) + "R").join(" / ")}</div>` : '<span class="note">n/a</span>'}
   <h3>Confidence</h3><div class="box">Ordinal conviction of the stronger side: <b>${esc(conv)}</b><div class="note">The existing TraderProposal schema deliberately has no probability or confidence-percentage field.</div></div>
   <h3>Rationale</h3><div class="box">${esc(r.rationale)}</div>
   <h3>Invalidating conditions</h3>${list(stronger && stronger !== "balanced" ? sc().agents[stronger].report.invalidation_conditions : ["none: no directional thesis"])}
   <h3>Reasons to WAIT</h3>${list([...(r.no_trade_reason ? [r.no_trade_reason] : []), ...s.wait_reasons, ...r.missing_data_and_limitations])}`;
}

function finalView(st) {
  const s = sc(), D = DEMO_DATA, t = s.agents.trader, r = s.status === "COMPLETE" ? t.report : null;
  if (st !== "completed") return `<div class="empty ${st === "running" ? "ai pulse" : ""}">${st === "running" ? "Evaluating code-side safety gates..." : "Final decision pending."}</div>`;
  const x = rr(r), o = s.agents.orderflow.report, why = s.final === "WAIT" ? (s.wait_reasons[0] || r?.no_trade_reason || "no directional proposal") :
    `Stronger researcher is ${s.debate.stronger_side}; orderflow, structure, trend and momentum agree on ${s.final === "LONG" ? "bullish" : "bearish"}; every code gate passed.`;
  const gates = Object.values(s.agents).flatMap(a => a.validation).filter(v => /gate/.test(v.rule));
  const okAgents = Object.values(s.agents).filter(a => a.validation.length && a.validation.every(v => v.result === "passed" || /gate/.test(v.rule))).length;
  const q = s.data_quality.timeframes.map(f => `<tr><td>${f.timeframe}</td><td>${f.candle_count}</td><td class="ok">${f.footprint_verified}</td><td>${f.footprint_incomplete}</td><td class="${f.footprint_unverified ? "blk" : ""}">${f.footprint_unverified}</td></tr>`).join("");
  return `<div class="row" style="align-items:flex-end"><span class="big ${s.final}">${s.final}</span><span class="note" style="padding-bottom:8px">Scenario ${s.key} - ${esc(s.title)} - synthetic - simulation only</span></div>
   <div class="box" style="margin-top:6px">${esc(why)}</div>
   <div class="cols"><div><h3>Supporting evidence</h3>${r && r.decision !== "NO_TRADE" ? evTable(r.supporting_evidence) : s.final === "WAIT" ? list(["none that survives the gates"]) : list([])}</div>
   <div><h3>Missing evidence</h3>${list([...o.missing_data, ...(o.directional_bias === "insufficient_data" ? ["verified footprint / live book for orderflow"] : [])])}</div></div>
   <div class="cols"><div><h3>Confidence</h3><div class="box">${s.debate && s.debate.stronger_side !== "balanced" ? esc(s.debate[s.debate.stronger_side + "_conviction"].toUpperCase()) + " conviction (ordinal)" : "none"}</div></div>
   <div><h3>Risk / reward</h3><div class="box">${x ? `${x.r.map(v => num(v, 2) + "R").join(" / ")} (synthetic levels)` : "n/a - no proposal"}</div></div></div>
   <h3>Data quality (real <code>snapshot_quality</code>)</h3><table><tr><th>tf</th><th>closed candles</th><th>fp verified</th><th>incomplete</th><th>unverified</th></tr>${q}</table>${list(s.data_quality.notes.slice(0, 3))}
   <h3>Safety gate results</h3><table>
    <tr><td>Snapshot preflight (essential data present)</td><td class="${s.preflight.length ? "no" : "ok"}">${s.preflight.length ? "FAILED: " + esc(s.preflight.join("; ")) : "&#10003; passed"}</td></tr>
    <tr><td>Per-agent guards (schema, source ids, metrics, numbers)</td><td class="ok">&#10003; ${okAgents}/7 agents passed</td></tr>
    ${gates.map(g => `<tr><td>${esc(g.rule)}</td><td class="${g.result === "passed" ? "ok" : "blk"}">${g.result === "passed" ? "&#10003; passed" : "BLOCKED"}</td></tr>`).join("")}
    <tr><td>Pipeline status (real <code>run_analysis</code>)</td><td class="${s.status === "COMPLETE" ? "ok" : "blk"}">${esc(s.status)}</td></tr>
    <tr><td>Execution</td><td class="ok">SIMULATION ONLY - no order, sizing or leverage field exists</td></tr></table>
   <h3>Zero-call confirmation</h3>${counterTable()}`;
}

function counterTable() {
  const c = DEMO_DATA.counters, p = pageCounters();
  const row = (k, v, src) => `<tr><td>${k}</td><td class="${v === 0 ? "ok" : "no"}"><b>${v}</b></td><td class="note">${src}</td></tr>`;
  return `<table>${row("Bedrock calls", c.bedrock_calls, "asserted by construction: boto3/botocore never imported (checked at generation)")}${row("AWS calls", c.aws_calls, "asserted by construction: no AWS SDK, no credentials")}${row("External model calls", c.external_model_calls, "asserted by construction: only MockProvider exists")}
   ${row("Live market requests", c.live_market_requests, "asserted by construction: fake terminal over MockTransport, sockets blocked")}${row("Trading requests", c.trading_requests, "asserted by construction: no order endpoint exists")}${row("Sockets attempted (generation)", c.socket_attempts, "all socket calls blocked while generating")}
   ${row("Network calls by this page", p.total, "fetch / XHR / WebSocket / beacon / external resources, counted live")}</table>`;
}
