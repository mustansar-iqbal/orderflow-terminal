import { useEffect, useState } from "react";
import { useStore } from "../store";
import { getS } from "./settings/store";

export type FeedStatus = "LIVE" | "CONNECTING" | "RECONNECTING" | "STALE DATA" | "DISCONNECTED" | "ERROR";

export const useNow = (ms = 500) => {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const i = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(i); }, [ms]);
  return now;
};

/** LIVE only if: socket open, snapshot loaded, Binance upstream connected, and a fresh market event
 *  for the selected symbol arrived recently. A successful handshake alone never yields LIVE. */
export function useFeedStatus(): { status: FeedStatus; ageMs: number | null; detail: string } {
  const { ws, snapshotReady, status, statusAt, wsError } = useStore();
  const now = useNow();
  if (ws === "closed") return { status: "DISCONNECTED", ageMs: null, detail: "backend socket closed" };
  if (ws !== "open") return { status: ws === "connecting" ? "CONNECTING" : "RECONNECTING", ageMs: null, detail: "backend socket not open" };
  if (!status || !snapshotReady) return { status: wsError ? "ERROR" : "CONNECTING", ageMs: null, detail: wsError || "waiting for snapshot" };
  if (now - statusAt > 4000) return { status: "STALE DATA", ageMs: now - statusAt, detail: "no heartbeat from backend" };
  const up = status.metrics.upstream_connected;
  if (!up.market || !up.public) return { status: "RECONNECTING", ageMs: null, detail: "Binance upstream down" };
  const ageMs = status.last_event_ms ? status.sent_ms - status.last_event_ms + (now - statusAt) : null;
  if (ageMs === null || ageMs > getS<number>("diag.staleMs")) return { status: "STALE DATA", ageMs, detail: "no fresh market events" };
  return { status: "LIVE", ageMs, detail: "fresh events arriving" };
}
