// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { metrics, runResult } from "../../../test/backtest";
import "../../../test/dom";
import Compare from "./Compare";

const a = runResult({ id: "a", strategy_name: "EMA cross" });
const b = runResult({ id: "b", strategy_name: "Breakout", metrics: metrics({ risk: { ...metrics().risk, max_drawdown_pct: 4, sharpe: null }, profitability: { ...metrics().profitability, net_profit: -5, profit_factor: null } }) });

describe("Compare", () => {
  it("asks for at least two results", () => {
    render(<Compare runs={[a]} />);
    expect(screen.getByRole("status").textContent).toBe("Select two or more results to compare.");
  });

  it("vouches for identical data and tabulates each metric per run", () => {
    render(<Compare runs={[a, b]} />);
    expect(screen.getByText(/Identical market data \(hash abcdef012345\)/)).toBeTruthy();
    const metricsCard = screen.getByText("Metrics").closest("section")!, row = (name: string) => within(metricsCard).getByText(name).closest("tr")!;
    expect([...row("Net profit ($)").querySelectorAll("td")].map((t) => t.textContent)).toEqual(["Net profit ($)", "3.00", "-5.00"]);
    expect([...row("Sharpe").querySelectorAll("td")].map((t) => t.textContent)).toEqual(["Sharpe", "1.20", "—"]); // missing value, not zero
    expect([...row("Win rate").querySelectorAll("td")].map((t) => t.textContent)).toEqual(["Win rate", "50.0%", "50.0%"]);
    expect([...row("Trades").querySelectorAll("td")].map((t) => t.textContent)).toEqual(["Trades", "2", "2"]);
    expect([...metricsCard.querySelectorAll("th")].map((t) => t.textContent)).toEqual(["Metric", "EMA cross", "Breakout"]);
  });

  it("plots one equity line per run with a legend, and the three bar comparisons", () => {
    render(<Compare runs={[a, b]} />);
    const overlay = screen.getByRole("img", { name: "equity overlay" });
    expect(overlay.querySelectorAll("polyline")).toHaveLength(2);
    expect(screen.getAllByRole("img", { name: "bar chart" })).toHaveLength(3);
    const profitFactor = screen.getByText("Profit factor − 1").closest("section")!;
    expect([...profitFactor.querySelectorAll("rect title")].map((t) => t.textContent)).toEqual(["EMA cross: 1.50", "Breakout: 0.00"]); // unknown PF counts as 1 (no edge)
  });

  it("refuses to call different data a fair comparison", () => {
    render(<Compare runs={[a, runResult({ id: "c", data: { ...a.data, hash: "ffff" } })]} />);
    expect(screen.getByText(/NOT simulated on identical data/)).toBeTruthy();
    expect(screen.queryByText(/Identical market data/)).toBeNull();
  });

  it("skips the line of a run with fewer than two equity points and copes with flat equity", () => {
    const flat = runResult({ id: "f", curve: { t: [1], equity: [1000], drawdown_pct: [0] } }), flat2 = runResult({ id: "g", curve: { t: [1, 2], equity: [1000, 1000], drawdown_pct: [0, 0] } });
    render(<Compare runs={[flat, flat2]} />);
    const lines = screen.getByRole("img", { name: "equity overlay" }).querySelectorAll("polyline");
    expect(lines).toHaveLength(1); expect(lines[0].getAttribute("points")).not.toContain("NaN");
  });
});
