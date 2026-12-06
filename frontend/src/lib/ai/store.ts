/** AI page state. Health is polled with GET /health only (no model call). The single mutating action is `run`, called only after the dialog confirmation.
 *  Finished runs are cached in this browser (localStorage, newest first, max 10) because the service keeps results in memory only and has no list endpoint. */
import { create } from "zustand";
import { AiError, getAnalysis, getHealth, outcomeUnknown, parseAnalysis, postAnalysis } from "./client";
import type { AiHealth, AnalysisResult } from "./types";

const KEY = "ai.runs.v1", PENDING_KEY = "ai.pending.v1", MAX_RUNS = 10;

/** A POST /analysis whose outcome this browser has not seen. The service allows one run at a time and exposes no "is a run active" or "list runs" endpoint,
 *  so while this marker exists NO new POST is sent. It survives reload (localStorage) and is cleared only by a definitive answer or an explicit user release.
 *  in_flight: request open right now. unknown: the browser lost the request (timeout, dropped connection, gateway error, reload): the service may still be running / billing. */
export interface PendingRun { startedAt: number; state: "in_flight" | "unknown"; reason: string }
/** Marker as stored. A key that exists but cannot be understood blocks (fail-closed); only a missing key means "no pending run". */
const readPending = (): PendingRun | null => {
  let raw: string | null;
  try { raw = localStorage.getItem(PENDING_KEY); } catch { return null; }
  if (raw === null) return null;
  try {
    const p = JSON.parse(raw);
    if (p && typeof p.startedAt === "number" && (p.state === "in_flight" || p.state === "unknown")) return { startedAt: p.startedAt, state: p.state, reason: String(p.reason ?? "") };
  } catch { /* falls through to the corrupt-marker result */ }
  return { startedAt: 0, state: "unknown", reason: "the stored pending-run marker is unreadable" };
};
/** Page load: an in_flight marker found here belongs to a page that no longer exists (closed, reloaded, crashed), so its request is unobservable. */
const loadPending = (): PendingRun | null => { const p = readPending(); return p?.state === "in_flight" ? { ...p, state: "unknown", reason: "the page was closed or reloaded while the request was open" } : p; };
/** false when the marker could not be stored: callers must not start a run without one (fail-closed). Only the marker's owner (same startedAt) may overwrite or clear it. */
const savePending = (p: PendingRun | null, owner?: number): boolean => {
  try {
    if (owner !== undefined) { const cur = readPending(); if (cur && cur.startedAt !== owner) return true; } // another tab/run replaced it: leave it alone
    if (p) localStorage.setItem(PENDING_KEY, JSON.stringify(p)); else localStorage.removeItem(PENDING_KEY);
    return true;
  } catch (e) { console.warn("ai pending marker: persist failed", e); return false; }
};
/** Cache entries are re-validated; a corrupt one is dropped, never rendered. */
const load = (): AnalysisResult[] => { try { const v = JSON.parse(localStorage.getItem(KEY) ?? "[]"); return Array.isArray(v) ? v.slice(0, MAX_RUNS).flatMap((x) => { try { return [parseAnalysis(x)]; } catch { return []; } }) : []; } catch { return []; } };
const save = (runs: AnalysisResult[]) => { try { localStorage.setItem(KEY, JSON.stringify(runs)); } catch (e) { console.warn("ai runs cache: persist failed", e); } };
export const addRun = (runs: AnalysisResult[], r: AnalysisResult): AnalysisResult[] => [r, ...runs.filter((x) => x.analysis_run_id !== r.analysis_run_id)].slice(0, MAX_RUNS);

interface AiState {
  health: AiHealth | null; healthError: string | null; healthAt: number; healthChecked: boolean;
  running: boolean; runStartedAt: number; runError: AiError | null; pending: PendingRun | null;
  runs: AnalysisResult[]; selectedId: string | null; fetchError: string | null;
  refreshHealth: () => Promise<void>; run: () => Promise<void>; releasePending: () => void; select: (id: string | null) => void; fetchById: (id: string) => Promise<void>; clearRuns: () => void;
}

export const useAi = create<AiState>((set, get) => ({
  health: null, healthError: null, healthAt: 0, healthChecked: false, running: false, runStartedAt: 0, runError: null, pending: loadPending(), runs: load(), selectedId: null, fetchError: null,
  async refreshHealth() {
    try { set({ health: await getHealth(), healthError: null, healthAt: Date.now(), healthChecked: true }); }
    catch (e) { set({ health: null, healthError: e instanceof Error ? e.message : "unreachable", healthAt: Date.now(), healthChecked: true }); }
  },
  async run() {
    if (get().running || get().pending || readPending()) return; // no duplicate submission, none while a previous outcome is unknown, none while another tab has one open
    const startedAt = Date.now(), marker: PendingRun = { startedAt, state: "in_flight", reason: "" };
    if (!savePending(marker)) { set({ runError: new AiError("server", "browser storage is unavailable, so the duplicate-run guard cannot be persisted. The analysis was NOT started") }); return; }
    set({ running: true, runStartedAt: startedAt, runError: null, pending: marker });
    try {
      const r = await postAnalysis(), runs = addRun(get().runs, r);
      save(runs); savePending(null, startedAt); set({ runs, selectedId: r.analysis_run_id, pending: null });
    } catch (e) {
      const err = e instanceof AiError ? e : new AiError("server", e instanceof Error ? e.message : "unknown error");
      // Timeout / lost connection / gateway error: the service may still be running. Keep the block; never clear it just because the browser gave up.
      const pending: PendingRun | null = outcomeUnknown(err) ? { startedAt, state: "unknown", reason: err.kind === "timeout" ? "the browser timed out waiting for the response" : err.message } : null;
      savePending(pending, startedAt); set({ runError: err, pending });
    } finally { set({ running: false }); void get().refreshHealth(); }
  },
  /** Explicit user decision that the earlier request is no longer executing. Never called automatically; never allowed while a request is open (here or in another tab). */
  releasePending: () => { const cur = readPending(); if (get().running || cur?.state === "in_flight") return; savePending(null); set({ pending: null, runError: null }); },
  select: (selectedId) => set({ selectedId }),
  async fetchById(id) {
    set({ fetchError: null });
    try { const r = await getAnalysis(id), runs = addRun(get().runs, r); save(runs); set({ runs, selectedId: r.analysis_run_id }); }
    catch (e) { set({ fetchError: e instanceof AiError && e.kind === "not_found" ? "Not found on the service (in-memory results are lost on restart or when newer runs evict them)." : e instanceof Error ? e.message : "failed" }); }
  },
  clearRuns: () => { save([]); set({ runs: [], selectedId: null }); },
}));

// Another tab started/finished/released a run: adopt its marker so this tab cannot start a second one. A closing page turns its own open marker into "unknown".
if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => { if (e.key === PENDING_KEY || e.key === null) useAi.setState({ pending: readPending() }); });
  window.addEventListener("pagehide", () => { const own = useAi.getState().running ? useAi.getState().pending : null; if (own) savePending({ ...own, state: "unknown", reason: "the page was closed or reloaded while the request was open" }, own.startedAt); });
}

/** The run being displayed: the selected one, else the newest cached one. */
export const useCurrentRun = (): AnalysisResult | null => useAi((s) => s.runs.find((r) => r.analysis_run_id === s.selectedId) ?? s.runs[0] ?? null);
