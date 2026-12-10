import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Compare from "../components/backtest/Compare";
import Optimizer from "../components/backtest/Optimizer";
import Results from "../components/backtest/Results";
import { btn, btnPrimary, Badge, Card, Empty, Notice, Page, utc } from "../components/ui";
import { api, waitJob, type Job, type Optimization, type ParamDef, type RunResult, type SavedRun, type StrategyInfo } from "../lib/backtest/api";

const INTERVALS = ["1m", "3m", "5m", "15m", "30m", "1h", "4h", "1d"] as const;
const DAY = 86_400_000, iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const input = "bg-bg border border-line rounded h-8 px-2 text-slate-100 text-xs w-full";
const Field = ({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) => <label className="flex flex-col gap-0.5 text-[11px] text-slate-400 min-w-0" title={hint}>{label}{children}</label>;
type Params = Record<string, unknown>;
type Tab = "results" | "compare" | "optimize" | "saved";

function ParamForm({ def, value, onChange }: { def: ParamDef[]; value: Params; onChange: (p: Params) => void }) {
  const set = (k: string, v: unknown) => onChange({ ...value, [k]: v });
  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
      {def.map((d) => {
        const v = value[d.key] ?? d.default;
        if (d.type === "bool") return <Field key={d.key} label={d.label}><input type="checkbox" className="h-5 w-5" checked={!!v} onChange={(e) => set(d.key, e.target.checked)} /></Field>;
        if (d.type === "choice" || d.type === "operand") return <Field key={d.key} label={d.label}><select className={input} value={String(v)} onChange={(e) => set(d.key, e.target.value)}>{d.options?.map((o) => <option key={o}>{o}</option>)}</select></Field>;
        if (d.type === "multi") return <Field key={d.key} label={d.label}><span className="flex gap-2 h-8 items-center">{d.options?.map((o) => <label key={o} className="flex items-center gap-1 text-slate-200"><input type="checkbox" checked={(v as string[]).includes(o)} onChange={(e) => set(d.key, e.target.checked ? [...(v as string[]), o] : (v as string[]).filter((x) => x !== o))} />{o}</label>)}</span></Field>;
        return <Field key={d.key} label={`${d.label}${d.min !== null ? ` [${d.min}–${d.max}]` : ""}`}><input type="number" className={input} min={d.min ?? undefined} max={d.max ?? undefined} step={d.type === "int" ? 1 : "any"} value={String(v)} onChange={(e) => set(d.key, e.target.value === "" ? d.default : Number(e.target.value))} /></Field>;
      })}
    </div>
  );
}

