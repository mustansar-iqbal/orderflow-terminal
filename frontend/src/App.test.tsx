// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetStore } from "../test/fixtures";
import "../test/dom";
import App from "./App";
import { DEFAULT_LAYOUT } from "./lib/layout";
import { getS, useSettings } from "./lib/settings/store";
import { useStore } from "./store";

const { stub } = vi.hoisted(() => ({ stub: (name: string) => () => <div>{name}</div> }));
vi.mock("./components/StatusBar", () => ({ default: stub("status-bar") }));
vi.mock("./components/PriceChart", () => ({ default: ({ showDelta }: { showDelta?: boolean }) => <div>{`price-chart:${showDelta}`}</div> }));
vi.mock("./components/FootprintCanvas", () => ({ default: stub("footprint-canvas") }));
vi.mock("./components/IndicatorsPanel", () => ({ default: ({ slot }: { slot: string }) => <div>{`indicators:${slot}`}</div> }));
vi.mock("./components/OrderBook", () => ({ default: stub("order-book") }));
vi.mock("./components/VolumeProfilePanel", () => ({ default: stub("volume-profile") }));
vi.mock("./components/SrPanel", () => ({ default: stub("sr-panel") }));
vi.mock("./components/Liquidations", () => ({ default: stub("liquidations") }));
vi.mock("./components/MarketContextPanel", () => ({ default: stub("market-context") }));
vi.mock("./components/OrderFlowTable", () => ({ default: stub("order-flow-table") }));
vi.mock("./components/Diagnostics", () => ({ default: stub("diagnostics") }));
vi.mock("./components/Feeds", () => ({ LargeTrades: stub("large-trades"), TapePanel: stub("tape-panel") }));
vi.mock("./components/ErrorBoundary", () => ({ default: ({ label, children }: { label: string; children: ReactNode }) => <section data-boundary={label}>{children}</section> }));

const DEFAULTS = { "ws.tab": "large", "ws.showBook": true, "ws.showBottom": true, "ws.rightMode": "book", "of.tab": true, "ctx.show": true, "diag.show": true } as const;
const set = (over: Record<string, string | boolean>) => act(() => { for (const [k, v] of Object.entries({ ...DEFAULTS, ...over })) useSettings.getState().set(k, v); });
const setHeight = (h: number) => { Object.defineProperty(window, "innerHeight", { configurable: true, writable: true, value: h }); };
const tabs = () => screen.getAllByRole("tab").map((t) => t.textContent);
const tab = (name: string) => screen.getByRole("tab", { name });
const btn = (name: string) => screen.getByRole("button", { name });
const bottomPanel = () => screen.getByRole("tablist").parentElement!.parentElement as HTMLElement;
const sep = (label: string) => screen.queryAllByRole("separator", { name: label });
const nudge = (el: HTMLElement, key: string) => fireEvent.keyDown(el, { key });

beforeEach(() => { localStorage.clear(); resetStore(); set({}); setHeight(768); });
afterEach(() => setHeight(768));

describe("App workspace", () => {
  it("lays out the chart, bottom panel, order book and indicator slots", () => {
    render(<App />); expect(screen.getByText("status-bar")).toBeTruthy(); expect(screen.getByText("price-chart:true")).toBeTruthy(); expect(screen.getByText("indicators:float")).toBeTruthy(); expect(screen.getByText("indicators:dock")).toBeTruthy();
    expect(screen.getByText("large-trades")).toBeTruthy(); expect(screen.getByText("order-book")).toBeTruthy(); expect(screen.queryByText("volume-profile")).toBeNull(); expect(screen.queryByText("footprint-canvas")).toBeNull();
    expect(document.querySelector('[data-boundary="Chart"]')).toBeTruthy(); expect(document.querySelector('[data-boundary="Panel"]')).toBeTruthy();
  });

  it("offers every bottom tab, hiding the optional ones switched off in settings", () => {
    render(<App />); expect(tabs()).toEqual(["Large Trades", "Liquidity & S/R Levels", "Market Context", "Liquidations", "Speed of Tape", "Order Flow", "Diagnostics"]);
    set({ "ctx.show": false }); expect(tabs()).not.toContain("Market Context"); set({ "ctx.show": false, "of.tab": false }); expect(tabs()).not.toContain("Order Flow"); set({ "ctx.show": false, "of.tab": false, "diag.show": false }); expect(tabs()).toEqual(["Large Trades", "Liquidity & S/R Levels", "Liquidations", "Speed of Tape"]);
  });

  it.each([["Large Trades", "large-trades", "large"], ["Liquidity & S/R Levels", "sr-panel", "sr"], ["Market Context", "market-context", "ctx"], ["Liquidations", "liquidations", "liq"], ["Speed of Tape", "tape-panel", "tape"], ["Order Flow", "order-flow-table", "of"], ["Diagnostics", "diagnostics", "diag"]])("shows the %s panel when its tab is chosen", (label, content, id) => {
    set({ "ws.tab": label === "Large Trades" ? "tape" : "large" }); render(<App />); fireEvent.click(tab(label)); expect(screen.getByText(content)).toBeTruthy(); expect(tab(label).className).toContain("text-accent"); expect(getS("ws.tab")).toBe(id); expect(screen.getAllByText(/^(large-trades|sr-panel|market-context|liquidations|tape-panel|order-flow-table|diagnostics)$/)).toHaveLength(1);
  });

  it("re-opens a collapsed bottom panel when a tab is chosen", () => {
    set({ "ws.showBottom": false }); render(<App />); expect(screen.queryByText("large-trades")).toBeNull(); expect(tab("Large Trades").className).not.toContain("text-accent"); fireEvent.click(tab("Speed of Tape")); expect(screen.getByText("tape-panel")).toBeTruthy(); expect(getS("ws.showBottom")).toBe(true);
  });

  it("grows a short bottom panel to 380px for the S/R and Liquidations tabs, only once and only when there is room", () => {
    setHeight(1200); render(<App />); expect(bottomPanel().style.height).toBe("220px"); fireEvent.click(tab("Large Trades")); expect(bottomPanel().style.height).toBe("220px");
    fireEvent.click(tab("Liquidity & S/R Levels")); expect(bottomPanel().style.height).toBe("380px"); fireEvent.click(tab("Liquidations")); expect(bottomPanel().style.height).toBe("380px");
  });

  it("grows the bottom panel for Liquidations as well", () => {
    setHeight(1200); render(<App />); fireEvent.click(tab("Liquidations")); expect(bottomPanel().style.height).toBe("380px"); expect(JSON.parse(localStorage.getItem("layout.v1")!).bottom).toBe(380);
  });

  it("keeps the chart column tall enough: the bottom panel yields first on short windows and is capped on tall ones", () => {
    setHeight(500); render(<App />); expect(bottomPanel().style.height).toBe("80px"); act(() => { setHeight(700); window.dispatchEvent(new Event("resize")); }); expect(bottomPanel().style.height).toBe("220px"); act(() => { setHeight(3000); window.dispatchEvent(new Event("resize")); }); expect(bottomPanel().style.height).toBe("220px");
    act(() => { setHeight(1200); window.dispatchEvent(new Event("resize")); }); fireEvent.click(tab("Liquidations")); act(() => { setHeight(3000); window.dispatchEvent(new Event("resize")); }); expect(bottomPanel().style.height).toBe("380px");
  });

  it("stops listening for resizes after unmount", () => {
    const remove = vi.spyOn(window, "removeEventListener"); render(<App />).unmount(); expect(remove).toHaveBeenCalledWith("resize", expect.any(Function));
  });
});

