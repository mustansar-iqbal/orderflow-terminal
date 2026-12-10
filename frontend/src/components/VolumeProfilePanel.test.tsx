// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import "../../test/dom";
import { fpCandle, klines, resetStore } from "../../test/fixtures";
import { useSettings } from "../lib/settings/store";
import { live } from "../store";
import VolumeProfilePanel from "./VolumeProfilePanel";

beforeEach(() => { resetStore(); useSettings.getState().resetAll(); useSettings.getState().set("vp.panelSource", "session"); });

describe("VolumeProfilePanel", () => {
  it("explains missing coverage", () => {
    const { container } = render(<VolumeProfilePanel />);
    expect(container.textContent).toContain("no executed-trade coverage in this range yet");
  });
  it("candles that hold no volume read 'No volume.'", () => {
    const k = klines(2); live.klines = k; live.fp.set(k[0][0], fpCandle(k[0][0], [[1000, 0, 0]]));
    const { container } = render(<VolumeProfilePanel />);
    expect(container.textContent).toBe("No volume.");
  });
  it("draws POC / VA header and one bar per price bucket, POC row highlighted, sells in red and buys in green", () => {
    const k = klines(3); live.klines = k; live.tick = 0.1;
    for (const c of k) live.fp.set(c[0], fpCandle(c[0], [...Array.from({ length: 120 }, (_, i): [number, number, number] => [1000 + i, i === 60 ? 50 : 1, i === 60 ? 50 : 2]), [1300, 0, 0]]));
    const { container } = render(<VolumeProfilePanel />);
    expect(container.textContent).toContain("Current session · 3 candles"); expect(container.textContent).toMatch(/POC 106\.\d+/); expect(container.textContent).toMatch(/VAH .* · VAL .* · Vol/);
    expect(container.querySelectorAll(".h-4").length).toBeGreaterThan(1); expect(container.querySelectorAll(".bg-accent\\/10")).toHaveLength(1);
    expect(container.querySelector(".bg-down")).toBeTruthy(); expect(container.querySelector(".bg-up")).toBeTruthy();
    expect(container.querySelectorAll("[style*='opacity: 0.5']").length).toBeGreaterThan(0); // outside the value area
  });
});
