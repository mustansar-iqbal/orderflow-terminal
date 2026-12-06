/* Offline dashboard. Replays traces produced by runner.py (real pipeline, mock provider). No network access of any kind is used. */
const NET = {fetch: 0, xhr: 0, ws: 0, beacon: 0, sse: 0};
(() => {  // count (and refuse) every network API; the page has no legitimate use for any of them
  const trap = (k, f) => function () { NET[k]++; throw new Error("network disabled in offline demo"); };
  window.fetch = trap("fetch"); XMLHttpRequest.prototype.open = trap("xhr"); window.WebSocket = trap("ws"); window.EventSource = trap("sse");
  if (navigator.sendBeacon) navigator.sendBeacon = trap("beacon");
})();
function pageCounters() {
  const ext = performance.getEntriesByType("resource").filter(e => new URL(e.name).origin !== location.origin).length;
  return {...NET, external_resources: ext, total: Object.values(NET).reduce((a, b) => a + b, 0) + ext};
}
const $ = id => document.getElementById(id);
const STAGES = [
  {id: 1, name: "Market snapshot", nodes: ["snapshot"]}, {id: 2, name: "Four analysts (parallel)", nodes: ["trend", "structure", "orderflow", "momentum"]},
  {id: 3, name: "Bull + Bear researchers (parallel)", nodes: ["bull", "bear"]}, {id: 4, name: "Debate (code only)", nodes: ["debate"]},
  {id: 5, name: "Trader", nodes: ["trader"]}, {id: 6, name: "Final decision", nodes: ["final"]}];
const stageOf = n => STAGES.find(s => s.nodes.includes(n)).id;
const S = {key: "A", step: 0, running: 0, playing: false, paused: false, speed: 1, evidence: true, reasoning: true, tab: "snapshot", sel: "trend", elapsed: 0, started: false};
const STEP_MS = 2600;

const NODES = {  // viewBox 1000x540
  snapshot: {x: 6, y: 231, t: "Market Snapshot", tag: "REAL COLLECTOR · SYNTHETIC FEED", k: "syn"},
  trend: {x: 190, y: 42, t: "Trend Analyst", tag: "MOCK MODEL · REAL GUARDS", k: "sim"}, structure: {x: 190, y: 167, t: "Structure Analyst", tag: "MOCK MODEL · REAL GUARDS", k: "sim"},
  orderflow: {x: 190, y: 292, t: "Orderflow Analyst", tag: "MOCK MODEL · REAL GUARDS", k: "sim"}, momentum: {x: 190, y: 417, t: "Momentum Analyst", tag: "MOCK MODEL · REAL GUARDS", k: "sim"},
  bull: {x: 400, y: 167, t: "Bull Researcher", tag: "MOCK MODEL · REAL GUARDS", k: "sim"}, bear: {x: 400, y: 292, t: "Bear Researcher", tag: "MOCK MODEL · REAL GUARDS", k: "sim"},
  debate: {x: 600, y: 231, t: "Debate", tag: "REAL CODE · NO MODEL CALL", k: "real"}, trader: {x: 780, y: 231, t: "Trader", tag: "MOCK MODEL · REAL GATES", k: "sim"},
  final: {x: 780, y: 400, t: "Final Decision", tag: "REAL SAFETY GATES", k: "real"}};
const W = 150, H = 66;
const EDGES = [["snapshot", "trend"], ["snapshot", "structure"], ["snapshot", "orderflow"], ["snapshot", "momentum"], ["trend", "J"], ["structure", "J"], ["orderflow", "J"], ["momentum", "J"],
  ["J", "bull"], ["J", "bear"], ["bull", "debate"], ["bear", "debate"], ["debate", "trader"], ["trader", "final"]];
const JOIN = {x: 372, y: 264};
const COL = {syn: "var(--synth)", sim: "var(--sim)", real: "var(--real)"};

function nodeStatus(n) {
  const s = DEMO_DATA.scenarios[S.key], st = stageOf(n);
  if (st === S.running) return "running";
  if (st > S.step) return "pending";
  if (n === "snapshot" || n === "debate") return n === "debate" && !s.debate ? "blocked" : "completed";
  if (n === "final") return "completed";
  const a = s.agents[n];
  return a.status === "ok" ? "completed" : a.status === "not_run" ? "blocked" : a.error_code === "DIRECTIONAL_GATE" ? "blocked" : "failed";
}
const LABEL = {pending: "PENDING", running: "RUNNING", completed: "COMPLETED", failed: "FAILED", blocked: "BLOCKED"};
const ctr = n => n === "J" ? JOIN : {x: NODES[n].x + W / 2, y: NODES[n].y + H / 2};

