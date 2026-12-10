// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { createChart } from "lightweight-charts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { metrics, runResult, trade } from "../../../test/backtest";
import { fakeChart } from "../../../test/chart";
import "../../../test/dom";
import { api, tradesCsv } from "../../lib/backtest/api";
import Results, { downloadCsv, pct } from "./Results";

vi.mock("lightweight-charts", () => ({ createChart: vi.fn() }));

const mount = async (run = runResult()) => { const view = render(<Results run={run} />); await act(async () => {}); return view; };
const card = (title: string | RegExp) => screen.getByText(title).closest("section")!;
const stat = (label: string) => screen.getByText(label).parentElement!;
const val = (label: string) => stat(label).children[1];
const tableRows = () => within(card(/^Trades \(/)).getAllByRole("row").slice(1);
const field = (name: string) => screen.getByText(name, { selector: "label" }).querySelector("select")!;

beforeEach(() => {
  vi.mocked(createChart).mockReturnValue(fakeChart() as never);
  vi.spyOn(api, "candles").mockResolvedValue([[1_700_000_000_000, 1, 2, 0, 1, 1]]);
});

describe("formatters", () => {
  it("formats fractions as percentages and missing values as a dash", () => {
    expect(pct(0.1234)).toBe("12.34%"); expect(pct(0.5, 0)).toBe("50%"); expect(pct(null)).toBe("—"); expect(pct(undefined)).toBe("—");
  });
});

describe("downloadCsv", () => {
  it("offers the text as a named CSV file and releases the object URL", () => {
    let download = "", href = "";
    const create = vi.fn(() => "blob:csv"), revoke = vi.fn();
    Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { download = this.download; href = this.href; });
    downloadCsv("t.csv", "a,b");
    expect(download).toBe("t.csv"); expect(href).toBe("blob:csv"); expect(revoke).toHaveBeenCalledWith("blob:csv");
    expect((create.mock.calls[0] as unknown as [Blob])[0].type).toBe("text/csv;charset=utf-8");
  });
});

