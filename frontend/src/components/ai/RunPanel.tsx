import { useEffect, useState } from "react";
import { explainRunError } from "../../lib/ai/client";
import { useAi } from "../../lib/ai/store";
import { useNow } from "../../lib/feedStatus";
import { Link } from "../../lib/router";
import { btn, btnPrimary, Notice, utc } from "../ui";
import ConfirmRun, { bedrockState } from "./ConfirmRun";

/** The only place that can start an analysis. Button -> confirmation dialog -> exactly one POST. Disabled while a request is pending. */
export default function RunPanel() {
  const { health, healthChecked, running, runStartedAt, runError, pending, run, releasePending } = useAi();
  const [sure, setSure] = useState(false);
  const [ask, setAsk] = useState(false);
  const now = useNow(1000);
  const st = bedrockState(health);
  useEffect(() => { if (running) setAsk(false); }, [running]);
  const unknown = pending?.state === "unknown";
  const blocked = unknown ? "Blocked: the outcome of the previous analysis request is UNKNOWN (see below)." : pending && !running ? "Blocked: an analysis request is open in another browser tab." : !healthChecked ? "Checking the AI service…" : !health ? "AI service unreachable: cannot run." : st === "disabled" ? "Bedrock is disabled on the service: a run would be refused (503) and make no model call." : st === "not_configured" ? "Bedrock settings are incomplete on the service." : null;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <button className={btnPrimary} disabled={running || !!blocked} aria-describedby="run-hint" onClick={() => setAsk(true)}>{running ? "Analysis in progress…" : "Run Analysis"}</button>
        <span id="run-hint" className="text-xs text-slate-400">{running ? `POST /analysis sent ${Math.round((now - runStartedAt) / 1000)}s ago. The service reports no intermediate progress, so none is shown; the workflow appears when the result arrives (up to ~5 min).` : blocked ?? "Costs Bedrock tokens: up to 7 model calls. Asks for confirmation first."}</span>
      </div>
      {unknown && pending && (
        <Notice tone="bad">
          <b>UNKNOWN / POSSIBLY STILL RUNNING.</b> A POST /analysis sent at {utc(pending.startedAt)} has no visible outcome ({pending.reason || "connection lost"}). Losing the browser request does <b>not</b> stop the service: it may still be executing and billing Bedrock. The service allows one run at a time but has no endpoint that reports whether one is active, so this page cannot tell, and sending another POST could start a second paid run. <b>New analyses are blocked.</b>
          <ul className="list-disc pl-4 mt-1">
            <li>The run id exists only in the POST response this browser never received; the service does not return it anywhere else or list runs, so the result cannot be looked up. If you obtained an id some other way, fetch it in <Link to="/history" className="text-accent">Analysis History</Link> (GET /analysis/{"{id}"}, read-only; results live in service memory only).</li>
            <li>Otherwise wait for the service to finish: about 4 minutes after the request started with default settings, plus snapshot collection and up to one Bedrock timeout (a model call can still bill after the service has freed its run lock), longer if timeouts were raised.</li>
            <li>Then release the block yourself. If the earlier run still holds the service lock, a new request is answered HTTP 409 and does nothing (and the service refuses a new run for its minimum interval, 60 s by default, after any run: HTTP 429); if it already finished, a new run is simply a new paid run that you start on purpose (it still needs the confirmation dialog).</li>
          </ul>
          <label className="flex items-center gap-2 mt-2"><input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} /> I understand the earlier run may have been executed and billed.</label>
          <button className={`${btn} mt-2`} disabled={!sure} onClick={() => { setSure(false); releasePending(); }}>Release block (I have checked)</button>
        </Notice>)}
      {runError && !unknown && <Notice tone="bad">{explainRunError(runError)}</Notice>}
      {ask && !running && <ConfirmRun health={health} onCancel={() => setAsk(false)} onConfirm={() => { setAsk(false); void run(); }} />}
    </div>
  );
}