function buildGraph() {
  const g = $("graph");
  let h = `<defs><marker id="ar" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0L8 4L0 8z" fill="#3a4354"/></marker></defs>`;
  EDGES.forEach(([a, b], i) => {
    const sx = a === "J" ? JOIN.x : NODES[a].x + W, sy = ctr(a).y, ex = b === "J" ? JOIN.x : NODES[b].x, ey = ctr(b).y, m = (sx + ex) / 2;
    h += `<path id="e${i}" class="edge" d="M${sx} ${sy} C${m} ${sy},${m} ${ey},${ex} ${ey}" marker-end="url(#ar)"/>`;
  });
  h += `<circle cx="${JOIN.x}" cy="${JOIN.y}" r="8" fill="var(--panel2)" stroke="var(--line)"/><text x="${JOIN.x}" y="${JOIN.y + 24}" text-anchor="middle" fill="var(--mut)" font-size="9">all 4 reports</text>
   <text x="${JOIN.x}" y="${JOIN.y + 35}" text-anchor="middle" fill="var(--mut)" font-size="8">(orderflow: reliable only)</text>`;
  for (const [id, n] of Object.entries(NODES)) {
    h += `<g class="node pending" id="n-${id}" data-id="${id}" tabindex="0" role="button" aria-label="${n.t}"><rect class="box" x="${n.x}" y="${n.y}" width="${W}" height="${H}" rx="7"/>
      <text x="${n.x + 10}" y="${n.y + 21}">${n.t}</text><text class="chip" x="${n.x + 10}" y="${n.y + 37}">PENDING</text>
      <text class="tag" x="${n.x + 10}" y="${n.y + 53}" fill="${COL[n.k]}">${n.tag}</text><text class="sub dur" x="${n.x + W - 8}" y="${n.y + 37}" text-anchor="end"></text>
      <rect class="prog" x="${n.x + 1}" y="${n.y + H - 3}" width="0" height="2.5" rx="1"/></g>`;
  }
  h += `<text x="780" y="316" fill="var(--mut)" font-size="9">also receives digest + 4 analyst reports</text>
   <text x="6" y="520" fill="var(--mut)" font-size="10">Parallel stages: the 4 analysts share one stage, as do bull + bear. Any failed stage stops the pipeline (later agents: not_run, result WAIT).</text>`;
  g.innerHTML = h;
  g.querySelectorAll(".node").forEach(el => { el.onclick = () => pick(el.dataset.id); el.onkeydown = e => { if (e.key === "Enter") pick(el.dataset.id); }; });
}

function pick(id) {
  S.sel = id;
  S.tab = id === "snapshot" ? "snapshot" : id === "debate" ? "debate" : id === "final" ? "final" : id === "trader" ? "trader" : "agent";
  if (!["snapshot", "debate", "final", "trader"].includes(id)) S.sel = id;
  $("agentsel").value = ["trend", "structure", "orderflow", "momentum", "bull", "bear", "trader"].includes(id) ? id : $("agentsel").value;
  render(true);
}

function paintGraph() {
  const p = Math.min(1, S.elapsed / (STEP_MS / S.speed));
  for (const id of Object.keys(NODES)) {
    const st = nodeStatus(id), el = $("n-" + id), s = DEMO_DATA.scenarios[S.key];
    el.setAttribute("class", `node ${st}${st === "failed" ? " dn" : ""}${S.sel === id && S.tab !== "x" ? " sel" : ""}`);
    el.querySelector(".chip").textContent = id === "final" && st === "completed" ? s.final : LABEL[st];
    el.querySelector(".chip").setAttribute("class", "chip" + (id === "final" && st === "completed" ? " " + s.final : ""));
    const lat = s.agents[id]?.latency_ms_simulated;
    el.querySelector(".dur").textContent = st === "completed" && lat ? `${lat} ms sim` : st === "completed" && id === "debate" ? "0 ms, code" : "";
    el.querySelector(".prog").setAttribute("width", st === "running" ? (W - 2) * p : 0);
  }
  EDGES.forEach(([a, b], i) => {
    const src = a === "J" ? "trend" : a, dst = b === "J" ? "bull" : b, e = $("e" + i);
    const sdone = a === "J" ? ["trend", "structure", "orderflow", "momentum"].every(n => stageOf(n) <= S.step) : nodeStatus(src) === "completed" || nodeStatus(src) === "blocked" && stageOf(src) <= S.step;
    const dstatus = nodeStatus(dst);
    e.setAttribute("class", "edge" + (dstatus === "running" ? " live" : sdone && stageOf(dst) <= S.step ? " done" : ""));
  });
}