describe("App toolbar and panels", () => {
  it("hides and shows the order book", () => {
    render(<App />); expect(btn("Hide Order Book")).toBeTruthy(); fireEvent.click(btn("Hide Order Book")); expect(screen.queryByText("order-book")).toBeNull(); expect(screen.queryByRole("complementary")).toBeNull(); expect(getS("ws.showBook")).toBe(false);
    fireEvent.click(btn("Show Order Book")); expect(screen.getByText("order-book")).toBeTruthy();
  });

  it("collapses and expands the bottom panel", () => {
    render(<App />); fireEvent.click(btn("Collapse ▾")); expect(screen.queryByText("large-trades")).toBeNull(); expect(bottomPanel().style.height).toBe("32px"); expect(sep("Resize height")).toHaveLength(0);
    fireEvent.click(btn("Expand ▴")); expect(screen.getByText("large-trades")).toBeTruthy(); expect(bottomPanel().style.height).toBe("220px"); expect(sep("Resize height")).toHaveLength(1);
  });

  it.each([["book", ["order-book"], ["volume-profile"], "h-full"], ["profile", ["volume-profile"], ["order-book"], "h-full"], ["both", ["order-book", "volume-profile"], [], "h-1/2"]] as const)("shows %s in the right panel", (mode, shown, hidden, height) => {
    set({ "ws.rightMode": mode }); render(<App />); for (const s of shown) { expect(screen.getByText(s)).toBeTruthy(); expect(screen.getByText(s).closest("section")!.parentElement!.className).toContain(height); } for (const h of hidden) expect(screen.queryByText(h)).toBeNull();
  });

  it("resets the panel sizes", () => {
    render(<App />); const bottom = sep("Resize height")[0]; nudge(bottom, "ArrowUp"); expect(bottom.getAttribute("aria-valuenow")).toBe("230"); fireEvent.click(btn("Reset layout")); expect(sep("Resize height")[0].getAttribute("aria-valuenow")).toBe(String(DEFAULT_LAYOUT.bottom));
    expect(btn("Reset layout").title).toBe("Reset sizes to default (300/220px)");
  });

  it("resizes the bottom panel and the order book sidebar with the keyboard and persists it", () => {
    render(<App />); nudge(sep("Resize height")[0], "ArrowUp"); expect(bottomPanel().style.height).toBe("230px"); nudge(sep("Resize width")[0], "ArrowLeft"); expect(JSON.parse(localStorage.getItem("layout.v1")!)).toMatchObject({ bottom: 230, sidebar: 310 });
    expect(screen.getByRole("complementary").style.width).toBe("310px");
  });

  it("resets a splitter to its default on double-click", () => {
    render(<App />); nudge(sep("Resize width")[0], "ArrowLeft"); fireEvent.doubleClick(sep("Resize width")[0]); expect(screen.getByRole("complementary").style.width).toBe(`${DEFAULT_LAYOUT.sidebar}px`);
  });
});

describe("App split view", () => {
  it("pairs the chart with the footprint canvas and a splitter between them", () => {
    useStore.setState({ view: "split" }); render(<App />); expect(screen.getByText("footprint-canvas")).toBeTruthy(); expect(screen.getByText("price-chart:true").closest("section")!.parentElement!.style.height).toBe("360px");
    const chart = sep("Resize height")[0]; expect(chart.getAttribute("aria-valuenow")).toBe("360"); nudge(chart, "ArrowDown"); expect(screen.getByText("price-chart:true").closest("section")!.parentElement!.style.height).toBe("370px");
  });

  it("shows the footprint only in the split view", () => {
    useStore.setState({ view: "footprint" }); render(<App />); expect(screen.queryByText("footprint-canvas")).toBeNull(); expect(screen.getByText("price-chart:true").closest("section")!.parentElement!.style.height).toBe("");
  });
});