export default function Backtesting() {
  const [strategies, setStrategies] = useState<StrategyInfo[]>([]), [loadErr, setLoadErr] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>(["ict_silver_bullet"]), [active, setActive] = useState("ict_silver_bullet"), [params, setParams] = useState<Record<string, Params>>({});
  const [symbol, setSymbol] = useState("BTCUSDT"), [interval, setIntervalTf] = useState<(typeof INTERVALS)[number]>("5m"), [symbols, setSymbols] = useState<string[]>([]);
  const [startD, setStartD] = useState(() => iso(Date.now() - 90 * DAY)), [endD, setEndD] = useState(() => iso(Date.now()));
  const [cfg, setCfg] = useState({ initial_capital: 1000, risk_pct: 0.5, leverage: 10, commission_pct: 0.05, slippage_ticks: 2, max_exposure_pct: 100, reload_capital: 0 });
  const [magnifier, setMagnifier] = useState(true), [refresh, setRefresh] = useState(false);
  const [job, setJob] = useState<Job | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<RunResult[]>([]), [opt, setOpt] = useState<Optimization | null>(null), [optGrid, setOptGrid] = useState<Record<string, unknown[]>>({}), [idx, setIdx] = useState(0);
  const [tab, setTab] = useState<Tab>("results"), [savedMsg, setSavedMsg] = useState<string | null>(null), [saved, setSaved] = useState<SavedRun[]>([]), [pick, setPick] = useState<string[]>([]);
  const [gridText, setGridText] = useState<Record<string, string>>({}), [o, setO] = useState({ train_frac: 0.7, min_trades: 20, dd_penalty: 1.5, folds: 4 });
  const abort = useRef<AbortController | null>(null), jobId = useRef<string | null>(null), lastJob = useRef<string | null>(null);

  useEffect(() => {
    api.strategies().then((s) => { setStrategies(s); setParams(Object.fromEntries(s.map((x) => [x.id, Object.fromEntries(x.schema.map((p) => [p.key, p.default]))]))); }).catch((e: Error) => setLoadErr(e.message));
    fetch("/api/symbols").then((r) => r.json()).then((s: { symbol: string }[]) => setSymbols(s.map((x) => x.symbol))).catch(() => undefined); // datalist only; typing any symbol still works
    return () => abort.current?.abort();
  }, []);
  const info = useMemo(() => strategies.find((s) => s.id === active), [strategies, active]);
  const start = Date.parse(`${startD}T00:00:00Z`), end = Date.parse(`${endD}T00:00:00Z`) + DAY;

  const body = useCallback((kind: "run" | "optimize", grid: Record<string, unknown[]> = {}) => ({
    kind, run: { symbol, interval, start, end, magnifier, refresh, config: cfg, strategies: (kind === "run" ? selected : [active]).map((id) => ({ id, params: params[id] })) },
    ...(kind === "optimize" ? { optimize: { grid, ...o } } : {}),
  }), [symbol, interval, start, end, magnifier, refresh, cfg, selected, active, params, o]);

  const launch = async (kind: "run" | "optimize", grid?: Record<string, unknown[]>) => {
    setError(null); setSavedMsg(null); setBusy(true); abort.current = new AbortController();
    try {
      const j0 = await api.start(body(kind, grid)); jobId.current = j0.id; setJob(j0);
      const j = await waitJob(j0.id, setJob, abort.current.signal); setJob(j);
      if (j.state === "error") setError(j.error ?? "job failed");
      if (j.state === "done" && j.result?.results) { setResults(j.result.results); setIdx(0); setTab("results"); lastJob.current = j.id; }
      if (j.state === "done" && j.result?.optimization) { setOpt(j.result.optimization); setTab("optimize"); }
    } catch (e) { if (!abort.current.signal.aborted) setError((e as Error).message); }
    finally { setBusy(false); jobId.current = null; }
  };
  const cancel = () => { if (jobId.current) void api.cancel(jobId.current).catch((e: Error) => setError(e.message)); };
  const save = async () => { if (!lastJob.current) return; try { const ids = await api.save(lastJob.current, ""); setSavedMsg(`Saved ${ids.length} result(s)`); } catch (e) { setError((e as Error).message); } };
  const loadSaved = () => api.runs().then(setSaved).catch((e: Error) => setError(e.message));
  useEffect(() => { if (tab === "saved") void loadSaved(); }, [tab]);
  const openSaved = async (ids: string[]) => { try { setResults(await Promise.all(ids.map(api.run))); setIdx(0); lastJob.current = null; setTab(ids.length > 1 ? "compare" : "results"); } catch (e) { setError((e as Error).message); } };

  const parseGrid = (): Record<string, unknown[]> => Object.fromEntries(Object.entries(gridText).filter(([, v]) => v.trim()).map(([k, v]) => [k, v.split(",").map((x) => x.trim()).filter(Boolean).map((x) => (x !== "" && !Number.isNaN(Number(x)) ? Number(x) : x))]));
  const runOptimize = () => { const g = parseGrid(); if (!Object.keys(g).length) return setError("Enter at least one parameter's values (comma separated)."); setOptGrid(g); setOpt(null); void launch("optimize", g); };

  const rangeOk = end > start && selected.length > 0;
  const run = results[idx];
  return (
    <Page title="Strategy Tester" subtitle="Candle-by-candle simulation on cached Binance USDT-M Futures data. Simulation only: no orders are ever sent."
      actions={<div className="flex gap-2 items-center">{job && <Badge tone={job.state === "done" ? "ok" : job.state === "error" ? "bad" : job.state === "cancelled" ? "warn" : "info"}>{job.state}</Badge>}</div>}>
      {loadErr && <Notice tone="bad">Backend unavailable: {loadErr}</Notice>}
      <Card title="Configuration">
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2">
          <Field label="Exchange"><select className={input} disabled><option>Binance</option></select></Field>
          <Field label="Market"><select className={input} disabled><option>USDT-M Futures</option></select></Field>
          <Field label="Pair"><input className={input} list="bt-symbols" value={symbol} onChange={(e) => setSymbol(e.target.value.toUpperCase().trim())} /><datalist id="bt-symbols">{symbols.map((s) => <option key={s} value={s} />)}</datalist></Field>
          <Field label="Timeframe"><select className={input} value={interval} onChange={(e) => setIntervalTf(e.target.value as typeof interval)}>{INTERVALS.map((i) => <option key={i}>{i}</option>)}</select></Field>
          <Field label="Start (UTC)"><input type="date" className={input} value={startD} max={endD} onChange={(e) => setStartD(e.target.value)} /></Field>
          <Field label="End (UTC, inclusive)"><input type="date" className={input} value={endD} min={startD} onChange={(e) => setEndD(e.target.value)} /></Field>
          {([["initial_capital", "Initial capital ($)"], ["risk_pct", "Risk / trade (%)"], ["leverage", "Leverage (x)"], ["commission_pct", "Commission / side (%)"], ["slippage_ticks", "Slippage (ticks)"], ["max_exposure_pct", "Max exposure (% equity × lev)"], ["reload_capital", "Re-deposit after blow-up ($, 0 = stop)"]] as const).map(([k, l]) =>
            <Field key={k} label={l}><input type="number" className={input} step="any" min={0} value={cfg[k]} onChange={(e) => setCfg({ ...cfg, [k]: Number(e.target.value) })} /></Field>)}
          <Field label="Bar magnifier (1m)" hint="Resolve same-candle SL/TP with 1m candles; otherwise stop-first"><input type="checkbox" className="h-5 w-5" checked={magnifier} onChange={(e) => setMagnifier(e.target.checked)} /></Field>
          <Field label="Re-download range" hint="Refetch candles instead of using the local cache"><input type="checkbox" className="h-5 w-5" checked={refresh} onChange={(e) => setRefresh(e.target.checked)} /></Field>
        </div>
      </Card>
      <Card title="Strategy" right={<span className="text-[11px] text-slate-400 normal-case">tick strategies to run/compare; click a name to edit its parameters</span>}>
        <div className="flex flex-wrap gap-2 mb-3">{strategies.map((s) => (
          <span key={s.id} className={`flex items-center gap-1.5 px-2 h-8 rounded border text-xs ${active === s.id ? "border-accent text-accent" : "border-line text-slate-300"}`}>
            <input type="checkbox" aria-label={`run ${s.name}`} checked={selected.includes(s.id)} onChange={(e) => setSelected(e.target.checked ? [...selected, s.id] : selected.filter((x) => x !== s.id))} />
            <button onClick={() => setActive(s.id)} title={s.description}>{s.name}</button></span>))}</div>
        {info && <><p className="text-[11px] text-slate-400 mb-2">{info.description}</p><ParamForm def={info.schema} value={params[active] ?? {}} onChange={(p) => setParams({ ...params, [active]: p })} /></>}
      </Card>
      <div className="flex flex-wrap items-center gap-2">
        <button className={btnPrimary} disabled={busy || !rangeOk || !strategies.length} onClick={() => void launch("run")}>Run Backtest{selected.length > 1 ? ` (${selected.length} strategies)` : ""}</button>
        <button className={btn} disabled={!busy} onClick={cancel}>Cancel Backtest</button>
        <button className={btn} disabled={busy || !lastJob.current} onClick={() => void save()} title="Persist the last run's results in the local database">Save Backtest</button>
        <button className={btn} disabled={results.length < 2} onClick={() => setTab("compare")} title="Run 2+ strategies (tick several) or load saved results">Compare Results</button>
        {savedMsg && <span className="text-xs text-up">{savedMsg}</span>}
        {job && busy && <div className="flex-1 min-w-48" role="progressbar" aria-valuenow={Math.round(job.progress * 100)} aria-valuemin={0} aria-valuemax={100}>
          <div className="h-2 bg-line rounded overflow-hidden"><div className="h-full bg-accent transition-all" style={{ width: `${job.progress * 100}%` }} /></div>
          <div className="text-[11px] text-slate-400">{job.stage} · {Math.round(job.progress * 100)}%</div></div>}
      </div>
      {error && <Notice tone="bad">{error}</Notice>}
      {job?.state === "cancelled" && <Notice tone="info">Backtest cancelled.</Notice>}
      <div role="tablist" className="flex gap-1 border-b border-line">{(["results", "compare", "optimize", "saved"] as Tab[]).map((t) =>
        <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={`px-3 h-8 text-xs capitalize ${tab === t ? "text-accent border-b-2 border-accent" : "text-slate-400 hover:text-strong"}`}>{t}</button>)}</div>

      {tab === "results" && (run ? <>
        {results.length > 1 && <div className="flex gap-1 flex-wrap">{results.map((r, i) => <button key={r.id} className={`${btn} ${i === idx ? "border-accent text-accent" : ""}`} onClick={() => setIdx(i)}>{r.strategy_name}</button>)}</div>}
        <p className="text-xs text-slate-400">{run.strategy_name} · {run.symbol} {run.interval} · {utc(run.start)} → {utc(run.end)} · {run.data.candles} candles</p>
        <Results key={run.id} run={run} /></>
        : <Empty>{busy ? "Running…" : "No results yet. Configure above and press Run Backtest."}</Empty>)}
      {tab === "compare" && <Compare runs={results} />}
      {tab === "optimize" && <>
        <Card title={`Optimise · ${info?.name ?? ""}`}>
          <p className="text-[11px] text-slate-400 mb-2">Comma-separated values per parameter (leave blank to keep the value from the form). Costs are included, drawdown is penalised, results below the minimum trade count are not ranked; the last {Math.round((1 - o.train_frac) * 100)}% of the range is held out. Nothing is applied automatically.</p>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">{info?.schema.filter((p) => p.type === "int" || p.type === "float" || p.type === "choice").map((p) =>
            <Field key={p.key} label={p.label}><input className={input} placeholder={`e.g. ${p.type === "choice" ? p.options?.join(",") : p.default}`} value={gridText[p.key] ?? ""} onChange={(e) => setGridText({ ...gridText, [p.key]: e.target.value })} /></Field>)}</div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-3">
            {([["train_frac", "Train fraction"], ["min_trades", "Min trades"], ["dd_penalty", "Drawdown penalty"], ["folds", "Walk-forward folds"]] as const).map(([k, l]) => <Field key={k} label={l}><input type="number" className={input} step="any" value={o[k]} onChange={(e) => setO({ ...o, [k]: Number(e.target.value) })} /></Field>)}
            <div className="flex items-end"><button className={btnPrimary} disabled={busy || !rangeOk} onClick={runOptimize}>Run optimisation</button></div></div>
        </Card>
        {opt ? <Optimizer o={opt} grid={optGrid} onApply={(p) => { setParams({ ...params, [active]: { ...params[active], ...p } }); setSelected([active]); }} /> : <Empty>{busy && job?.kind === "optimize" ? "Optimising…" : "No optimisation yet."}</Empty>}
      </>}
      {tab === "saved" && <Card title="Saved backtests" right={<button className={btn} onClick={() => void loadSaved()}>Refresh</button>}>
        {saved.length === 0 ? <Empty>Nothing saved yet.</Empty> : <>
          <table className="w-full text-xs"><tbody>{saved.map((s) => <tr key={s.id} className="border-t border-line/60">
            <td className="py-1"><input type="checkbox" aria-label={`select ${s.name}`} checked={pick.includes(s.id)} onChange={(e) => setPick(e.target.checked ? [...pick, s.id] : pick.filter((x) => x !== s.id))} /></td>
            <td>{s.name}</td><td>{s.symbol} {s.interval}</td><td className="mono">{utc(s.start).slice(0, 10)} → {utc(s.end).slice(0, 10)}</td><td className="mono">{s.trades} trades</td><td className={`mono ${s.net_profit >= 0 ? "text-up" : "text-down"}`}>{s.net_profit.toFixed(2)}$</td>
            <td className="text-right"><button className="text-accent underline mr-3" onClick={() => void openSaved([s.id])}>open</button><button className="text-down underline" onClick={() => void api.remove(s.id).then(loadSaved)}>delete</button></td></tr>)}</tbody></table>
          <button className={`${btn} mt-2`} disabled={pick.length < 2} onClick={() => void openSaved(pick)}>Compare selected ({pick.length})</button></>}
      </Card>}
    </Page>
  );
}
