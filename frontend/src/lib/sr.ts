/** Types + pure list logic for the Liquidity & S/R panel. Scores are computed on the backend from observed data
 *  (see backend/app/core/confluence.py); the UI only sorts/filters/displays them and never invents a value. */
export type ZoneKind = "S" | "R" | "L" | "M";
export const KIND_LABEL: Record<ZoneKind, string> = { S: "Potential Support", R: "Potential Resistance", L: "Liquidity Cluster", M: "Mixed / Neutral" };
export const SRC = ["book", "trades", "liq", "history", "profile"] as const;
export type Src = (typeof SRC)[number];
export const SRC_LABEL: Record<Src, string> = { book: "Order book", trades: "Large trades", liq: "Liquidations (observed)", history: "Price history", profile: "Volume profile" };

export interface Comp { available: boolean; score: number | null; weight: number; eff_weight: number; contrib: number }
export interface Zone {
  id: string; lo: number; hi: number; center: number; kind: ZoneKind; label: string; bias: number; score: number; coverage: number;
  strength: "weak" | "moderate" | "strong"; dist_pct: number; flagged_by: Src[]; components: Record<Src, Comp>;
  created_ms: number; updated_ms: number; invalidated_ms: number | null; status: "intact" | "invalidated"; prev_kind: ZoneKind | null;
  evidence: {
    book: { bid_usd: number; ask_usd: number; total_usd: number; rel_size: number; persist_ms: number; added_usd: number; removed_usd: number; stacks: number; pulls: number } | null;
    trades: { buy_usd: number; sell_usd: number; net_delta_usd: number; n: number; repeated: boolean; reaction_bps: number | null; reaction_n: number } | null;
    liq: { long_usd: number; short_usd: number; total_usd: number; n: number; n_clusters: number; price_lo: number | null; price_hi: number | null; first_ms: number | null; last_ms: number | null; center: number | null } | null;
    history: { touches: number; swing_highs: number; swing_lows: number; rejections: number; retests: number; consolidations: number; last_touch_ms: number | null } | null;
    profile: { volume: number; peak_window_volume: number; share_of_total: number; coverage_ms: number } | null;
  };
}
export interface ZoneMsg {
  symbol: string; ts: number; price: number; bin_w: number; weights: Record<Src, number>;
  sources: Record<Src, { available: boolean; reason: string }>; zones: Zone[];
  walls: { side: "bid" | "ask"; lo: number; hi: number; usd: number; persist_ms: number }[];
  trades: { ts: number; price: number; usd: number; side: "buy" | "sell" }[]; liq_note: string;
}

export type SrSort = "score" | "near" | "liquidity" | "reaction";
export type SrFilter = "all" | "support" | "resistance";
export const liquidityOf = (z: Zone): number => (z.evidence.book?.total_usd ?? 0) + (z.evidence.trades ? z.evidence.trades.buy_usd + z.evidence.trades.sell_usd : 0);
export const reactionOf = (z: Zone): number => (z.evidence.history ? z.evidence.history.touches + z.evidence.history.retests : 0);

/** Support-only/Resistance-only match the classification (Liquidity/Mixed zones appear under "all"). Ties: higher score, then nearer. */
export function listZones(zones: Zone[], sort: SrSort, filter: SrFilter): Zone[] {
  const keep = zones.filter((z) => filter === "all" || (filter === "support" ? z.kind === "S" : z.kind === "R"));
  const key: Record<SrSort, (z: Zone) => number> = { score: (z) => -z.score, near: (z) => Math.abs(z.dist_pct), liquidity: (z) => -liquidityOf(z), reaction: (z) => -reactionOf(z) };
  return keep.sort((a, b) => key[sort](a) - key[sort](b) || b.score - a.score || Math.abs(a.dist_pct) - Math.abs(b.dist_pct));
}
export const topSources = (z: Zone): Src[] => SRC.filter((s) => z.components[s].available && z.components[s].contrib > 0).sort((a, b) => z.components[b].contrib - z.components[a].contrib).slice(0, 3);

const usd = (x: number) => (x >= 1e6 ? `$${(x / 1e6).toFixed(2)}M` : x >= 1e3 ? `$${(x / 1e3).toFixed(1)}K` : `$${x.toFixed(0)}`);
const hms = (ms: number) => new Date(ms).toISOString().slice(11, 19) + "Z";
const dur = (ms: number) => (ms >= 60e3 ? `${Math.round(ms / 60e3)}m` : `${Math.round(ms / 1e3)}s`);

