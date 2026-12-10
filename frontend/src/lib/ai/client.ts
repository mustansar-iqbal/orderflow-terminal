/** Typed client for the AI service, reached through the same-origin dev/proxy prefix (no CORS, no secret in the browser).
 *  Rules: POST /analysis is sent at most once per user confirmation, never retried, never run twice at once. GETs are cancellable. */
import type { AiHealth, AnalysisResult } from "./types";

export const AI_BASE: string = import.meta.env.VITE_AI_BASE ?? "/ai-api";
export const TIMEOUT_MS = { health: 5_000, get: 15_000, analysis: 300_000 }; // one run = up to 3 sequential stages of ~70 s each on the service

export type AiErrorKind = "disabled" | "busy" | "rate_limited" | "timeout" | "unreachable" | "not_found" | "server" | "invalid" | "duplicate";
export class AiError extends Error {
  constructor(readonly kind: AiErrorKind, message: string, readonly status?: number, readonly retryAfterS?: number) { super(message); this.name = "AiError"; }
}

const detailOf = async (r: Response): Promise<string> => {
  try { const d = (await r.json())?.detail; return typeof d === "string" ? d : ""; } catch { return ""; }
};

async function failFrom(r: Response): Promise<AiError> {
  const d = await detailOf(r);
  // FastAPI HTTPExceptions always carry a JSON `detail`. A 5xx without one (and 408/499/502/504) comes from a proxy/gateway, so the run's fate is unknown (not "refused").
  if (r.status === 503 && d) return new AiError("disabled", d, 503);
  if (r.status === 409) return new AiError("busy", d || "an analysis is already running on the service", 409);
  if (r.status === 429) { const ra = Number(r.headers.get("Retry-After")); return new AiError("rate_limited", d || "analysis rate limit", 429, Number.isFinite(ra) && ra > 0 ? ra : undefined); }
  if (r.status === 404) return new AiError("not_found", d || "not found", 404);
  if (r.status === 408 || r.status === 499 || r.status === 502 || r.status === 504 || (r.status >= 500 && !d)) return new AiError("unreachable", `gateway/proxy error (HTTP ${r.status}): the request may or may not have reached the AI service`, r.status);
  return new AiError("server", d || `AI service returned HTTP ${r.status}`, r.status);
}

/** True when the service may still be executing (or have finished) a POST /analysis that this browser can no longer see: timeout, dropped connection, gateway error.
 *  Every other outcome is a definitive answer from the service (result, 409/429/503 refusal, error body), so its run lock is not held on our behalf. */
export const outcomeUnknown = (e: unknown): boolean => e instanceof AiError && (e.kind === "timeout" || e.kind === "unreachable");

async function request<T>(path: string, init: RequestInit, timeoutMs: number, parse: (j: unknown) => T, outer?: AbortSignal): Promise<T> {
  const ctl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, timeoutMs);
  outer?.addEventListener("abort", () => ctl.abort(), { once: true });
  return (async () => {
    try {
      const r = await fetch(`${AI_BASE}${path}`, { ...init, signal: ctl.signal });
      if (!r.ok) throw await failFrom(r);
      return parse(await r.json());
    } catch (e) {
      if (e instanceof AiError) throw e;
      if (timedOut) throw new AiError("timeout", `no response within ${Math.round(timeoutMs / 1000)}s`);
      if (e instanceof DOMException && e.name === "AbortError") throw e; // caller cancelled: not an error to display
      throw new AiError("unreachable", "AI service unreachable");
    }
  })().finally(() => clearTimeout(timer));
}

const obj = (j: unknown): Record<string, unknown> => (j && typeof j === "object" ? (j as Record<string, unknown>) : {});
export const parseHealth = (j: unknown): AiHealth => {
  const h = obj(j), p = obj(h.provider);
  if (h.status !== "ok" || h.execution_mode !== "PAPER" || typeof p.state !== "string") throw new AiError("invalid", "unexpected /health response");
  return h as unknown as AiHealth;
};
export const parseAnalysis = (j: unknown): AnalysisResult => {
  const a = obj(j);
  const dq = obj(a.data_quality), t = a.trader;
  if (typeof a.analysis_run_id !== "string" || typeof a.snapshot_id !== "string" || (a.status !== "COMPLETE" && a.status !== "WAIT") || !Array.isArray(a.executions) || !dq.timeframes
    || (t != null && !Array.isArray(obj(t).take_profits)))
    throw new AiError("invalid", "unexpected analysis response (does not match the AnalysisResult schema)");
  return { ...(a as unknown as AnalysisResult), data_quality: { ...dq, snapshot_errors: (dq.snapshot_errors as string[]) ?? [] } as unknown as AnalysisResult["data_quality"], wait_reasons: (a.wait_reasons as string[]) ?? [], limitations: (a.limitations as string[]) ?? [] };
};

export const getHealth = (signal?: AbortSignal) => request("/health", {}, TIMEOUT_MS.health, parseHealth, signal);
export const getAnalysis = (id: string, signal?: AbortSignal) => request(`/analysis/${encodeURIComponent(id)}`, {}, TIMEOUT_MS.get, parseAnalysis, signal);

let inFlight = false;
/** Exactly one POST /analysis. A second call while one is pending is refused locally (no request is sent). No automatic retry: the caller decides, after the user confirms again. */
export async function postAnalysis(): Promise<AnalysisResult> {
  if (inFlight) throw new AiError("duplicate", "an analysis request from this page is already in progress");
  inFlight = true;
  try { return await request("/analysis", { method: "POST" }, TIMEOUT_MS.analysis, parseAnalysis); } finally { inFlight = false; }
}

/** Operator-facing explanation of a failed run. Nothing here retries or changes service configuration. */
export function explainRunError(e: AiError): string {
  switch (e.kind) {
    case "disabled": return "The service refused: analysis is disabled (HTTP 503), so no snapshot was collected and no model was called. Bedrock must be enabled through a separately authorised service configuration or deployment; this app never does that.";
    case "busy": return "Another analysis is already running on the service (HTTP 409). Wait for it to finish; nothing was started by this request.";
    case "rate_limited": return `Rate limited by the service (HTTP 429)${e.retryAfterS ? `: retry after about ${e.retryAfterS}s` : ""}. No automatic retry; run again manually when ready.`;
    case "timeout": return "The browser stopped waiting (timeout). This does NOT mean the analysis stopped: the service may still be running and billing. Outcome UNKNOWN; new runs are blocked until you review it (below).";
    case "unreachable": return `${e.message}. The request may have reached the service, so the outcome is UNKNOWN and new runs are blocked until you review it (below).`;
    case "duplicate": return "A request from this page is already in progress; no second request was sent.";
    case "invalid": return `${e.message}. The response was not shown because it does not match the documented schema.`;
    default: return `${e.message}${e.status ? ` (HTTP ${e.status})` : ""}. The request was not retried.`;
  }
}