// ---------- panels ----------
const TABS = [["snapshot", "Snapshot"], ["agent", "Agent report"], ["debate", "Debate"], ["trader", "Trader"], ["final", "Final decision"]];
function snapshotView() {
  const s = DEMO_DATA.scenarios[S.key], done = S.step >= 1;
  const rows = s.data_quality.timeframes.map(f => `<tr><td>${f.timeframe}</td><td>${f.candle_count}</td><td>${f.footprint_verified}</td><td>${f.footprint_incomplete}</td><td class="${f.footprint_unverified ? "blk" : ""}">${f.footprint_unverified}</td></tr>`).join("");
  return `<div class="row"><b style="font-size:17px">Market Snapshot</b>${pill("REAL collector, parsers, coverage rules", "real")}${pill("SYNTHETIC BTCUSDT feed", "syn")}${pill("NO LIVE MARKET CONNECTION", "real")}</div>
  <div class="note" style="margin:4px 0 8px">The unmodified <code>collect_snapshot</code> ran against the AI test-suite's in-process fake terminal (<code>httpx.MockTransport</code>, no sockets) fed with generated candles and footprint. One frozen snapshot feeds every agent, so snapshot_id and decision_time are identical for all seven.</div>
  ${done ? `<table><tr><td>snapshot_id (stable demo label)</td><td class="mono">${esc(s.snapshot_id)}</td></tr><tr><td>decision_time (synthetic)</td><td class="mono">${esc(s.decision_time)}</td></tr><tr><td>in-process fake terminal requests</td><td>${s.fake_terminal_requests} (paths: ${esc(s.terminal_paths_hit_on_fake_transport.join(", "))})</td></tr>
  <tr><td>snapshot errors</td><td>${s.snapshot_errors.length ? esc(s.snapshot_errors.join("; ")) : "none"}</td></tr><tr><td>preflight (essential data)</td><td class="${s.preflight.length ? "no" : "ok"}">${s.preflight.length ? esc(s.preflight.join("; ")) : "&#10003; passed"}</td></tr></table>
  <h3>Footprint coverage per timeframe</h3><table><tr><th>tf</th><th>closed candles</th><th>verified</th><th>incomplete</th><th>unverified</th></tr>${rows}</table><h3>Quality notes</h3>${list(s.data_quality.notes)}` : '<div class="empty">Press Start Demo: the snapshot is collected first.</div>'}`;
}
function renderPanel() {
  const st = n => nodeStatus(n);
  const v = {snapshot: snapshotView, agent: () => { const a = ["trend", "structure", "orderflow", "momentum", "bull", "bear", "trader"].includes(S.sel) ? S.sel : $("agentsel").value; return agentView(a, st(a)); }, debate: () => S.step >= 4 || S.running === 4 ? (S.step >= 4 ? debateView() : '<div class="empty ai pulse">Comparing the two theses in code...</div>') : '<div class="empty">Debate runs after both researchers complete.</div>',
    trader: () => traderView(st("trader")), final: () => finalView(st("final"))}[S.tab];
  $("panel").innerHTML = v();
  $("tabs").innerHTML = TABS.map(([k, t]) => `<div class="tab ${S.tab === k ? "on" : ""}" data-k="${k}">${t}</div>`).join("");
  $("tabs").querySelectorAll(".tab").forEach(el => el.onclick = () => { S.tab = el.dataset.k; render(true); });
}
function renderOverview() {
  const s = DEMO_DATA.scenarios[S.key], o = s.overview, up = o.change_24h_pct >= 0;
  const q = s.data_quality.timeframes, ver = q.reduce((a, f) => a + f.footprint_verified, 0), unv = q.reduce((a, f) => a + f.footprint_unverified, 0), book = s.data_quality.order_book_available;
  const trend = Math.abs(o.change_24h_pct) < 0.5 ? ["RANGING", "warn"] : up ? ["UP", "up"] : ["DOWN", "dn"];
  const k = (l, v, c = "", t = "") => `<div class="kpi" title="${t}"><label>${l}</label><b class="${c}">${v}</b><i>SYNTH</i></div>`;
  const sp = o.spark, mn = Math.min(...sp), mx = Math.max(...sp), pts = sp.map((v, i) => `${(i / (sp.length - 1) * 300).toFixed(1)},${(44 - (v - mn) / (mx - mn || 1) * 40).toFixed(1)}`).join(" ");
  $("overview").innerHTML = k("BTCUSDT last", num(o.last), "", "synthetic") + k("24h change", (up ? "+" : "") + o.change_24h_pct + "%", up ? "up" : "dn") + k("Market trend", trend[0], trend[1]) + k("24h volume", num(o.volume_24h_btc, 0) + " BTC") +
    k("ATR(14) 15m", num(o.atr14_15m), "", "dashboard display only: the real snapshot carries no indicators and agents never see this") + k("RSI(14) 15m", num(o.rsi14_15m), "", "dashboard display only: agents never see this") + k("Timeframe", "15m / 7 tf") +
    k("Data coverage", unv ? "UNVERIFIED" + (book ? "" : " · no book") : `${ver} fp verified · book ok`, unv ? "warn" : "up", "from the real snapshot_quality()") +
    `<div id="spark"><svg viewBox="0 0 300 48" preserveAspectRatio="none"><polyline points="${pts}" fill="none" stroke="${up ? "var(--up)" : "var(--dn)"}" stroke-width="1.6"/></svg><i class="kpi" style="position:absolute;right:4px;top:2px;border:0;background:none;padding:0;font-size:8px;color:var(--synth)">SYNTHETIC 15m CLOSES</i></div>`;
}
function renderSafety() {
  const c = DEMO_DATA.counters, p = pageCounters();
  $("safety").innerHTML = ["SYNTHETIC DATA", "MOCK MODEL OUTPUT", "NO LIVE MARKET CONNECTION", "ZERO BEDROCK CALLS", "SIMULATION ONLY"].map(t => `<span class="wm">${t}</span>`).join("") +
    `<span class="cnt">Bedrock <b>${c.bedrock_calls}</b> · AWS <b>${c.aws_calls}</b> · External model <b>${c.external_model_calls}</b> · Live market <b>${c.live_market_requests}</b> · Trading <b>${c.trading_requests}</b> · Page network calls <b id="pn">${p.total}</b></span>
    <span class="spacer"></span><span class="note">mock provider calls in this run: ${S.step >= 2 ? S.step >= 3 ? S.step >= 5 ? 7 : 6 : 4 : 0} / 7 (all in-process)</span>`;
}
const OFFS = [0, 0.7, 2.4, 4.6, 4.7, 7.2, 8.0];
function renderClock() {
  const s = DEMO_DATA.scenarios[S.key], t = new Date(new Date(s.decision_time).getTime() + OFFS[S.step] * 1000 + (S.running ? 0.4 * 1000 : 0));
  $("clock").textContent = t.toISOString().replace("T", " ").slice(0, 19) + " UTC · synthetic clock · scenario " + S.key;
}
function render(force) {
  paintGraph(); renderClock();
  const sig = [S.key, S.step, S.running, S.tab, S.sel, S.evidence, S.reasoning].join("|");
  if (force || sig !== render.sig) { render.sig = sig; renderPanel(); renderSafety(); $("panel").scrollTop = force ? $("panel").scrollTop : 0; }
  const total = STAGES.length, p = Math.min(1, S.elapsed / (STEP_MS / S.speed));
  $("timeline").firstElementChild.style.width = ((S.step + (S.running ? p : 0)) / total * 100) + "%";
  const done = S.step >= total, live = S.running > 0 && S.playing;
  $("b-start").disabled = S.started && !done; $("b-pause").disabled = !(live); $("b-resume").disabled = !(S.started && S.paused && !done);
  $("b-back").disabled = S.step === 0 && !S.running; $("b-fwd").disabled = done; $("b-again").disabled = !done;
  document.querySelectorAll("[data-speed]").forEach(b => b.classList.toggle("on", +b.dataset.speed === S.speed));
  document.querySelectorAll("[data-sc]").forEach(b => b.classList.toggle("on", b.dataset.sc === S.key));
  $("b-ev").textContent = (S.evidence ? "Hide" : "Show") + " Evidence"; $("b-rs").textContent = (S.reasoning ? "Hide" : "Show") + " Detailed Reasoning";
  $("state").textContent = done ? "COMPLETE" : live ? "RUNNING · " + STAGES[S.running - 1].name : S.paused ? "PAUSED" : S.started ? "STEPPING" : "IDLE";
}