describe("Results dashboard", () => {
  it("shows every metric group straight from the payload", async () => {
    await mount();
    expect(val("Initial capital").textContent).toBe("$1000.00"); expect(val("Final equity").textContent).toBe("$1003.00");
    expect(stat("Net profit").textContent).toBe("Net profit$3.000.30%"); expect(val("ROI").textContent).toBe("0.30%");
    expect(val("Profit factor").textContent).toBe("2.50"); expect(val("Winners / losers").textContent).toBe("1 / 1"); expect(val("Win rate").textContent).toBe("50.0%");
    expect(val("Avg holding").textContent).toBe("1.5 h"); expect(stat("Max drawdown").textContent).toBe("Max drawdown$10.001.00%");
    expect(stat("Sharpe").getAttribute("title")).toBe("annualised on daily returns"); expect(val("Risk of ruin (−50%)").textContent).toBe("1.0%");
    expect(val("Commissions").textContent).toBe("-$0.20"); expect(val("Funding").textContent).toBe("$0.00");
    expect(screen.getByText(/annualised on daily returns\. Risk of ruin: iid trades/).textContent).not.toContain("needs");
  });

  it("colours profit and loss and formats holding times in minutes, hours and days", async () => {
    const view = await mount(runResult({ metrics: metrics({ profitability: { ...metrics().profitability, net_profit: -4 }, trading: { ...metrics().trading, avg_holding_minutes: 20, expectancy: 0 } }) }));
    expect(val("Net profit").className).toContain("text-down"); expect(val("Net profit").textContent).toContain("-$4.00");
    expect(val("Expectancy / trade").className).not.toMatch(/text-(up|down)/); // zero is neutral
    expect(val("Avg holding").textContent).toBe("20 m");
    view.unmount(); const view2 = await mount(runResult({ metrics: metrics({ trading: { ...metrics().trading, avg_holding_minutes: 2880, expectancy: null } }) }));
    expect(val("Avg holding").textContent).toBe("2.0 d"); expect(val("Expectancy / trade").textContent).toBe("—");
    expect(val("Net profit").className).toContain("text-up");
    view2.unmount(); await mount(runResult({ metrics: metrics({ trading: { ...metrics().trading, avg_holding_minutes: null } }) })); expect(val("Avg holding").textContent).toBe("—");
  });

  it("warns about data gaps, ambiguity, engine warnings and empty runs; notes that risk of ruin needs 30 trades", async () => {
    const m = metrics({ warnings: ["low sample"], execution: { ambiguous_trades: 2, ambiguous_assumed_stop_first: 1, ambiguous_resolved_lower_tf: 1 }, risk: { ...metrics().risk, risk_of_ruin: null }, trading: { ...metrics().trading, total_trades: 0 } });
    await mount(runResult({ metrics: m, data: { ...runResult().data, funding_events: 0, coverage: { ...runResult().data.coverage, missing: 3, coverage_pct: 95, missing_ranges_total: 2 } } }));
    expect(screen.getByText(/Data coverage 95%: 3 candle\(s\) missing in 2 range\(s\)/)).toBeTruthy(); expect(screen.getByText("low sample")).toBeTruthy();
    expect(screen.getByText(/2 trade\(s\) touched SL and TP in one candle .* 1 resolved with 1m candles, 1 assumed stop-first/)).toBeTruthy();
    expect(screen.getByText(/produced no trades/)).toBeTruthy(); expect(screen.getByText(/needs ≥ 30 trades/)).toBeTruthy(); expect(val("Risk of ruin (−50%)").textContent).toBe("—");
    expect(screen.getByText("no funding data")).toBeTruthy();
  });

  it("stays quiet when the data is complete", async () => {
    await mount();
    expect(screen.queryByText(/Data coverage/)).toBeNull(); expect(screen.queryByText(/touched SL and TP/)).toBeNull(); expect(screen.queryByText(/produced no trades/)).toBeNull();
  });

  it("charts equity, drawdown, monthly, daily, side, session and R distribution, plus side detail", async () => {
    await mount();
    expect(within(card("Equity curve")).getByRole("img", { name: "chart" })).toBeTruthy(); expect(within(card("Drawdown")).getByRole("img", { name: "chart" })).toBeTruthy();
    expect([...card("Monthly returns (%)").querySelectorAll("rect title")].map((t) => t.textContent)).toEqual(["24-01: 0.30%"]);
    expect([...card("Daily P&L ($)").querySelectorAll("rect title")].map((t) => t.textContent)).toEqual(["01-02: 3.00$"]);
    expect([...card("Long vs short (net P&L, trades)").querySelectorAll("rect title")].map((t) => t.textContent)).toEqual(["long (2): 3.00$", "short (2): -1.00$"]);
    expect([...card(/^By session/).querySelectorAll("rect title")].map((t) => t.textContent)).toEqual(["ny (2): 3.00$", "asia (2): -2.00$"]);
    expect([...card(/^Win\/loss distribution/).querySelectorAll("rect title")].map((t) => t.textContent)).toEqual(["-1R: -1.00", "2R: 2.00"]);
    const side = within(card("Side detail")).getAllByRole("row").map((r) => r.textContent);
    expect(side[1]).toBe("long250.0%1.503.00"); expect(side[2]).toBe("short2——-1.00");
  });

  it("shows the price chart for the run and the execution log", async () => {
    await mount(runResult({ logs: [] }));
    expect(api.candles).toHaveBeenCalled(); expect(screen.getByText("Price chart · BTCUSDT 1m · click a trade row to inspect it")).toBeTruthy();
    expect(screen.getByText(/Execution log \(0\) · data abcdef012345 · run run1/)).toBeTruthy();
    expect(screen.getByText("(empty)")).toBeTruthy(); expect(document.body.textContent).toContain("version=3  bars=60");
  });

  it("prints the log lines when there are some", async () => {
    await mount(); expect(document.querySelector("pre")!.textContent).toBe("start\ndone");
  });
});

