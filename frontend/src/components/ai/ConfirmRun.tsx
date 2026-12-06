import { useEffect, useRef } from "react";
import type { AiHealth } from "../../lib/ai/types";
import { btn, btnPrimary } from "../ui";

/** Whether the service reports analysis as possible. `configured` is only emitted when the service has Bedrock enabled, but AWS access is never verified. */
export const bedrockState = (h: AiHealth | null): "unknown" | "disabled" | "not_configured" | "enabled" => (!h ? "unknown" : h.provider.state === "configured" ? "enabled" : h.provider.state);

/** Accessible modal: focus moves to Cancel (safe default), Escape cancels, Tab stays inside. The confirm button is the only way to send POST /analysis. */
export default function ConfirmRun({ health, onConfirm, onCancel }: { health: AiHealth | null; onConfirm: () => void; onCancel: () => void }) {
  const box = useRef<HTMLDivElement>(null), cancel = useRef<HTMLButtonElement>(null), onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel; // parent re-renders every second: keep the effect (focus + listener) mounted once
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    cancel.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancelRef.current();
      if (e.key === "Tab") { const f = box.current?.querySelectorAll<HTMLElement>("button:not([disabled])"); if (!f?.length) return; const a = f[0], z = f[f.length - 1];
        if (e.shiftKey && document.activeElement === a) { e.preventDefault(); z.focus(); } else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus(); } }
    };
    addEventListener("keydown", key);
    return () => { removeEventListener("keydown", key); prev?.focus(); };
  }, []);
  const st = bedrockState(health);
  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <div ref={box} role="alertdialog" aria-modal="true" aria-labelledby="run-title" aria-describedby="run-desc" className="bg-panel border border-amber-500 rounded max-w-lg w-full p-4 flex flex-col gap-3">
        <h2 id="run-title" className="text-base font-semibold text-slate-100">Run a real AI analysis?</h2>
        <div id="run-desc" className="text-xs text-slate-300 flex flex-col gap-2">
          <p>This sends <b>one</b> <span className="mono">POST /analysis</span> to the AI service. The service collects a fresh live snapshot and calls <b>Amazon Bedrock</b>: <b className="text-amber-300">up to 7 model calls</b> (4 analysts, bull, bear, trader), which <b className="text-amber-300">consume tokens and may incur cost</b>.</p>
          <p>Provider: <b>{health?.provider.provider ?? "unknown"}</b> · state: <b>{health?.provider.state ?? "service unreachable"}</b> · model: <b>not exposed by /health</b> (shown in the result after the run). Execution mode: <b>{health?.execution_mode ?? "—"}</b> (opinion only; no order is ever placed).</p>
          {st !== "enabled" && <p className="text-amber-300">The service reports Bedrock as <b>{st}</b>. If analysis is disabled the service answers 503 and makes no model call. Enabling Bedrock needs a separately authorised service configuration; this page never changes it.</p>}
          <p>The request is sent once and is never retried automatically. The service rate-limits runs (HTTP 429) and allows one at a time (HTTP 409).</p>
        </div>
        <div className="flex justify-end gap-2"><button ref={cancel} className={btn} onClick={onCancel}>Cancel</button><button className={btnPrimary} onClick={onConfirm}>Confirm and run (may incur cost)</button></div>
      </div>
    </div>
  );
}
