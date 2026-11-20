import type { LargeTrade } from "../store";

/**
 * LIVE-ONLY large-trade feed. An event is admitted only if it is an executed aggTrade whose exchange id is above `floorId`
 * (the newest aggTrade id the client had seen at the moment of activation / resume / reconnect recovery).
 * aggIds are monotonic per symbol, so "id > floorId" is "executed after activation" without trusting the client clock.
 * History (snapshot cache, REST recovery, pause gaps) can therefore never enter the feed, whatever order it arrives in.
 */
export interface LtNotice { ts: number; text: string }
export interface LtFeed {
  symbol: string;
  /** null = not armed yet (waiting for the first snapshot that tells us where "now" is). Nothing is admitted while null. */
  floorId: number | null;
  /** wall-clock time of activation, display only */
  since: number;
  paused: boolean;
  /** qualifying trades seen while paused (not recorded, never backfilled) */
  skipped: number;
  /** ascending by (ts, id); the UI shows it newest-first */
  items: LargeTrade[];
  seen: Set<number>;
  notices: LtNotice[];
}
export interface LtCfg { max: number; retentionMs: number }

const SEEN_MAX = 5000, NOTICE_MAX = 6;
const hms = (ms: number) => new Date(ms).toISOString().slice(11, 19);

export const ltNew = (symbol: string, now: number): LtFeed => ({ symbol, floorId: null, since: now, paused: false, skipped: 0, items: [], seen: new Set(), notices: [] });

const note = (f: LtFeed, now: number, text: string): LtNotice[] => [...f.notices, { ts: now, text }].slice(-NOTICE_MAX);

/** Arm / re-arm at `aggId` (newest id seen right now). Never lowers the floor. `why` adds a visible notice. */
export function ltRearm(f: LtFeed, aggId: number, now: number, why?: string): LtFeed {
  return { ...f, floorId: Math.max(f.floorId ?? 0, aggId), since: now, notices: why ? note(f, now, why) : f.notices };
}

export function ltIngest(f: LtFeed, evs: LargeTrade[], cfg: LtCfg): LtFeed {
  if (f.floorId === null || !evs.length) return f;
  if (f.paused) return { ...f, skipped: f.skipped + evs.filter((e) => e.kind === "executed" && e.id > f.floorId!).length };
  const seen = new Set(f.seen), add: LargeTrade[] = [];
  for (const e of evs) {
    if (e.kind !== "executed" || e.id <= f.floorId || seen.has(e.id)) continue; // inferred / historical / duplicate
    seen.add(e.id); add.push(e);
  }
  if (!add.length) return f;
  while (seen.size > SEEN_MAX) seen.delete(seen.values().next().value as number);
  return { ...f, seen, items: [...f.items, ...add].sort((a, b) => a.ts - b.ts || a.id - b.id).slice(-Math.max(cfg.max, 1)) };
}

export const ltPause = (f: LtFeed): LtFeed => ({ ...f, paused: true });

/** Resume = fresh activation from "now": anything executed while paused stays missing (and is reported, not backfilled). */
export function ltResume(f: LtFeed, aggId: number, now: number): LtFeed {
  const r = ltRearm({ ...f, paused: false, skipped: 0 }, aggId, now, `Resumed live at ${hms(now)}${f.skipped ? ` · ${f.skipped} large trade${f.skipped > 1 ? "s" : ""} during the pause were not recorded` : ""}`);
  return r;
}

/** Clear removes what is shown only; ids stay in `seen`/below the floor so cleared trades can never come back. */
export const ltClear = (f: LtFeed): LtFeed => ({ ...f, items: [] });

/** Newest first, bounded by retention and max visible. */
export function ltVisible(f: LtFeed, now: number, cfg: LtCfg): LargeTrade[] {
  const keep = cfg.retentionMs > 0 ? f.items.filter((x) => x.ts >= now - cfg.retentionMs) : f.items;
  return keep.slice(-Math.max(cfg.max, 1)).reverse();
}
