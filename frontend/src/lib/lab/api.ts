/** Strategy Lab client: script CRUD/versions, validation, local-data inventory, runs. Runs are ordinary strategy-tester jobs (poll them with `waitJob` from lib/backtest/api). */
export interface ScriptInfo { id: string; name: string; title: string; builtin: boolean; version: number; updated?: number }
export interface Script extends ScriptInfo { source: string; latest?: number }
export interface Diagnostic { line: number; col: number; end_line: number; end_col: number; message: string; severity: "error" | "warning" }
export interface Validation { ok: boolean; diagnostics: Diagnostic[]; class_name: string | null; params: Record<string, unknown> }
export interface InventoryRow { symbol: string; interval: string; first: number; last: number; candles: number; expected: number; missing: number }
export interface DataStatus { start: number; end: number; expected: number; present: number; missing: number; coverage_pct: number; missing_ranges_total: number; integrity: "ok" | "errors"; integrity_errors: string[]; funding_events: number }
export interface ScriptFailure { kind: "validation" | "script" | "runtime" | "limit" | "worker" | "data" | "cancelled"; message: string; line: number | null; type?: string }
export interface RunBody {
  script_id?: string; source?: string; name: string; symbol: string; interval: string; start: number; end: number;
  config: Record<string, number | boolean>; params: Record<string, unknown>; magnifier: boolean; default_stop_pct: number;
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`/api/lab${path}`, { ...init, headers: init?.body ? { "content-type": "application/json" } : undefined });
  if (!r.ok) {
    const b = await r.json().catch(() => null) as { detail?: unknown } | null, d = b?.detail;
    throw new Error(typeof d === "string" ? d : Array.isArray(d) ? d.map((x: { loc?: unknown[]; msg?: string }) => `${(x.loc ?? []).slice(1).join(".")}: ${x.msg}`).join("; ") : `HTTP ${r.status}`);
  }
  return r.json() as Promise<T>;
}
const send = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });
export const lab = {
  scripts: () => call<ScriptInfo[]>("/scripts"),
  script: (id: string, version?: number) => call<Script>(`/scripts/${encodeURIComponent(id)}${version ? `?version=${version}` : ""}`),
  versions: (id: string) => call<{ version: number; created: number; note: string }[]>(`/scripts/${encodeURIComponent(id)}/versions`),
  save: (name: string, source: string, id?: string) => call<Script>("/scripts", send("POST", { name, source, id: id ?? null })),
  duplicate: (id: string, name: string) => call<Script>(`/scripts/${encodeURIComponent(id)}/duplicate`, send("POST", { name })),
  remove: (id: string) => call<{ deleted: number }>(`/scripts/${encodeURIComponent(id)}`, { method: "DELETE" }),
  validate: (source: string) => call<Validation>("/validate", send("POST", { source })),
  format: (source: string) => call<{ source: string }>("/format", send("POST", { source })),
  inventory: () => call<InventoryRow[]>("/inventory"),
  data: (symbol: string, interval: string, start: number, end: number) => call<DataStatus>(`/data?symbol=${symbol}&interval=${interval}&start=${start}&end=${end}`),
  run: (body: RunBody) => call<{ id: string }>("/run", send("POST", body)),
};

export const DAY = 86_400_000;
export const isoDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
/** Default UTC date range for a local data set: its last `days` days, clamped to what is stored. Dates are inclusive days; `end` is the day after, in ms. */
export function defaultRange(row: Pick<InventoryRow, "first" | "last">, days = 30): { startD: string; endD: string } {
  const endD = isoDay(row.last), startMs = Math.max(row.first, row.last - days * DAY);
  return { startD: isoDay(startMs), endD };
}
export const rangeMs = (startD: string, endD: string): { start: number; end: number } => ({ start: Date.parse(`${startD}T00:00:00Z`), end: Date.parse(`${endD}T00:00:00Z`) + DAY });
/** Is the selection inside what is stored locally (so a run needs no download)? `end` is exclusive. */
export const withinLocal = (row: Pick<InventoryRow, "first" | "last"> | undefined, start: number, end: number): boolean => !!row && start >= row.first && end - 1 <= row.last + DAY;
/** A run error message with its script line, e.g. "line 12: ZeroDivisionError: division by zero". */
export const failureText = (f: ScriptFailure): string => `${f.line ? `line ${f.line}: ` : ""}${f.type && f.kind === "runtime" ? `${f.type}: ` : ""}${f.message}`;
/** A new script name that is not in `taken`: "x.py" -> "x (copy).py" -> "x (copy 2).py". */
export function copyName(name: string, taken: string[]): string {
  const m = /^(.*?)(\.py)?$/.exec(name), base = m![1].replace(/ \(copy( \d+)?\)$/, ""), ext = m![2] ?? "";
  const named = (i: number): string => `${base} (copy${i > 1 ? ` ${i}` : ""})${ext}`;
  let i = 1;
  while (taken.includes(named(i))) i++;
  return named(i);
}
