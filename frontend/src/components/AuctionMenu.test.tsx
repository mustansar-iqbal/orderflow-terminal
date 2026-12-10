// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../../test/dom";
import { getS, useSettings } from "../lib/settings/store";
import { useUi } from "../lib/ui";
import AuctionMenu from "./AuctionMenu";

const open = () => fireEvent.click(screen.getByText("Profile ▾"));
beforeEach(() => { useSettings.getState().resetAll(); useUi.setState({ settings: false, settingsQuery: "" }); });

describe("AuctionMenu", () => {
  it("is closed by default; the trigger reflects whether any profile/level is on", () => {
    render(<AuctionMenu onFixVisible={vi.fn()} onAnchorVwap={vi.fn()} />);
    const trg = screen.getByText("Profile ▾");
    expect(screen.queryByText("Visible range")).toBeNull(); expect(trg.getAttribute("aria-expanded")).toBe("false");
    const wasOn = ["vp.visible", "vp.session", "vp.composite", "vp.fixed", "vp.developing", "vp.hvn", "vp.lvn", "lv.pd", "lv.pw", "lv.sess", "lv.ib", "lv.or", "lv.avwap"].some((k) => getS<boolean>(k));
    expect(trg.getAttribute("aria-pressed")).toBe(String(wasOn));
    act(() => useSettings.getState().set("lv.pd", true));
    expect(trg.getAttribute("aria-pressed")).toBe("true"); expect(trg.className).toContain("violet");
    open(); expect(trg.getAttribute("aria-expanded")).toBe("true");
  });
  it("checkboxes write straight to settings, including the per-candle footprint mode", () => {
    render(<AuctionMenu onFixVisible={vi.fn()} onAnchorVwap={vi.fn()} />); open();
    const box = (label: string) => screen.getByText(label).querySelector("input") as HTMLInputElement;
    fireEvent.click(box("HVN")); expect(getS<boolean>("vp.hvn")).toBe(true);
    fireEvent.click(box("Prev day H/L")); expect(getS<boolean>("lv.pd")).toBe(true);
    fireEvent.click(box("Per-candle")); expect(getS("fp.mode")).toBe("profile"); expect(box("Per-candle").checked).toBe(true);
    fireEvent.click(box("Per-candle")); expect(getS("fp.mode")).toBe("bidask");
  });
  it("action buttons call back and flip their setting; Settings… closes the menu and opens settings filtered to vp.", () => {
    const fix = vi.fn(), anchor = vi.fn();
    render(<AuctionMenu onFixVisible={fix} onAnchorVwap={anchor} />); open();
    fireEvent.click(screen.getByText("Fix to visible")); expect(fix).toHaveBeenCalled(); expect(getS<boolean>("vp.fixed")).toBe(true);
    fireEvent.click(screen.getByText("Anchor VWAP here")); expect(anchor).toHaveBeenCalled(); expect(getS<boolean>("lv.avwap")).toBe(true);
    fireEvent.click(screen.getByText("Settings…"));
    expect(screen.queryByText("Visible range")).toBeNull(); expect(useUi.getState().settings).toBe(true); expect(useUi.getState().settingsQuery).toBe("vp.");
  });
  it("closes on an outside mousedown but not on one inside, and the trigger toggles", () => {
    render(<AuctionMenu onFixVisible={vi.fn()} onAnchorVwap={vi.fn()} />); open();
    fireEvent.mouseDown(screen.getByText("Visible range")); expect(screen.queryByText("Visible range")).not.toBeNull();
    fireEvent.mouseDown(document.body); expect(screen.queryByText("Visible range")).toBeNull();
    open(); open(); expect(screen.queryByText("Visible range")).toBeNull();
  });
});