// ---------- playback ----------
const FOLLOW = {1: ["snapshot"], 2: ["agent", "trend"], 3: ["agent", "bull"], 4: ["debate"], 5: ["trader"], 6: ["final"]};
function follow(stage) { const [t, a] = FOLLOW[stage]; S.tab = t; if (a) { S.sel = a; $("agentsel").value = a; } if (t === "snapshot") S.sel = "snapshot"; }
function beginStage(n) { S.running = n; S.elapsed = 0; follow(n); }
function start() { reset(true); S.started = true; S.playing = true; S.paused = false; beginStage(1); render(true); }
function reset(keep) { S.step = 0; S.running = 0; S.playing = false; S.paused = false; S.elapsed = 0; S.started = false; if (!keep) { S.tab = "snapshot"; S.sel = "trend"; } render(true); }
function pause() { if (S.playing) { S.playing = false; S.paused = true; render(true); } }
function resume() { if (S.started && S.paused && S.step < STAGES.length) { S.playing = true; S.paused = false; if (!S.running) beginStage(S.step + 1); render(true); } }
function stepFwd() { if (S.step >= STAGES.length) return; S.started = true; S.playing = false; S.paused = true; S.step = Math.max(S.step, S.running) + (S.running ? 0 : 1); S.running = 0; follow(S.step); render(true); }
function stepBack() { S.playing = false; S.paused = true; S.step = Math.max(0, S.step - (S.running ? 0 : 1)); S.running = 0; S.started = S.step > 0; follow(Math.max(1, S.step)); render(true); }
function selectScenario(k) { S.key = k; reset(false); renderOverview(); render(true); }
let last = performance.now();
function tick(now) {
  const dt = now - last; last = now;
  if (S.playing && S.running) {
    S.elapsed += dt;
    if (S.elapsed >= STEP_MS / S.speed) { S.step = S.running; S.running = 0; if (S.step < STAGES.length) beginStage(S.step + 1); else S.playing = false; render(true); }
  }
  render(false); requestAnimationFrame(tick);
}

