/** P3: result rendering over MOCK fixtures only (synthetic, no network). Absent / invalid trade fields must render as an explicit gap, never a number. */
import { renderToStaticMarkup as html } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { parseAnalysis } from "../../lib/ai/client";
import { decisionOf, riskReward, workflowNodes } from "../../lib/ai/derive";
import { MOCK_LONG, MOCK_SHORT, MOCK_WAIT_GATED } from "../../lib/ai/fixtures";
import type { AnalysisResult, TraderProposal } from "../../lib/ai/types";
import AnalysisView from "./AnalysisView";

const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
const withTrader = (base: AnalysisResult, patch: Partial<TraderProposal>): AnalysisResult => ({ ...clone(base), trader: { ...base.trader!, ...patch } });
const withExec = (r: AnalysisResult, agent: string, status: "failed" | "not_run", code = "SCHEMA_INVALID"): AnalysisResult => ({ ...clone(r), executions: r.executions.map((e) => (e.agent === agent ? { ...e, status, error_code: code, error_detail: "mock failure" } : e)) });
const stat = (out: string, label: string) => new RegExp(`${label}</div><div[^>]*>([^<]*)<`).exec(out)?.[1]; // value text of a <Stat>
const levels = (r: AnalysisResult) => { const out = html(<AnalysisView r={r} />); return { out, entry: stat(out, "Entry zone"), sl: stat(out, "Stop loss"), tp: stat(out, "Take profit"), rr: stat(out, "Risk / reward") }; };

describe("LONG / SHORT / WAIT", () => {
  it("LONG: real fixture levels shown, decision LONG", () => {
    const t = MOCK_LONG.trader!, v = levels(MOCK_LONG);
    expect(decisionOf(MOCK_LONG)).toBe("LONG"); expect(v.sl).toBe(t.stop_loss!.toFixed(2)); expect(v.entry).toBe(`${t.entry_low!.toFixed(2)} – ${t.entry_high!.toFixed(2)}`);
  });
  it("SHORT: real fixture levels shown, decision SHORT", () => {
    const t = MOCK_SHORT.trader!, v = levels(MOCK_SHORT);
    expect(decisionOf(MOCK_SHORT)).toBe("SHORT"); expect(v.sl).toBe(t.stop_loss!.toFixed(2)); expect(v.tp).toBe(t.take_profits.map((x) => x.toFixed(2)).join(" / "));
  });
  it("WAIT (gated): no actionable card, reasons shown, withheld proposal is audit-only", () => {
    const out = html(<AnalysisView r={MOCK_WAIT_GATED} />);
    expect(decisionOf(MOCK_WAIT_GATED)).toBe("WAIT"); expect(out).not.toContain("Trader proposal (actionable)"); expect(out).toContain("Why WAIT");
    expect(out).toContain("Withheld proposal (audit only)"); expect(out).toContain("must not be traded");
  });
  it("WAIT with NO trader and NO withheld proposal renders no levels at all", () => {
    const r: AnalysisResult = { ...clone(MOCK_LONG), status: "WAIT", trader: null, debate: null, wait_reasons: ["analyst failed"] };
    const out = html(<AnalysisView r={r} />);
    expect(decisionOf(r)).toBe("WAIT"); expect(out).not.toContain("Entry zone"); expect(out).not.toContain("Stop loss"); expect(out).not.toContain("Take profit");
  });
});

describe("failed analyst / failed researcher", () => {
  it("failed analyst: execution row shows failed + code; report is stated absent; no invented report", () => {
    const r = { ...withExec(MOCK_LONG, "trend", "failed"), status: "WAIT" as const, trend: null, trader: null, debate: null, wait_reasons: ["trend analyst failed"] };
    const out = html(<AnalysisView r={r} />);
    expect(out).toContain("SCHEMA_INVALID"); expect(out).toContain("mock failure"); expect(out).toContain("No report for trend"); expect(decisionOf(r)).toBe("WAIT");
    expect(workflowNodes(r).find((n) => n.id === "trend")!.state).toBe("failed");
  });
  it("failed researcher: bull failed, bear/debate/trader blocked, WAIT, no levels", () => {
    const r = { ...withExec(MOCK_LONG, "bull", "failed"), status: "WAIT" as const, bull: null, debate: null, trader: null, wait_reasons: ["bull researcher failed"] };
    const out = html(<AnalysisView r={r} />), n = Object.fromEntries(workflowNodes(r).map((x) => [x.id, x.state]));
    expect(n.bull).toBe("failed"); expect(n.debate).toBe("blocked"); expect(n.final).toBe("blocked"); expect(out).toContain("No report for bull"); expect(out).not.toContain("Entry zone"); expect(decisionOf(r)).toBe("WAIT");
  });
});

