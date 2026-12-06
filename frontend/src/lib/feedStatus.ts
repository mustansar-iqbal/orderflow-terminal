import { useEffect, useState } from "react";
import { useStore, type MarketData } from "../store";
import { getS } from "./settings/store";

export type FeedStatus = "LIVE" | "CONNECTING" | "RECONNECTING" | "STALE DATA" | "DISCONNECTED" | "ERROR";

export const useNow = (ms = 500) => {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const i = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(i); }, [ms]);
  return now;
};

/** LIVE only if: socket open, the symbol's live feed loaded (independent of the chart timeframe's history), Binance upstream connected, and a fresh market event
 *  for the selected symbol arrived recently. A successful handshake alone never yields LIVE. */
export function useFeedStatus(): { status: FeedStatus; ageMs: number | null; detail: string } {
  const { ws, feedReady, status, statusAt, wsError } = useStore();
  const now = useNow();
  if (ws === "closed") return { status: "DISCONNECTED", ageMs: null, detail: "backend socket closed" };
  if (ws !== "open") return { status: ws === "connecting" ? "CONNECTING" : "RECONNECTING", ageMs: null, detail: "backend socket not open" };
  if (!status || !feedReady) return { status: wsError ? "ERROR" : "CONNECTING", ageMs: null, detail: wsError || "waiting for snapshot" };
  if (now - statusAt > 4000) return { status: "STALE DATA", ageMs: now - statusAt, detail: "no heartbeat from backend" };
  const up = status.metrics.upstream_connected;
  if (!up.market || !up.public) return { status: "RECONNECTING", ageMs: null, detail: "Binance upstream down" };
  const ageMs = status.last_event_ms ? status.sent_ms - status.last_event_ms + (now - statusAt) : null;
  if (ageMs === null || ageMs > getS<number>("diag.staleMs")) return { status: "STALE DATA", ageMs, detail: "no fresh market events" };
  return { status: "LIVE", ageMs, detail: "fresh events arriving" };
}

/** Overall market-data view. `FeedStatus` (WebSocket freshness) can read LIVE while Binance REST is failing, so LIVE alone never means "all healthy".
 *  Pure: the badge shows DEGRADED only when the live feed is otherwise LIVE (any WS problem keeps its own, more severe label). */
export function marketDataView(feed: FeedStatus, md: MarketData | undefined) {
  const degraded = feed === "LIVE" && md?.status === "DEGRADED";
  const err = md?.rest.last_error;
  const rest = md?.rest.status ?? "unknown";
  const staleWs = md?.websocket.status === "stale";
  return {
    degraded, rest, badge: degraded ? "DEGRADED" : feed,
    /** backend's WebSocket verdict when reported (a connected-but-stale feed is not "up"); legacy backends: undefined -> caller falls back to upstream_connected */
    wsOk: md ? md.websocket.status === "connected" : undefined,
    restLabel: rest === "unavailable" ? `REST ${err?.upstream_status ?? err?.classification ?? "error"}` : rest === "ok" ? "REST" : "REST ?",
    warning: !degraded ? "" : staleWs ? "⚠ WebSocket connected · market events stale" : "⚠ live trades/price OK · book/history unavailable",
    note: !degraded ? "" : staleWs ? `WebSocket is connected but market events are stale: ${md!.reasons.join("; ")}`
      : `Live trades and prices may still be arriving, but order book / history / backfill are unavailable or incomplete: ${md!.reasons.join("; ") || "REST failing"}`,
  };
}