/** Full evidence trail of a zone as text (used by chart popup and panel). Observed / derived / heuristic are labelled. */
export function zoneLines(z: Zone, sources: ZoneMsg["sources"] | undefined, prec: number): string[] {
  const c = z.components, e = z.evidence, L: string[] = [];
  L.push(`${z.label} · ${z.strength.toUpperCase()} · confluence ${z.score.toFixed(1)}/100 (data coverage ${(z.coverage * 100).toFixed(0)}%)`);
  L.push(`range ${z.lo.toFixed(prec)} – ${z.hi.toFixed(prec)} · ${z.dist_pct > 0 ? "+" : ""}${z.dist_pct.toFixed(2)}% from price${z.prev_kind ? ` · was ${KIND_LABEL[z.prev_kind]}` : ""}`);
  L.push("score = Σ(renormalised weight × component score) over AVAILABLE sources [derived]:");
  for (const s of SRC) {
    const k = c[s];
    L.push(k.available ? `  ${SRC_LABEL[s]}: ${k.score!.toFixed(0)} × ${(k.eff_weight * 100).toFixed(0)}% = ${k.contrib.toFixed(1)}` : `  ${SRC_LABEL[s]}: n/a — excluded (${sources?.[s]?.reason ?? "unavailable"})`);
  }
  if (e.book) L.push(`book [observed L2, resting]: bid ${usd(e.book.bid_usd)} · ask ${usd(e.book.ask_usd)} · ${e.book.rel_size.toFixed(1)}× median level · persisted ${dur(e.book.persist_ms)} · +${usd(e.book.added_usd)}/-${usd(e.book.removed_usd)} (${e.book.stacks} stack, ${e.book.pulls} pull, 10m)`);
  if (e.trades) L.push(`large trades [observed aggTrades, executed]: buy ${usd(e.trades.buy_usd)} · sell ${usd(e.trades.sell_usd)} · Δ ${usd(e.trades.net_delta_usd)} · ${e.trades.n} execs${e.trades.reaction_bps === null ? " · reaction n/a yet" : ` · reaction ${e.trades.reaction_bps.toFixed(1)}bps/60s (n=${e.trades.reaction_n})`}`);
  if (e.liq) L.push(`liquidations [observed forceOrder, incomplete]: LONG ${usd(e.liq.long_usd)} · SHORT ${usd(e.liq.short_usd)} · ${e.liq.n} events${e.liq.last_ms ? ` · last ${hms(e.liq.last_ms)}` : ""}`);
  if (e.history) L.push(`history [closed candles]: ${e.history.touches} touches · ${e.history.swing_highs} swing H / ${e.history.swing_lows} swing L · ${e.history.rejections} rejections · ${e.history.retests} retests`);
  if (e.profile) L.push(`volume profile [executed volume held]: ${(e.profile.share_of_total * 100).toFixed(1)}% of window volume · coverage ${dur(e.profile.coverage_ms)}`);
  L.push(`created ${hms(z.created_ms)} · updated ${hms(z.updated_ms)} · ${z.status === "intact" ? "intact" : `invalidated ${z.invalidated_ms ? hms(z.invalidated_ms) : ""} (price crossed through)`}`);
  L.push("heuristic potential level — not guaranteed support/resistance");
  return L;
}

/** Chart display filter: nearest `nS` support + `nR` resistance zones (by distance) above `minScore`; liquidity/mixed zones only need the score.
 *  The selected zone is always kept so an open inspector never loses its shape. Display-only: the backend still computes every zone. */
export function displayZones(zones: Zone[], nS: number, nR: number, minScore: number, keepId: string | null = null): Zone[] {
  const ok = (z: Zone) => z.score >= minScore || z.id === keepId, near = (a: Zone, b: Zone) => Math.abs(a.dist_pct) - Math.abs(b.dist_pct);
  const pick = (kind: ZoneKind, n: number) => zones.filter((z) => z.kind === kind && ok(z)).sort(near).slice(0, n);
  const keep = new Set([...pick("S", nS), ...pick("R", nR)].map((z) => z.id));
  return zones.filter((z) => keep.has(z.id) || ((z.kind === "L" || z.kind === "M") && ok(z)) || z.id === keepId);
}
