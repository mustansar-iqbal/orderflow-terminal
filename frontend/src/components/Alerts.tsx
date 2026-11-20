import { useEffect, useRef, useState } from "react";
import { KIND_LABEL } from "../lib/orderflow";
import { getS } from "../lib/settings/store";
import { useFlowSignals } from "../lib/useFlow";
import { useStore } from "../store";

const TTL_MS = 8000;
function beep() {
  try { const a = new AudioContext(), o = a.createOscillator(); o.connect(a.destination); o.frequency.value = 880; o.start(); o.stop(a.currentTime + 0.15); o.onended = () => void a.close(); }
  catch (e) { console.warn("alert beep unavailable", e); }
}

/** Toast + optional beep for NEW confirmed flow signals and large observed liquidations. Anything already present when a symbol/timeframe loads
 *  is marked seen first, so opening the app never fires a burst of historical alerts. */
export default function Alerts() {
  const sigs = useFlowSignals(), liqs = useStore((s) => s.liqs), symbol = useStore((s) => s.symbol), interval = useStore((s) => s.interval);
  const [toasts, setToasts] = useState<{ id: number; text: string }[]>([]);
  const seen = useRef({ scope: "", ids: new Set<string>() }), seenLiq = useRef({ scope: "", ids: new Set<string>() }), n = useRef(0);
  const notify = (text: string) => {
    const kinds = getS<string[]>("alert.kinds"), id = ++n.current;
    if (kinds.includes("toast")) { setToasts((t) => [...t.slice(-4), { id, text }]); setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), TTL_MS); }
    if (kinds.includes("sound")) beep();
  };
  useEffect(() => {
    const scope = `${symbol}|${interval}`, fresh = seen.current.scope !== scope, ids = fresh ? new Set<string>() : seen.current.ids;
    for (const s of sigs) {
      if (s.status !== "confirmed") continue;
      const id = `${s.kind}|${s.t}`;
      if (!ids.has(id)) { ids.add(id); if (!fresh && getS<boolean>("abs.alert")) notify(`${symbol} ${interval}: ${KIND_LABEL[s.kind]} @ ${s.price} (confirmed)`); }
    }
    seen.current = { scope, ids };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sigs, symbol, interval]);
  useEffect(() => {
    const th = getS<number>("liq.alertUsd"), fresh = seenLiq.current.scope !== symbol, ids = fresh ? new Set<string>() : seenLiq.current.ids;
    for (const l of liqs) {
      if (l.symbol !== symbol || ids.has(l.id)) continue;
      ids.add(l.id);
      if (!fresh && th > 0 && l.usd >= th) notify(`${symbol} observed ${l.side} liquidation $${(l.usd / 1e3).toFixed(0)}K @ ${l.price}`);
    }
    seenLiq.current = { scope: symbol, ids };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liqs, symbol]);
  return <div className="fixed bottom-10 right-4 z-[60] space-y-1 pointer-events-none">{toasts.map((t) => <div key={t.id} role="status" className="bg-panel border border-accent text-slate-100 text-xs rounded px-3 py-1.5 shadow-xl">{t.text}</div>)}</div>;
}
