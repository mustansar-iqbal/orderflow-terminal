import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Results from "../components/backtest/Results";
import { Badge, btn, btnPrimary, Card, Empty, Notice, Page, utc } from "../components/ui";
import { api, waitJob, type Job, type RunResult } from "../lib/backtest/api";
import { copyName, defaultRange, failureText, isoDay, lab, rangeMs, withinLocal, type DataStatus, type Diagnostic, type InventoryRow, type Script, type ScriptInfo, type Validation } from "../lib/lab/api";

const MonacoEditor = lazy(() => import("../components/lab/MonacoEditor")); // Monaco is heavy: load only on this page
const INTERVALS = ["1m", "3m", "5m", "15m", "30m", "1h", "4h", "1d"] as const;
const input = "bg-bg border border-line rounded h-8 px-2 text-slate-100 text-xs w-full";
const Field = ({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) => <label className="flex flex-col gap-0.5 text-[11px] text-slate-400 min-w-0" title={hint}>{label}{children}</label>;
const NEW_SOURCE = `class MyStrategy(Strategy):
    params = {"fast": 9, "slow": 21}

    def on_bar(self, ctx):
        f, s = ctx.ema(self.params["fast"]), ctx.ema(self.params["slow"])
        f1, s1 = ctx.ema(self.params["fast"], shift=1), ctx.ema(self.params["slow"], shift=1)
        atr = ctx.atr(14)
        if None in (f, s, f1, s1, atr):
            return
        px = ctx.current_bar.close
        if f1 <= s1 and f > s:
            ctx.close_position(side="short")
            ctx.buy(stop=px - 1.5 * atr, take_profit=px + 3 * atr)
        elif f1 >= s1 and f < s:
            ctx.close_position(side="long")
            ctx.sell(stop=px + 1.5 * atr, take_profit=px - 3 * atr)
`;
const stamp = () => new Date().toISOString().slice(11, 19);

export default function StrategyLab() {
  const [scripts, setScripts] = useState<ScriptInfo[]>([]), [cur, setCur] = useState<Script | null>(null), [name, setName] = useState("my_strategy.py"), [source, setSource] = useState(NEW_SOURCE), [dirty, setDirty] = useState(false);
  const [versions, setVersions] = useState<{ version: number; note: string }[]>([]);
  const [val, setVal] = useState<Validation | null>(null), [runDiag, setRunDiag] = useState<Diagnostic[]>([]);
  const [inv, setInv] = useState<InventoryRow[]>([]), [symbol, setSymbol] = useState("BTCUSDT"), [interval, setIntervalTf] = useState<(typeof INTERVALS)[number]>("5m");
  const [startD, setStartD] = useState(""), [endD, setEndD] = useState(""), [ds, setDs] = useState<DataStatus | null>(null), [dsErr, setDsErr] = useState<string | null>(null);
  const [cfg, setCfg] = useState({ initial_capital: 1000, risk_pct: 0.5, leverage: 10, commission_pct: 0.05, slippage_ticks: 2, max_exposure_pct: 100 });
  const [magnifier, setMagnifier] = useState(true), [stopPct, setStopPct] = useState(1), [paramsText, setParamsText] = useState("");
  const [job, setJob] = useState<Job | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [msg, setMsg] = useState<string | null>(null), [log, setLog] = useState<string[]>([]);
  const [results, setResults] = useState<RunResult[]>([]), [idx, setIdx] = useState(0);
  const abort = useRef<AbortController | null>(null), jobId = useRef<string | null>(null), lastJob = useRef<string | null>(null);
  const say = useCallback((...l: string[]) => setLog((p) => [...p, ...l.map((x) => `${stamp()} ${x}`)].slice(-500)), []);
  const fail = (e: unknown) => setError((e as Error).message);

  const refreshScripts = useCallback(() => lab.scripts().then(setScripts).catch(fail), []);
  const open = useCallback(async (id: string, version?: number) => {
    try {
      const s = await lab.script(id, version);
      setCur(s); setName(s.name); setSource(s.source); setDirty(false); setParamsText(""); setError(null); setRunDiag([]);
      setVersions(s.builtin ? [] : await lab.versions(id));
    } catch (e) { fail(e); }
  }, []);
  const pickRow = (sym: string, itv: string, rows = inv) => {
    const r = rows.find((x) => x.symbol === sym && x.interval === itv);
    if (r) { const d = defaultRange(r); setStartD(d.startD); setEndD(d.endD); }
  };
  useEffect(() => {
    void refreshScripts();
    lab.inventory().then((rows) => {
      setInv(rows);
      const r = rows.find((x) => x.symbol === "BTCUSDT" && x.interval === "5m") ?? rows[0];
      if (r) { setSymbol(r.symbol); setIntervalTf(r.interval as typeof interval); pickRow(r.symbol, r.interval, rows); }
    }).catch(fail);
    return () => abort.current?.abort();
  }, [refreshScripts]);

  // Static validation (never executes the script), debounced.
  useEffect(() => { const t = setTimeout(() => { lab.validate(source).then(setVal).catch(() => setVal(null)); }, 500); return () => clearTimeout(t); }, [source]);

  const row = inv.find((x) => x.symbol === symbol && x.interval === interval);
  const symbols = useMemo(() => [...new Set(inv.map((x) => x.symbol))], [inv]);
  const rng = startD && endD ? rangeMs(startD, endD) : null;
  useEffect(() => {
    setDs(null); setDsErr(null);
    if (!rng || rng.end <= rng.start || !row) return;
    const t = setTimeout(() => { lab.data(symbol, interval, rng.start, rng.end).then(setDs).catch((e: Error) => setDsErr(e.message)); }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- rng is derived from startD/endD
  }, [symbol, interval, startD, endD, row]);

  let paramsParsed: Record<string, unknown> | null = {};
  if (paramsText.trim()) { try { const p: unknown = JSON.parse(paramsText); paramsParsed = p && typeof p === "object" && !Array.isArray(p) ? (p as Record<string, unknown>) : null; } catch { paramsParsed = null; } }
  const scriptOk = !!val?.ok, local = withinLocal(row, rng?.start ?? 0, rng?.end ?? 0);
  const canRun = !busy && scriptOk && paramsParsed !== null && !!rng && rng.end > rng.start && local;

  const save = async () => {
    setError(null); setMsg(null);
    try {
      const nm = cur?.builtin && name === cur.name ? copyName(name, scripts.map((s) => s.name)) : name; // built-ins are read-only: saving forks a copy
      const s = await lab.save(nm, source, cur?.builtin || nm !== cur?.name ? undefined : cur?.id);
      setCur(s); setName(s.name); setDirty(false); setMsg(`Saved ${s.name} (v${s.version})`); void refreshScripts(); setVersions(await lab.versions(s.id));
    } catch (e) { fail(e); }
  };
  const duplicate = async () => {
    if (!cur) return;
    try { const s = await lab.duplicate(cur.id, copyName(cur.name, scripts.map((x) => x.name))); await refreshScripts(); await open(s.id); } catch (e) { fail(e); }
  };
  const remove = async () => {
    if (!cur || cur.builtin || !window.confirm(`Delete ${cur.name} and all its versions?`)) return;
    try { await lab.remove(cur.id); setCur(null); setName("my_strategy.py"); setSource(NEW_SOURCE); setVersions([]); await refreshScripts(); } catch (e) { fail(e); }
  };
  const format = () => lab.format(source).then((r) => setSource(r.source)).catch(fail);

  const run = async () => {
    if (!rng || paramsParsed === null) return;
    setError(null); setMsg(null); setRunDiag([]); setBusy(true); abort.current = new AbortController();
    say(`run ${name} · ${symbol} ${interval} · ${isoDay(rng.start)} → ${isoDay(rng.end - 1)}`);
    try {
      const j0 = await lab.run({ source, name, symbol, interval, start: rng.start, end: rng.end, config: cfg, params: paramsParsed, magnifier, default_stop_pct: stopPct });
      jobId.current = j0.id; setJob(j0 as unknown as Job);
      let last = "";
      const j = await waitJob(j0.id, (x) => { setJob(x); if (x.stage !== last) { last = x.stage; say(x.stage); } }, abort.current.signal);
      setJob(j);
      if (j.state === "done" && j.result?.results) {
        const r = j.result.results;
        setResults((p) => [...r, ...p].slice(0, 10)); setIdx(0); lastJob.current = j.id;
        say(`done: ${r[0].trades.length} trades, net ${r[0].metrics.profitability.net_profit.toFixed(2)}`, ...r[0].logs.map((l) => `script: ${l}`), ...(j.result.warnings ?? []).map((w) => `warning: ${w}`));
      } else if (j.state === "error") {
        const d = j.detail, text = d ? failureText({ ...d, kind: d.kind as never }) : (j.error ?? "run failed");
        setError(text); say(`error: ${text}`);
        if (d?.line) setRunDiag([{ line: d.line, col: 1, end_line: d.line, end_col: 200, message: text, severity: "error" }]);
      } else if (j.state === "cancelled") say("cancelled");
    } catch (e) { if (!abort.current.signal.aborted) { fail(e); say(`error: ${(e as Error).message}`); } }
    finally { setBusy(false); jobId.current = null; }
  };
  const stop = () => { if (jobId.current) void api.cancel(jobId.current).catch(fail); };
  const saveRun = async () => { if (lastJob.current) try { await api.save(lastJob.current, name); setMsg("Result saved (Backtesting → Saved)"); } catch (e) { fail(e); } };

  const result = results[idx];
  const diags = useMemo(() => [...(val?.diagnostics ?? []), ...runDiag], [val, runDiag]);
  return (
    <Page title="Strategy Lab" subtitle="Write a Python strategy and backtest it on locally stored Binance USDT-M Futures candles. Nothing is downloaded; simulation only, no orders are ever sent."
      actions={job && <Badge tone={job.state === "done" ? "ok" : job.state === "error" ? "bad" : job.state === "cancelled" ? "warn" : "info"}>{job.state}</Badge>}>
      {error && <Notice tone="bad">{error}</Notice>}
      {msg && <Notice tone="info">{msg}</Notice>}
      <div className="grid lg:grid-cols-[1fr_340px] gap-3">
        <Card title="Script" right={<span className="text-[11px] text-slate-400 normal-case">Ctrl/⌘+Enter run · Ctrl/⌘+S save</span>}>
          <div className="flex flex-wrap gap-2 mb-2 items-end">
            <Field label="Open script">
              <select className={input} value={cur?.id ?? ""} onChange={(e) => (e.target.value ? void open(e.target.value) : (setCur(null), setSource(NEW_SOURCE), setName("my_strategy.py"), setVersions([])))}>
                <option value="">+ New script</option>
                <optgroup label="Library">{scripts.filter((s) => s.builtin).map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}</optgroup>
                <optgroup label="My scripts">{scripts.filter((s) => !s.builtin).map((s) => <option key={s.id} value={s.id}>{s.name} (v{s.version})</option>)}</optgroup>
              </select>
            </Field>
            <Field label="File name"><input className={input} value={name} onChange={(e) => { setName(e.target.value); setDirty(true); }} /></Field>
            {versions.length > 1 && <Field label="Version"><select className={input} value={cur?.version} onChange={(e) => cur && void open(cur.id, Number(e.target.value))}>{versions.map((v) => <option key={v.version} value={v.version}>v{v.version}{v.note ? ` · ${v.note}` : ""}</option>)}</select></Field>}
            <button className={btn} onClick={() => void save()}>Save{dirty ? " *" : ""}</button>
            <button className={btn} disabled={!cur} onClick={() => void duplicate()}>Duplicate</button>
            <button className={btn} disabled={!cur || cur.builtin} onClick={() => void remove()}>Delete</button>
            <button className={btn} onClick={() => void format()}>Format</button>
          </div>
          {cur?.builtin && <p className="text-[11px] text-slate-400 mb-2">Library script: edits are saved as your own copy.</p>}
          <div className="h-[460px]"><Suspense fallback={<Empty>Loading editor…</Empty>}>
            <MonacoEditor value={source} onChange={(v) => { setSource(v); setDirty(true); }} diagnostics={diags} onRun={() => canRun && void run()} onSave={() => void save()} />
          </Suspense></div>
          <div className="mt-2 text-xs" aria-live="polite">
            {diags.length === 0 ? <span className="text-up">{val ? "✓ script valid" : "validating…"}</span>
              : <ul className="space-y-0.5 max-h-24 overflow-auto">{diags.map((d, i) => <li key={i} className={d.severity === "error" ? "text-down" : "text-yellow-400"}>line {d.line}: {d.message}</li>)}</ul>}
          </div>
        </Card>

        <div className="flex flex-col gap-3">
          <Card title="Local data">
            <div className="grid grid-cols-2 gap-2">
              <Field label="Exchange"><select className={input} disabled><option>Binance</option></select></Field>
              <Field label="Market"><select className={input} disabled><option>USDT-M Futures</option></select></Field>
              <Field label="Symbol"><input className={input} list="lab-symbols" value={symbol} onChange={(e) => { const s = e.target.value.toUpperCase().trim(); setSymbol(s); pickRow(s, interval); }} /><datalist id="lab-symbols">{symbols.map((s) => <option key={s} value={s} />)}</datalist></Field>
              <Field label="Timeframe"><select className={input} value={interval} onChange={(e) => { setIntervalTf(e.target.value as typeof interval); pickRow(symbol, e.target.value); }}>
                {INTERVALS.map((i) => <option key={i} value={i}>{i}{inv.some((r) => r.symbol === symbol && r.interval === i) ? "" : " (no local data)"}</option>)}</select></Field>
              <Field label="Start (UTC)"><input type="date" className={input} value={startD} max={endD} onChange={(e) => setStartD(e.target.value)} /></Field>
              <Field label="End (UTC, inclusive)"><input type="date" className={input} value={endD} min={startD} onChange={(e) => setEndD(e.target.value)} /></Field>
            </div>
            <div className="mt-2 text-[11px] text-slate-300 space-y-0.5" aria-live="polite">
              {!row ? <span className="text-yellow-400">No local {symbol} {interval} candles. Load them from Backtesting first; the Lab never downloads.</span> : <>
                <div>Stored: <span className="mono">{utc(row.first).slice(0, 10)} → {utc(row.last).slice(0, 10)}</span> · {row.candles.toLocaleString()} candles{row.missing > 0 && <span className="text-yellow-400"> · {row.missing.toLocaleString()} missing</span>}</div>
                {!local && rng && <div className="text-down">Selected range is outside the local data.</div>}
                {dsErr && <div className="text-down">{dsErr}</div>}
                {ds && <div>Range: {ds.present.toLocaleString()} / {ds.expected.toLocaleString()} candles · coverage {ds.coverage_pct.toFixed(2)}% · {ds.missing.toLocaleString()} missing · integrity <span className={ds.integrity === "ok" ? "text-up" : "text-down"} title={ds.integrity_errors.join("\n")}>{ds.integrity}</span> · funding {ds.funding_events}</div>}</>}
            </div>
          </Card>
          <Card title="Settings">
            <div className="grid grid-cols-2 gap-2">
              {([["initial_capital", "Initial capital ($)"], ["risk_pct", "Risk / trade (%)"], ["leverage", "Leverage (x)"], ["commission_pct", "Commission / side (%)"], ["slippage_ticks", "Slippage (ticks)"], ["max_exposure_pct", "Max exposure (%)"]] as const).map(([k, l]) =>
                <Field key={k} label={l}><input type="number" className={input} step="any" min={0} value={cfg[k]} onChange={(e) => setCfg({ ...cfg, [k]: Number(e.target.value) })} /></Field>)}
              <Field label="Default stop (%)" hint="Used when an entry gives no stop"><input type="number" className={input} step="any" min={0.01} max={50} value={stopPct} onChange={(e) => setStopPct(Number(e.target.value))} /></Field>
              <Field label="Bar magnifier (1m)" hint="Resolve same-candle SL/TP with local 1m candles; otherwise stop-first"><input type="checkbox" className="h-5 w-5" checked={magnifier} onChange={(e) => setMagnifier(e.target.checked)} /></Field>
            </div>
            <Field label="Parameters (JSON, overrides the script's defaults)">
              <textarea className={`${input} h-16 py-1 font-mono ${paramsParsed === null ? "border-down" : ""}`} placeholder={JSON.stringify(val?.params ?? {})} value={paramsText} onChange={(e) => setParamsText(e.target.value)} spellCheck={false} />
            </Field>
            {paramsParsed === null && <p className="text-[11px] text-down">Parameters must be a JSON object.</p>}
          </Card>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button className={btnPrimary} disabled={!canRun} onClick={() => void run()}>▶ Run</button>
        <button className={btn} disabled={!busy} onClick={stop}>■ Stop</button>
        <button className={btn} disabled={busy || !lastJob.current} onClick={() => void saveRun()}>Save result</button>
        {job && busy && <div className="flex-1 min-w-48" role="progressbar" aria-valuenow={Math.round(job.progress * 100)} aria-valuemin={0} aria-valuemax={100}>
          <div className="h-2 bg-line rounded overflow-hidden"><div className="h-full bg-accent transition-all" style={{ width: `${job.progress * 100}%` }} /></div>
          <div className="text-[11px] text-slate-400">{job.stage} · {Math.round(job.progress * 100)}%</div></div>}
      </div>

      <Card title="Execution log" right={<button className={btn} onClick={() => setLog([])}>Clear</button>}>
        <pre className="text-[11px] mono text-slate-300 max-h-40 overflow-auto whitespace-pre-wrap" aria-live="polite">{log.length ? log.join("\n") : "No runs yet."}</pre>
      </Card>

      {result ? <>
        {results.length > 1 && <div className="flex gap-1 flex-wrap">{results.map((r, i) => <button key={`${r.id}-${i}`} className={`${btn} ${i === idx ? "border-accent text-accent" : ""}`} onClick={() => setIdx(i)}>{r.strategy_name} · {r.symbol} {r.interval}</button>)}</div>}
        <p className="text-xs text-slate-400">{result.strategy_name} · {result.symbol} {result.interval} · {utc(result.start)} → {utc(result.end)} · {result.data.candles} candles · data {result.data.hash.slice(0, 8)}</p>
        <Results key={`${result.id}-${idx}`} run={result} />
      </> : <Empty>{busy ? "Running…" : "No results yet. Pick a script and local data, then press Run."}</Empty>}
    </Page>
  );
}
