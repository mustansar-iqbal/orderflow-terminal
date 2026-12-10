// @vitest-environment jsdom
import { act, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { goLive, makeStatus, resetStore } from "../../test/fixtures";
import "../../test/dom";
import { useStore, type BookMsg } from "../store";
import OrderBookPage from "./OrderBookPage";

vi.mock("../components/OrderBook", () => ({ default: () => <div>orderbook-ladder</div> }));

const NOW = 1_700_000_000_000;
const book = (over: Partial<BookMsg> = {}): BookMsg => ({ bids: [[99, 2], [98, 3]], asks: [[101, 1], [102, 4]], spread: 2, imbalance: 0.625, u: 1, resyncs: 0, gaps: 0, dups: 0, ts: NOW - 1500, tick: 1, ...over });
const card = (title: string) => screen.getByText(title).closest("section")!;
const stat = (label: string) => screen.getByText(label).parentElement!.textContent;

beforeEach(() => { resetStore(); vi.useFakeTimers({ now: NOW, toFake: ["Date", "setInterval", "clearInterval"] }); });

describe("OrderBookPage", () => {
  it("summarises spread, imbalance, resting size and freshness of the live book", () => {
    goLive({ book_state: "synced" }); useStore.setState({ book: book(), symbol: "BTCUSDT", status: makeStatus({ book_state: "synced" }) });
    render(<OrderBookPage />);
    expect(screen.getByText("orderbook-ladder")).toBeTruthy(); expect(screen.getByRole("heading").textContent).toBe("Order Book · BTCUSDT");
    expect(stat("Spread")).toBe("Spread2"); expect(stat("Imbalance (top 10)")).toContain("63%");
    expect(stat("Σ bid qty / Σ ask qty")).toContain("5.00 / 5.00"); expect(stat("Freshness")).toBe("Freshness1.5sbook state: synced");
    expect(card("Summary").querySelector(".text-amber-400")).toBeNull(); expect(screen.queryByRole("alert")).toBeNull();
  });

  it("ticks the freshness forward and turns amber when the book is stale", () => {
    useStore.setState({ book: book({ ts: NOW }) }); render(<OrderBookPage />);
    expect(stat("Freshness")).toBe("Freshness0.0s");
    act(() => { vi.advanceTimersByTime(6000); });
    expect(stat("Freshness")).toBe("Freshness6.0s"); expect(screen.getByText("6.0s").className).toContain("text-amber-400");
  });

  it("shows dashes when there is no book or no imbalance and warns that the socket is not open", () => {
    useStore.setState({ book: null, ws: "closed" }); const view = render(<OrderBookPage />);
    expect(stat("Spread")).toBe("Spread—"); expect(stat("Imbalance (top 10)")).toContain("—"); expect(stat("Σ bid qty / Σ ask qty")).toContain("—"); expect(stat("Freshness")).toBe("Freshness—");
    expect(screen.getByRole("alert").textContent).toBe("Backend WebSocket is closed: the numbers below are the last received book, not current.");
    expect(screen.getByText("No live book yet.")).toBeTruthy();
    view.unmount(); useStore.setState({ book: book({ imbalance: null }), ws: "open" }); render(<OrderBookPage />); expect(stat("Imbalance (top 10)")).toContain("—");
  });

  it("explains that depth cannot be drawn when one side is empty", () => {
    useStore.setState({ book: book({ asks: [] }) }); render(<OrderBookPage />);
    expect(screen.getByText("One side of the book is empty: depth cannot be drawn.")).toBeTruthy();
  });

  it("draws the cumulative depth of both sides", () => {
    useStore.setState({ book: book() }); render(<OrderBookPage />);
    const svg = within(card("Cumulative depth (live snapshot of the ladder)")).getByRole("img");
    expect(svg.getAttribute("aria-label")).toBe("Cumulative depth: 2 bid and 2 ask levels"); expect(svg.querySelectorAll("path")).toHaveLength(2);
    expect(svg.textContent).toBe("98102"); // axis: lowest bid, highest ask
  });

  it("copes with a book whose levels share one price (zero price span)", () => {
    useStore.setState({ book: book({ bids: [[100, 1]], asks: [[100, 1]] }) }); render(<OrderBookPage />);
    expect(screen.getByRole("img").querySelector("path")!.getAttribute("d")).not.toContain("NaN");
  });
});
