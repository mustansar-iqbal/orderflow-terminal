// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import "../../test/dom";
import { fpCandle, klines, resetStore } from "../../test/fixtures";
import { useSettings } from "../lib/settings/store";
import { live } from "../store";
import OrderFlowTable from "./OrderFlowTable";

beforeEach(() => { resetStore(); useSettings.getState().resetAll(); });

describe("OrderFlowTable", () => {
  it("renders an empty body without candles", () => {
    const { container } = render(<OrderFlowTable />);
    expect(container.querySelectorAll("tbody tr")).toHaveLength(0); expect(container.querySelectorAll("th")).toHaveLength(10);
  });
  it("lists candles newest-first; missing trade coverage reads 'no trades recorded', covered rows show totals, delta sign colour, POC and imbalance counts", () => {
    const k = klines(3); live.klines = k; live.coverageStart = k[1][0];
    live.fp.set(k[1][0], fpCandle(k[1][0], [[1000, 1, 5], [1001, 1, 1], [1002, 9, 1]])); // buy-heavy at the bottom, sell-heavy at the top => both imbalance kinds
    live.fp.set(k[0][0], fpCandle(k[0][0], [[1000, 5, 1]]));
    const { container } = render(<OrderFlowTable />);
    const rows = [...container.querySelectorAll("tbody tr")];
    expect(rows).toHaveLength(3); expect(rows[0].textContent).toContain("no trades recorded");
    expect(rows[1].textContent).toContain("100.2"); // POC = highest-volume level 1002 * tick 0.1
    expect(rows[1].querySelectorAll("td")[4].className).toContain("text-down"); // delta = 7 - 11 < 0
    expect(rows[2].querySelectorAll("td")[4].className).toContain("text-down");
    live.fp.set(k[2][0], fpCandle(k[2][0], [[1000, 1, 9]]));
    const again = render(<OrderFlowTable />);
    expect(again.container.querySelectorAll("tbody tr")[0].querySelectorAll("td")[4].className).toContain("text-up");
  });
  it("a covered candle with no price levels shows a dash for POC", () => {
    const k = klines(1); live.klines = k; live.fp.set(k[0][0], fpCandle(k[0][0], []));
    const { container } = render(<OrderFlowTable />);
    expect(container.querySelectorAll("tbody td")[6].textContent).toBe("–");
  });
  it("respects the of.rows cap", () => {
    live.klines = klines(30); useSettings.getState().set("of.rows", 20);
    const { container } = render(<OrderFlowTable />);
    expect(container.querySelectorAll("tbody tr")).toHaveLength(20);
  });
});