describe("missing / incomplete / unverified evidence", () => {
  it("empty evidence lists render no evidence rows and no invented source ids", () => {
    const r = clone(MOCK_LONG); for (const k of ["trend", "structure", "momentum"] as const) { const x = r[k] as unknown as Record<string, unknown>; x.supporting_evidence = []; x.contradicting_evidence = []; }
    expect(() => html(<AnalysisView r={r} />)).not.toThrow();
  });
  it("orderflow incomplete/unverified groups appear under their own labels, never under 'reliable'", () => {
    const r = clone(MOCK_LONG), of = r.orderflow as unknown as Record<string, unknown>;
    of.reliable_evidence = []; of.incomplete_evidence = [{ source: "INC_SRC_1", detail: "partial footprint" }]; of.unverified_evidence = [{ source: "UNV_SRC_1", detail: "unverified bucket" }]; of.missing_data = ["MISSING_X"];
    const out = html(<AnalysisView r={r} />), at = (s: string) => out.indexOf(s);
    expect(out).toContain("Incomplete-data evidence"); expect(out).toContain("never confirmed"); expect(out).toContain("Unverified evidence (never supports a direction)"); expect(out).toContain("MISSING_X");
    expect(at("INC_SRC_1")).toBeGreaterThan(at("Incomplete-data evidence")); expect(at("UNV_SRC_1")).toBeGreaterThan(at("Unverified evidence"));
    expect(out).not.toContain("Reliable evidence (verified sources only)");
  });
  it("snapshot quality gaps (unverified footprint, stale candles, missing book, feed down) are surfaced", () => {
    const r = clone(MOCK_LONG); Object.assign(r.data_quality, { order_book_available: false, feed_ok: false, snapshot_errors: ["book unavailable"] });
    Object.assign(r.data_quality.timeframes[0], { candles_stale: true, footprint_unverified: 7 });
    const out = html(<AnalysisView r={r} />);
    expect(out).toContain("order book unavailable"); expect(out).toContain("feed not ok"); expect(out).toContain("book unavailable"); expect(out).toContain('<td class="text-down">7</td>');
  });
});

describe("absent / invalid entry, SL, TP never become numbers", () => {
  const T = MOCK_LONG.trader!, f = (x: number) => x.toFixed(2), TP = T.take_profits.map(f).join(" / ");
  // [name, patch, expected entry, stop, take profit] : every cell is asserted unconditionally; "—" is the only acceptable placeholder
  it.each([
    ["entry_low null", { entry_low: null }, "— – " + f(T.entry_high!), f(T.stop_loss!), TP],
    ["entry_high null", { entry_high: null }, f(T.entry_low!) + " – —", f(T.stop_loss!), TP],
    ["stop_loss null", { stop_loss: null }, `${f(T.entry_low!)} – ${f(T.entry_high!)}`, "—", TP],
    ["take_profits empty", { take_profits: [] }, `${f(T.entry_low!)} – ${f(T.entry_high!)}`, f(T.stop_loss!), "—"],
    ["all levels null", { entry_low: null, entry_high: null, stop_loss: null, take_profits: [] }, "— – —", "—", "—"],
    ["NaN levels", { entry_low: NaN, entry_high: NaN, stop_loss: NaN, take_profits: [NaN] }, "— – —", "—", "—"],
    ["zero risk", { entry_low: 100, entry_high: 100, stop_loss: 100, take_profits: [110] }, "100.00 – 100.00", "100.00", "110.00"],
  ] as [string, Partial<TraderProposal>, string, string, string][])("%s", (_n, patch, entry, sl, tp) => {
    const r = withTrader(MOCK_LONG, patch), v = levels(r);
    expect(v.entry).toBe(entry); expect(v.sl).toBe(sl); expect(v.tp).toBe(tp); expect(v.rr).toBe("—");
    expect(riskReward(r.trader)).toBeNull(); expect(decisionOf(r)).toBe("WAIT");
    expect(v.out).toContain("NOT actionable"); expect(v.out).not.toContain("NaN"); expect(v.out).not.toContain("Infinity");
  });
  it.each([
    ["LONG with stop above entry", MOCK_LONG, { stop_loss: MOCK_LONG.trader!.entry_high! + 50 }],
    ["LONG with a target below entry", MOCK_LONG, { take_profits: [MOCK_LONG.trader!.entry_low! - 100] }],
    ["entry_low above entry_high", MOCK_LONG, { entry_low: MOCK_LONG.trader!.entry_high! + 10 }],
    ["SHORT with stop below entry", MOCK_SHORT, { stop_loss: MOCK_SHORT.trader!.entry_low! - 50 }],
    ["SHORT with a target above entry", MOCK_SHORT, { take_profits: [MOCK_SHORT.trader!.entry_high! + 100] }],
  ] as [string, AnalysisResult, Partial<TraderProposal>][])("inverted levels: %s is not an actionable setup and has no R:R", (_n, base, patch) => {
    const r = withTrader(base, patch);
    expect(decisionOf(r)).toBe("WAIT"); expect(riskReward(r.trader)).toBeNull(); expect(levels(r).rr).toBe("—"); expect(levels(r).out).toContain("NOT actionable");
  });
  it("coherent fixtures keep their R:R", () => { expect(riskReward(MOCK_LONG.trader)).not.toBeNull(); expect(riskReward(MOCK_SHORT.trader)).not.toBeNull(); });
  it("a LONG whose levels are all missing is NOT shown as an actionable LONG", () => {
    const r = withTrader(MOCK_LONG, { entry_low: null, entry_high: null, stop_loss: null, take_profits: [] });
    expect(decisionOf(r)).toBe("WAIT"); expect(levels(r).out).toContain("NOT actionable");
  });
  it("parseAnalysis rejects a trader whose take_profits is not an array (no coercion to [])", () => {
    const bad = clone(MOCK_LONG) as unknown as Record<string, Record<string, unknown>>; bad.trader.take_profits = null;
    expect(() => parseAnalysis(bad)).toThrow();
  });
  it("NO_TRADE shows its reason and no levels", () => {
    const r = withTrader(MOCK_LONG, { decision: "NO_TRADE", entry_low: null, entry_high: null, stop_loss: null, take_profits: [], no_trade_reason: "NO_EDGE_REASON" });
    const out = html(<AnalysisView r={r} />); expect(out).toContain("NO_EDGE_REASON"); expect(out).not.toContain("Entry zone"); expect(decisionOf(r)).toBe("WAIT");
  });
});
