import { useStore } from "../store";
import { useFeedStatus, useNow } from "./feedStatus";
import { getS } from "./settings/store";

export type PriceSource = "last" | "mark" | "mid";
export type PriceState = "LIVE" | "STALE" | "DISCONNECTED" | "UNAVAILABLE";

/** Decimals implied by the exchange tick size (0.1 -> 1). BTCUSDT's `pricePrecision` is 2 while its tick is 0.1, so precision alone would invent a digit. */
export const tickDecimals = (tick: number): number => {
  for (let d = 0; d < 10; d++) if (Math.abs(Math.round(tick * 10 ** d) - tick * 10 ** d) < 1e-9) return d;
  return 8;
};

/** Divergence between last trade and mid beyond this is flagged: one of the two feeds is wrong or stale. */
export const DIVERGE_BPS = 25;

export interface PriceView {
  source: PriceSource; label: string; value: number | null; state: PriceState; detail: string;
  decimals: number; tradeAgeMs: number | null; bid: number | null; ask: number | null; mid: number | null;
  mark: number | null; index: number | null; midDiffBps: number | null;
}

/**
 * The one place the terminal decides which price to show and whether it may be called live.
 * `last` = last executed aggTrade (default). `mark` / `mid` only when the user selects them. Nothing is averaged or derived across feeds
 * except `mid`, which is (best bid + best ask) / 2 of the same bookTicker message.
 */
export function usePriceView(): PriceView {
  const { lastPrice, lastTradeTs, status, symbols, symbol, mark } = useStore();
  const feed = useFeedStatus();
  const now = useNow(500);
  const source = (getS<string>("price.source") || "last") as PriceSource;
  const p = status?.price;
  const bbo = p?.bbo ?? null, mk = p?.mark ?? mark ?? null;
  const mid = bbo ? (bbo.bid + bbo.ask) / 2 : null;
  const decimals = tickDecimals(symbols.find((s) => s.symbol === symbol)?.tick_size ?? p?.tick ?? 0.1);
  const value = source === "mark" ? mk?.mark ?? null : source === "mid" ? mid : lastPrice;
  const tradeAgeMs = lastTradeTs ? now - lastTradeTs : null; // exchange trade time vs local clock
  let state: PriceState = "LIVE", detail = "fresh exchange events";
  if (value === null) { state = feed.status === "LIVE" ? "UNAVAILABLE" : "DISCONNECTED"; detail = feed.detail; }
  else if (feed.status === "DISCONNECTED" || feed.status === "CONNECTING" || feed.status === "RECONNECTING" || feed.status === "ERROR") { state = "DISCONNECTED"; detail = `${feed.detail}; last known value kept as stale`; }
  else if (feed.status !== "LIVE") { state = "STALE"; detail = feed.detail; }
  const midDiffBps = lastPrice !== null && mid ? ((lastPrice - mid) / mid) * 1e4 : null;
  if (state === "LIVE" && midDiffBps !== null && Math.abs(midDiffBps) > DIVERGE_BPS) detail = `last vs mid differ by ${midDiffBps.toFixed(1)} bps`;
  return { source, label: source === "mark" ? "MARK" : source === "mid" ? "MID" : "LAST", value, state, detail, decimals, tradeAgeMs, bid: bbo?.bid ?? null, ask: bbo?.ask ?? null, mid, mark: mk?.mark ?? null, index: mk?.index ?? null, midDiffBps };
}
