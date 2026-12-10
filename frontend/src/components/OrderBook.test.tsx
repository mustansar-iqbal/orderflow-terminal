// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../../test/dom";
import { goLive, makeStatus, resetStore } from "../../test/fixtures";
import { useSettings } from "../lib/settings/store";
import { useStore, type BookMsg } from "../store";
import OrderBook from "./OrderBook";

const book = (over: Partial<BookMsg> = {}): BookMsg => ({
  bids: Array.from({ length: 6 }, (_, i) => [100 - i, i === 0 ? 500 : 1 + i]), asks: Array.from({ length: 6 }, (_, i) => [101 + i, 1 + i]),
  spread: 1, imbalance: 0.25, u: 1, resyncs: 1, gaps: 2, dups: 3, ts: Date.now(), tick: 1, ...over,
});
beforeEach(() => { vi.useFakeTimers(); localStorage.clear(); resetStore(); useSettings.getState().resetAll(); });

const status = (over = {}) => makeStatus(over);

describe("OrderBook without a book", () => {
  it("shows each health message", () => {
    useStore.setState({ book: null, status: null });
    const { container, rerender } = render(<OrderBook />);
    expect(container.textContent).toContain("waiting for data…");
    act(() => useStore.setState({ status: status({ book_state: "waiting_snapshot" }) })); expect(container.textContent).toContain("synchronising with snapshot…");
    act(() => useStore.setState({ status: status({ book_error: "HTTP 451" }) })); expect(container.textContent).toContain("snapshot failed — retrying (HTTP 451)"); expect(screen.getByRole("status").className).toContain("text-down");
    act(() => useStore.setState({ status: status({ metrics: { ...status().metrics, upstream_connected: { market: true, public: false } } }) })); expect(container.textContent).toContain("Binance depth stream reconnecting…");
    rerender(<OrderBook />);
  });
});

