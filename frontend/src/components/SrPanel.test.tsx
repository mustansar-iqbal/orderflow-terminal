// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import "../../test/dom";
import { resetStore, zone, zoneMsg } from "../../test/fixtures";
import { useStore } from "../store";
import SrPanel from "./SrPanel";

beforeEach(resetStore);

const msg = () => zoneMsg({ ts: Date.now(), zones: [
  zone({ id: "a", lo: 99, hi: 101, kind: "S", score: 70, dist_pct: -0.4 }),
  zone({ id: "b", lo: 110, hi: 112, kind: "R", score: 90, dist_pct: 10, status: "invalidated", evidence: { book: null, trades: null, liq: null, history: null, profile: null },
    components: { ...zone().components, book: { ...zone().components.book, available: false, contrib: 0 }, trades: { ...zone().components.trades, available: false, contrib: 0 }, liq: { ...zone().components.liq, available: false, contrib: 0 }, history: { ...zone().components.history, available: false, contrib: 0 } } }),
] });
const order = (c: HTMLElement) => [...c.querySelectorAll("button.w-full")].map((b) => b.textContent!.slice(0, 12));

describe("SrPanel", () => {
  it("waits for the engine when there is no zone message", () => {
    render(<SrPanel />); expect(screen.getByText(/Waiting for the confluence engine/)).toBeTruthy();
  });
  it("lists zones best-score first with distance sign, type, invalidated flag and source summary (or a dash)", () => {
    useStore.setState({ zones: msg() });
    const { container } = render(<SrPanel />);
    const rows = [...container.querySelectorAll("button.w-full")];
    expect(rows).toHaveLength(2); expect(rows[0].textContent).toContain("110.00 – 112.00 ⚠"); expect(rows[0].textContent).toContain("+10.00%"); expect(rows[0].textContent).toContain("Potential Resistance"); expect(rows[0].textContent).toContain("—");
    expect(rows[1].textContent).toContain("-0.40%"); expect(rows[1].textContent).toContain("Potential Support");
    expect(container.textContent).toContain("Liquidations are incomplete");
  });
  it("sort + filter selectors reorder / narrow, with an explanatory empty state", () => {
    useStore.setState({ zones: msg() });
    const { container } = render(<SrPanel />);
    fireEvent.change(screen.getByLabelText("Sort zones"), { target: { value: "near" } }); expect(order(container)[0]).toContain("99.00");
    fireEvent.click(screen.getByText("Support only")); expect(order(container)).toHaveLength(1);
    fireEvent.click(screen.getByText("Resistance only")); expect(order(container)).toHaveLength(1); expect(screen.getByText("Resistance only").getAttribute("aria-pressed")).toBe("true");
    act(() => useStore.setState({ zones: { ...msg(), zones: [] } })); expect(screen.getByText(/No zone reaches the minimum confluence score \(resistance filter\)/)).toBeTruthy();
    fireEvent.click(screen.getByText("All zones"));
  });
  it("clicking a zone selects it and toggles its evidence trail", () => {
    useStore.setState({ zones: msg() });
    const { container } = render(<SrPanel />);
    const first = container.querySelector("button.w-full")!;
    fireEvent.click(first); expect(useStore.getState().srSel).toBe("b"); expect(container.textContent).toContain("score = Σ(renormalised weight"); expect(first.parentElement!.className).toContain("bg-accent/10");
    fireEvent.click(first); expect(container.textContent).not.toContain("score = Σ(renormalised weight");
    fireEvent.click(container.querySelectorAll("button.w-full")[1]); expect(container.textContent).toContain("score = Σ");
  });
  it("source chips show availability; freshness label turns STALE past 6s", () => {
    useStore.setState({ zones: msg() });
    const { container } = render(<SrPanel />);
    expect(container.textContent).toMatch(/upd \d+s ago/); expect(container.querySelector(".line-through")!.textContent).toBe("Volume profile");
    act(() => useStore.setState({ zones: { ...msg(), ts: Date.now() - 30_000 } })); expect(container.textContent).toMatch(/STALE \d+s/);
  });
});
