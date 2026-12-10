// @vitest-environment jsdom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { optimization, optRow, summary } from "../../../test/backtest";
import "../../../test/dom";
import Optimizer from "./Optimizer";

const grid = { fast: [5, 9], slow: [21, 50] };
const mount = (o = optimization(), onApply = vi.fn()) => ({ onApply, ...render(<Optimizer o={o} grid={grid} onApply={onApply} />) });

describe("Optimizer", () => {
  it("shows warnings, red for overfitting / unprofitable / thin samples and amber otherwise", () => {
    mount();
    expect(screen.getByText(/OVERFITTING risk/).getAttribute("role")).toBe("alert");
    expect(screen.getByText("only 3 folds").getAttribute("role")).toBe("alert");
    expect(screen.getByText("check the data window").getAttribute("role")).toBe("status");
  });

  it("lists the top parameter sets with train and out-of-sample results and flags the best by score", () => {
    mount();
    const card = screen.getByText(/Train \/ out-of-sample · 4 combinations/).closest("section")!;
    expect(card.textContent).toContain("Score = net_profit_pct. min trades 10, drawdown penalty ×0.5.");
    expect(card.textContent).toContain("Train 2023-11-14 22:13:20Z → 2023-11-15 22:13:20Z; test 2023-11-15 22:13:20Z → 2023-11-16 22:13:20Z.");
    const rows = card.querySelectorAll("tbody tr"); expect(rows).toHaveLength(3);
    expect(rows[0].textContent).toContain("fast=9 slow=21best by score"); expect(rows[0].textContent).toContain("4.50% · DD 2.00% · 12t · PF 1.80");
    expect(rows[0].textContent).toContain("-1.00% · DD 2.00%"); expect(rows[1].textContent).not.toContain("best by score");
  });

  it("adds the naive highest-profit row, marked as not recommended, unless it is already in the top", () => {
    mount();
    expect(screen.getByText("highest net profit only (not recommended)")).toBeTruthy();
    const o = optimization(); o.top = [o.best_by_net_profit_only];
    mount(o); expect(screen.getAllByText("highest net profit only (not recommended)")).toHaveLength(1);
  });

  it("omits the naive row when there is none", () => {
    mount({ ...optimization(), best_by_net_profit_only: null as never });
    expect(screen.queryByText("highest net profit only (not recommended)")).toBeNull();
  });

  it("explains an empty result and a missing split, and marks scores below the minimum trades", () => {
    mount(optimization({ top: [], split: null, all: [optRow({ train: summary({ score: null }) })], best_by_net_profit_only: optRow({ train: summary({ score: null }), test: undefined }) }));
    expect(screen.getByText("No parameter set reached the minimum trade count on the training window.")).toBeTruthy();
    expect(screen.getByText(/Train —; test —\./)).toBeTruthy();
    expect(screen.getAllByText(/below min trades/).length).toBeGreaterThan(0);
  });

  it("hands a row's parameters to onApply without running anything", () => {
    const { onApply } = mount();
    fireEvent.click(screen.getAllByText("use in form")[1]); expect(onApply).toHaveBeenCalledWith({ fast: 5, slow: 21 });
    fireEvent.click(screen.getAllByText("use in form")[2]); expect(onApply).toHaveBeenLastCalledWith({ fast: 3, slow: 50 });
  });

  it("summarises the walk-forward folds, including folds without a valid pick", () => {
    mount();
    expect(screen.getByText("Walk-forward · 1/1 profitable OOS folds · OOS trades 5 · Σ OOS return 1.50% · worst DD 3.00%")).toBeTruthy();
    const folds = screen.getByText("Out-of-sample", { selector: "th" }).closest("table")!.querySelectorAll("tbody tr");
    expect(folds).toHaveLength(2);
    expect(folds[0].textContent).toContain("11-14 22:13 → 11-15 22:13"); expect(folds[0].textContent).toContain("fast=9 slow=21");
    expect(folds[1].textContent).toBe("211-14 22:13 → 11-15 22:13———"); // no params, no in-sample, no out-of-sample
  });

  it("lists every combination with its train score and win rate", () => {
    mount();
    expect(screen.getByText("All 2 combinations (train window)")).toBeTruthy();
    const all = screen.getByText(/All 2 combinations/).closest("details")!, rows = within(all).getAllByRole("row");
    expect(rows[0].textContent).toContain("3.20"); expect(rows[0].textContent).toContain("55%");
    expect(rows[1].textContent).toContain("—"); // score below min trades
  });
});