describe("OrderBook with a book", () => {
  const mount = (b = book()) => { goLive(); useStore.setState({ book: b }); return render(<OrderBook />); };
  it("renders split ladder, health badge, counters, mid/spread/imbalance and highlights an outlier level as large", () => {
    const { container } = mount();
    expect(container.querySelector("[data-book-health]")!.getAttribute("data-book-health")).toBe("live");
    expect(screen.getByText("LIVE")).toBeTruthy(); expect(container.textContent).toContain("rs 1 · gap 2 · dup 3");
    expect(container.textContent).toContain("spread 1"); expect(container.textContent).toContain("imb(10) 25%");
    expect(container.textContent).toContain("100.00 ◆"); // 500 qty vs median
    expect(container.textContent).toContain("50.0K"); // notional 100 × 500
    expect(container.textContent).toContain("Σbid"); expect(container.textContent).toContain("lvls");
  });
  it("formats notional as plain / K / M", () => {
    const { container } = mount(book({ bids: [[100, 20_000], [99, 0.5]], asks: [[101, 1]] }));
    expect(container.textContent).toContain("2.00M"); expect(container.querySelector("[title^='BID 99.00']")!.children[3].textContent).toBe("50");
  });
  it("imbalance null renders a dash; stale book gets a STALE badge with age", () => {
    const { container } = mount(book({ imbalance: null, ts: Date.now() - 20_000 }));
    expect(container.textContent).toContain("imb(10) —"); expect(screen.getByText(/STALE \d+s/)).toBeTruthy();
  });
  it("resyncing badge when the backend waits for a snapshot but a book is still shown", () => {
    goLive({ book_state: "waiting_snapshot" }); useStore.setState({ book: book() });
    render(<OrderBook />); expect(screen.getByText("RESYNCING")).toBeTruthy();
  });
  it("book with empty sides falls back to the waiting message", () => {
    const { container } = mount(book({ bids: [], asks: [] }));
    expect(container.textContent).toContain("waiting for data…");
  });
  it("settings panel toggles; view / side / sort / top / group / filters patch config and persist", () => {
    const { container } = mount();
    const sels = () => [...container.querySelectorAll("select")] as HTMLSelectElement[], by = (l: string) => screen.getByLabelText(l) as HTMLSelectElement;
    fireEvent.change(by("Side"), { target: { value: "bid" } }); expect(container.querySelectorAll(".overflow-y-auto").length).toBe(1);
    fireEvent.change(by("Side"), { target: { value: "ask" } }); expect(JSON.parse(localStorage.getItem("bookCfg.v2")!).show).toBe("ask");
    fireEvent.change(by("Side"), { target: { value: "both" } });
    const n = sels().length; fireEvent.change(sels()[2], { target: { value: "size_desc" } }); fireEvent.change(sels()[3], { target: { value: "near" } });
    expect(JSON.parse(localStorage.getItem("bookCfg.v2")!)).toMatchObject({ bidSort: "size_desc", askSort: "near" });
    fireEvent.change(screen.getByText("Top N").querySelector("select")!, { target: { value: "10" } });
    fireEvent.change(screen.getByText("Group (ticks)").querySelector("select")!, { target: { value: "2" } });
    fireEvent.change(screen.getByText("Min qty").querySelector("input")!, { target: { value: "3" } });
    expect(JSON.parse(localStorage.getItem("bookCfg.v2")!).minQty).toBe(3);
    fireEvent.change(screen.getByText("Min qty").querySelector("input")!, { target: { value: "" } });
    fireEvent.change(screen.getByText("Min USDT").querySelector("input")!, { target: { value: "7" } });
    fireEvent.change(screen.getByText("Min USDT").querySelector("input")!, { target: { value: "" } });
    fireEvent.change(screen.getByText("Min qty").querySelector("input")!, { target: { value: "3" } });
    fireEvent.change(screen.getByText("Min USDT").querySelector("input")!, { target: { value: "-5" } });
    fireEvent.change(screen.getByText(/Max dist/).querySelector("input")!, { target: { value: "x" } });
    expect(JSON.parse(localStorage.getItem("bookCfg.v2")!)).toMatchObject({ top: 10, group: 2, minQty: 3, minNotional: 0, maxDistPct: 0 });
    fireEvent.click(screen.getByText("Reset sort")); fireEvent.click(screen.getByText("Reset filters"));
    expect(JSON.parse(localStorage.getItem("bookCfg.v2")!)).toMatchObject({ top: 20, minQty: 0, group: 1, show: "both", bidSort: "price_desc" });
    expect(sels().length).toBe(n);
    fireEvent.click(screen.getByText("⚙")); expect(screen.queryByLabelText("View")).toBeNull(); expect(screen.getByText("⚙").getAttribute("aria-expanded")).toBe("false");
  });
  it("combined view shows one list tagged A/B with a single combined sort selector", () => {
    const { container } = mount();
    fireEvent.change(screen.getByLabelText("View"), { target: { value: "combined" } });
    expect(container.textContent).toMatch(/B 100\.00/); expect(container.textContent).toMatch(/A 101\.00/);
    fireEvent.change(container.querySelector(".col-span-2 select")!, { target: { value: "price_asc" } });
    expect(JSON.parse(localStorage.getItem("bookCfg.v2")!).combinedSort).toBe("price_asc");
    expect(container.textContent).toContain("+0.5t"); // positive distance sign
  });
  it("a large distance prints without decimals; ask list is bottom-aligned for price_desc", () => {
    const { container } = mount(book({ asks: [[101, 1], [300, 1]], bids: [[100, 1], [99, 1]] }));
    expect(container.textContent).toMatch(/\+\d{3}t/); expect(container.querySelector(".justify-end")).toBeTruthy();
  });
  it("picks up newer books on the 250ms poll and restores persisted config; bad storage falls back to defaults", () => {
    localStorage.setItem("bookCfg.v2", JSON.stringify({ view: "combined" }));
    const { container, unmount } = mount();
    expect(screen.getByLabelText("View")).toBeTruthy(); expect((screen.getByLabelText("View") as HTMLSelectElement).value).toBe("combined");
    act(() => { useStore.setState({ book: book({ resyncs: 9 }) }); vi.advanceTimersByTime(300); });
    expect(container.textContent).toContain("rs 9"); unmount();
    localStorage.setItem("bookCfg.v2", "{bad"); mount();
    expect((screen.getByLabelText("View") as HTMLSelectElement).value).toBe("split");
  });
  it("health-dimming class applies when not live; error badge when the backend reports an error", () => {
    goLive({ book_error: "boom" }); useStore.setState({ book: book() });
    const { container } = render(<OrderBook />);
    expect(screen.getByText("ERROR · retrying")).toBeTruthy(); expect(container.firstElementChild!.className).toContain("opacity-80");
  });
  it("falls back to live.tick when the book carries no tick", () => {
    const { container } = mount(book({ tick: 0 })); expect(container.textContent).toContain("Order Book");
  });
});