// ---------- controls ----------
function buildControls() {
  const b = (id, t, f, cls = "") => `<button id="${id}" class="${cls}">${t}</button>`;
  $("controls").innerHTML = `<span class="note">Scenario</span>${["A", "B", "C"].map(k => `<button data-sc="${k}" title="${DEMO_DATA.scenarios[k].title}">${k} · ${DEMO_DATA.scenarios[k].title}</button>`).join("")}<span class="sep"></span>
   ${b("b-start", "&#9654; Start Demo", 0, "primary")}${b("b-pause", "&#10074;&#10074; Pause")}${b("b-resume", "Resume")}${b("b-reset", "Reset")}${b("b-again", "Run Again")}${b("b-replay", "Replay Full Workflow")}<span class="sep"></span>
   ${b("b-back", "&#9664; Step Back")}${b("b-fwd", "Step Forward &#9654;")}<span class="sep"></span><span class="note">Speed</span>${[0.5, 1, 2].map(s => `<button data-speed="${s}">${s}x</button>`).join("")}<span class="sep"></span>
   <span class="note">Agent</span><select id="agentsel">${["trend", "structure", "orderflow", "momentum", "bull", "bear", "trader"].map(a => `<option value="${a}">${a}</option>`).join("")}</select>
   ${b("b-ev", "Hide Evidence")}${b("b-rs", "Hide Detailed Reasoning")}<div id="timeline"><i></i></div><span class="note mono" id="state" style="min-width:210px"></span>`;
  $("b-start").onclick = start; $("b-pause").onclick = pause; $("b-resume").onclick = resume; $("b-reset").onclick = () => reset(false);
  $("b-again").onclick = start; $("b-replay").onclick = start; $("b-back").onclick = stepBack; $("b-fwd").onclick = stepFwd;
  $("b-ev").onclick = () => { S.evidence = !S.evidence; render(true); }; $("b-rs").onclick = () => { S.reasoning = !S.reasoning; render(true); };
  document.querySelectorAll("[data-speed]").forEach(x => x.onclick = () => { S.speed = +x.dataset.speed; render(true); });
  document.querySelectorAll("[data-sc]").forEach(x => x.onclick = () => selectScenario(x.dataset.sc));
  $("agentsel").onchange = e => { S.sel = e.target.value; S.tab = "agent"; render(true); };
}

// ---------- presentation overlays (used by the video recorder; harmless otherwise) ----------
window.demo = {
  state: () => JSON.parse(JSON.stringify({...S, net: pageCounters(), statuses: Object.fromEntries(Object.keys(NODES).map(n => [n, nodeStatus(n)])), final: DEMO_DATA.scenarios[S.key].final})),
  caption(t) { const c = $("caption"); if (t) { c.textContent = t; c.classList.add("show"); } else c.classList.remove("show"); },
  card(h) { const c = $("card"); if (h) { c.innerHTML = h; c.classList.add("show"); } else c.classList.remove("show"); },
};
buildGraph(); buildControls(); renderOverview(); render(true); requestAnimationFrame(tick);
