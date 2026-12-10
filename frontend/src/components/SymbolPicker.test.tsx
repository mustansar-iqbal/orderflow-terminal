// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../../test/dom";
import { resetStore } from "../../test/fixtures";
import { useStore, type SymbolMeta } from "../store";
import SymbolPicker from "./SymbolPicker";

const h = vi.hoisted(() => ({ subscribe: vi.fn() }));
vi.mock("../ws", () => ({ subscribe: h.subscribe }));

const sym = (base: string, quote = "USDT"): SymbolMeta => ({ symbol: base + quote, base, tick_size: 0.1, price_precision: 2, qty_precision: 3 });
beforeEach(() => {
  resetStore(); h.subscribe.mockClear();
  Element.prototype.scrollIntoView = vi.fn();
  useStore.setState({ symbol: "BTCUSDT", interval: "5m", symbols: [sym("BTC"), sym("ETH"), sym("SOL"), sym("SOLO"), sym("ASOL"), sym("DOGE")] });
});
const openIt = () => { fireEvent.click(screen.getByLabelText("Symbol")); return screen.getByLabelText("Search symbol"); };
const names = () => screen.queryAllByRole("option").map((o) => o.firstChild!.textContent);

describe("SymbolPicker", () => {
  it("is closed until clicked, then lists symbols and toggles shut", () => {
    render(<SymbolPicker />);
    expect(screen.getByLabelText("Symbol").getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("listbox")).toBeNull();
    openIt();
    expect(names()).toEqual(["BTC", "ETH", "SOL", "SOLO", "ASOL", "DOGE"]);
    expect(screen.getByLabelText("Symbol").getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("option", { selected: true }).textContent).toContain("BTCUSDT");
    fireEvent.click(screen.getByLabelText("Symbol")); expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("caps the unfiltered list at 200 rows", () => {
    useStore.setState({ symbols: Array.from({ length: 250 }, (_, i) => sym(`C${i}`)) });
    render(<SymbolPicker />); openIt();
    expect(names()).toHaveLength(200);
  });

  it("filters case-insensitively with base-prefix matches ranked first; shows No match", () => {
    render(<SymbolPicker />);
    const input = openIt();
    fireEvent.change(input, { target: { value: " sol " } });
    expect(names()).toEqual(["SOL", "SOLO", "ASOL"]);
    fireEvent.change(input, { target: { value: "zzz" } });
    expect(names()).toEqual([]); expect(screen.getByText("No match")).toBeTruthy();
  });

  it("navigates with arrows (clamped) and picks with Enter; hover moves highlight; other keys are ignored", () => {
    render(<SymbolPicker />);
    const input = openIt();
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(screen.getAllByRole("option")[0].className).toContain("bg-line");
    fireEvent.keyDown(input, { key: "ArrowDown" }); fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(screen.getAllByRole("option")[2].className).toContain("bg-line");
    for (let i = 0; i < 10; i++) fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(screen.getAllByRole("option")[5].className).toContain("bg-line");
    fireEvent.keyDown(input, { key: "ArrowUp" }); expect(screen.getAllByRole("option")[4].className).toContain("bg-line");
    fireEvent.keyDown(input, { key: "a" }); expect(screen.getByRole("listbox")).toBeTruthy();
    fireEvent.mouseEnter(screen.getAllByRole("option")[1]); expect(screen.getAllByRole("option")[1].className).toContain("bg-line");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(h.subscribe).toHaveBeenCalledWith("ETHUSDT", "5m", 1);
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("Enter with no rows does nothing; Escape closes", () => {
    render(<SymbolPicker />);
    const input = openIt();
    fireEvent.change(input, { target: { value: "zzz" } });
    fireEvent.keyDown(input, { key: "Enter" }); expect(h.subscribe).not.toHaveBeenCalled(); expect(screen.getByRole("listbox")).toBeTruthy();
    fireEvent.keyDown(input, { key: "Escape" }); expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("clicking the current symbol closes without resubscribing; clicking another subscribes", () => {
    render(<SymbolPicker />);
    openIt(); fireEvent.click(screen.getAllByRole("option")[0]); expect(h.subscribe).not.toHaveBeenCalled(); expect(screen.queryByRole("listbox")).toBeNull();
    openIt(); fireEvent.click(screen.getByText("DOGEUSDT")); expect(h.subscribe).toHaveBeenCalledWith("DOGEUSDT", "5m", 1);
  });

  it("closes on an outside mousedown but not on one inside", () => {
    render(<SymbolPicker />);
    const input = openIt();
    fireEvent.mouseDown(input); expect(screen.getByRole("listbox")).toBeTruthy();
    fireEvent.mouseDown(document.body); expect(screen.queryByRole("listbox")).toBeNull();
  });
});