describe("Trades table", () => {
  it("lists every trade with its prices, costs and result", async () => {
    await mount();
    const [first, second] = tableRows().map((r) => within(r).getAllByRole("cell").map((c) => c.textContent));
    expect(screen.getByText("Trades (2/2)")).toBeTruthy();
    expect(first.slice(0, 2)).toEqual(["1", "long"]); expect(first.slice(4, 8)).toEqual(["100.00", "102.00", "99.00", "103.00"]); expect(first.at(-1)).toBe("tp");
    expect(second[1]).toBe("short"); expect(second[7]).toBe("—"); // no take-profit
  });

  it("flags same-candle SL/TP ambiguity and colours the sign of each P&L", async () => {
    const run = runResult(); run.trades = [trade({ ambiguous: true, ambiguity: "stop-first", gross_pnl: 0, r_multiple: 1 }), trade({ id: 2, net_pnl: -2, balance_after: 990 })];
    await mount(run);
    expect(screen.getByTitle("same-candle SL/TP ambiguity: stop-first").textContent).toBe(" ⚠"); expect(screen.getAllByTitle(/ambiguity/)).toHaveLength(1);
    expect(within(tableRows()[1]).getAllByRole("cell")[13].className).toContain("text-down");
  });

  it("selects a row to inspect it on the chart and deselects it on a second click", async () => {
    await mount();
    fireEvent.click(tableRows()[0]); expect(screen.getByText("Price chart · BTCUSDT 1m · trade #1")).toBeTruthy(); expect(tableRows()[0].className).toContain("bg-line/60");
    fireEvent.click(tableRows()[1]); expect(screen.getByText(/trade #2/)).toBeTruthy(); expect(tableRows()[0].className).not.toContain("bg-line/60");
    fireEvent.click(tableRows()[1]); expect(screen.getByText(/click a trade row to inspect it/)).toBeTruthy();
  });

  it("filters by side, result, exit reason and session, and resets", async () => {
    await mount();
    expect([...field("exit").options].map((o) => o.value)).toEqual(["all", "sl", "tp"]); expect([...field("session").options].map((o) => o.value)).toEqual(["all", "asia", "ny"]);
    fireEvent.change(field("side"), { target: { value: "short" } }); expect(tableRows()).toHaveLength(1); expect(screen.getByText("Trades (1/2)")).toBeTruthy();
    fireEvent.change(field("result"), { target: { value: "win" } }); expect(tableRows()).toHaveLength(0); expect(screen.getByText("Trades (0/2)")).toBeTruthy();
    fireEvent.click(screen.getByText("Reset")); expect(tableRows()).toHaveLength(2);
    fireEvent.change(field("exit"), { target: { value: "tp" } }); expect(tableRows()).toHaveLength(1);
    fireEvent.click(screen.getByText("Reset")); fireEvent.change(field("session"), { target: { value: "asia" } }); expect(tableRows()[0].textContent).toContain("short");
  });

  it("exports the filtered trades as CSV, and disables export when none match", async () => {
    Object.assign(URL, { createObjectURL: vi.fn(() => "blob:x"), revokeObjectURL: vi.fn() });
    let name = ""; vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { name = this.download; });
    const run = runResult(); await mount(run);
    fireEvent.change(field("side"), { target: { value: "long" } }); fireEvent.click(screen.getByText("Export CSV"));
    expect(name).toBe("trades_BTCUSDT_1m_ema_cross_run1.csv");
    const blob = vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob; expect(blob.size).toBe(tradesCsv([run.trades[0]]).length);
    fireEvent.change(field("side"), { target: { value: "short" } }); fireEvent.change(field("result"), { target: { value: "win" } });
    expect((screen.getByText("Export CSV") as HTMLButtonElement).disabled).toBe(true);
  });
});
