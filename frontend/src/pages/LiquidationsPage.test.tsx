// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetStore } from "../../test/fixtures";
import "../../test/dom";
import { useStore, type LiqDiag } from "../store";
import LiquidationsPage from "./LiquidationsPage";

vi.mock("../components/Liquidations", () => ({ default: () => <div>liquidations-panel</div> }));

const diag = (over: Partial<LiqDiag> = {}): LiqDiag => ({ received: 5, processed: 5, rejected: 0, duplicates: 0, last_error: "", last_error_ms: 0, last_event_ms: 0, stored: 42, max_history: 2000, ...over });

describe("LiquidationsPage", () => {
  beforeEach(() => resetStore());

  it("names the selected symbol, hosts the panel and states the stored window", () => {
    useStore.setState({ symbol: "ETHUSDT", liqDiag: diag() });
    render(<LiquidationsPage />);
    expect(screen.getByRole("heading").textContent).toContain("selected symbol ETHUSDT");
    expect(screen.getByText("liquidations-panel")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("42 stored of max 2000");
    expect(screen.getByRole("status").textContent).toContain("not exchange-wide totals");
  });

  it("admits when the stats are not available", () => {
    useStore.setState({ liqDiag: null });
    render(<LiquidationsPage />);
    expect(screen.getByRole("status").textContent).toContain("stats unavailable");
  });
});
