import { renderToStaticMarkup as html } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { MOCK_LONG, MOCK_WAIT_GATED } from "../../lib/ai/fixtures";
import type { AiHealth } from "../../lib/ai/types";
import AnalysisView from "./AnalysisView";
import ConfirmRun, { bedrockState } from "./ConfirmRun";

const H = (state: AiHealth["provider"]["state"]): AiHealth => ({ status: "ok", service: "s", execution_mode: "PAPER", symbol: "BTCUSDT", server_ms: 1, provider: { provider: "bedrock", state, detail: "" } } as AiHealth);

describe("ConfirmRun dialog", () => {
  const out = html(<ConfirmRun health={H("disabled")} onConfirm={vi.fn()} onCancel={vi.fn()} />);
  it("is a modal alertdialog warning about tokens, cost and up to 7 calls", () => {
    expect(out).toContain('role="alertdialog"'); expect(out).toContain('aria-modal="true"');
    expect(out).toContain("up to 7 model calls"); expect(out).toContain("consume tokens and may incur cost"); expect(out).toContain("never retried");
  });
  it("tells the user Bedrock is disabled and must be enabled out-of-band", () => { expect(out).toContain("separately authorised"); });
  it("has an explicit confirm and a cancel", () => { expect(out).toContain("Confirm and run"); expect(out).toContain("Cancel"); });
  it("'configured' maps to enabled; unreachable to unknown (never assumed enabled)", () => { expect(bedrockState(H("configured"))).toBe("enabled"); expect(bedrockState(null)).toBe("unknown"); expect(bedrockState(H("not_configured"))).toBe("not_configured"); });
});

describe("AnalysisView renders the real response, invents nothing", () => {
  it("LONG fixture: ids, status, decision, synthetic provider labelled", () => {
    const out = html(<AnalysisView r={MOCK_LONG} />);
    expect(out).toContain(MOCK_LONG.analysis_run_id); expect(out).toContain(MOCK_LONG.snapshot_id); expect(out).toContain("LONG"); expect(out).toContain("derived");
    expect(out).not.toMatch(/confidence\s*[:=]?\s*\d+\s*%/i);
  });
  it("gated WAIT fixture: shows WAIT + reason, proposal only as withheld/audit-only", () => {
    const out = html(<AnalysisView r={MOCK_WAIT_GATED} />);
    expect(out).toContain("WAIT"); expect(out).toContain("forced to WAIT"); expect(out.toLowerCase()).toContain("withheld");
  });
});
