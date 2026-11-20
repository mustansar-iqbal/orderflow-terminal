/** Run manifest: everything needed to reproduce a backtest bit-for-bit. `runId` = SHA-256 of the canonical JSON of the deterministic fields,
 *  so the same code + data + parameters always yield the same id; wall-clock `executedAt` is recorded but excluded from the id. */
import { INDICATOR_META, type P } from "../indicators/meta";

export interface CostModel { takerFeeBps: number; makerFeeBps: number; slippageBps: number; /** perp funding, applied per 8h interval; "none" must be an explicit choice */ funding: "none" | { source: string; ratePer8hBps?: number } }
export interface ManifestInput {
  git: { commit: string; dirty: boolean };
  strategy: { id: string; version: string; params: Record<string, number | string | boolean> };
  datasets: { id: string; sha256: string }[];
  indicators: { id: string; params: P }[];
  warmupBars: number;
  costs: CostModel;
  /** simulated range (ms, end exclusive), excluding warm-up */
  startTime: number; endTime: number;
}
export interface RunManifest extends Omit<ManifestInput, "indicators"> { schema: 1; indicators: { id: string; version: string; params: P }[] }

/** JSON with sorted keys so equal content always serialises identically. */
export const canonical = (v: unknown): string =>
  Array.isArray(v) ? `[${v.map(canonical).join(",")}]` : v && typeof v === "object"
    ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}` : JSON.stringify(v);

export const sha256Hex = async (s: string): Promise<string> =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, "0")).join("");

/** Throws on any missing/invalid reproducibility field: a run that cannot be reproduced must not be recorded. */
export async function buildManifest(i: ManifestInput, executedAt: number): Promise<{ manifest: RunManifest; runId: string; executedAt: number }> {
  const need = (ok: boolean, msg: string) => { if (!ok) throw new Error(`manifest: ${msg}`); };
  need(/^[0-9a-f]{40}$/.test(i.git.commit), "git commit must be a full 40-char hash");
  need(!!i.strategy.id && !!i.strategy.version, "strategy id and version are required");
  need(i.datasets.length > 0 && i.datasets.every((d) => !!d.id && /^[0-9a-f]{64}$/.test(d.sha256)), "every dataset needs an id and a SHA-256");
  need(i.indicators.every((x) => !!INDICATOR_META[x.id]), "unknown indicator in manifest");
  need(Number.isInteger(i.warmupBars) && i.warmupBars >= 0, "warmupBars must be a non-negative integer");
  const c = i.costs; need([c.takerFeeBps, c.makerFeeBps, c.slippageBps].every((x) => Number.isFinite(x) && x >= 0), "fee/slippage assumptions must be finite and >= 0");
  need(Number.isFinite(i.startTime) && i.endTime > i.startTime, "invalid start/end");
  const manifest: RunManifest = { ...i, schema: 1, indicators: i.indicators.map((x) => ({ ...x, version: INDICATOR_META[x.id].version })) };
  return { manifest, runId: await sha256Hex(canonical(manifest)), executedAt };
}
