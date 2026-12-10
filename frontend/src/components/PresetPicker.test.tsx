// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../../test/dom";
import { BUILTIN_PRESETS, useSettings } from "../lib/settings/store";
import { useUi } from "../lib/ui";
import PresetPicker from "./PresetPicker";

beforeEach(() => { useSettings.setState({ presets: {}, activePreset: "" }); useUi.setState({ settings: false }); });

describe("PresetPicker", () => {
  it("lists custom + every built-in preset and marks saved overrides with a pencil", () => {
    useSettings.setState({ presets: { Scalping: { values: {} }, Mine: { values: {} } } });
    render(<PresetPicker />);
    const opts = Array.from(screen.getByLabelText("Workspace preset").querySelectorAll("option")).map((o) => o.textContent);
    expect(opts[0]).toBe("Preset: custom");
    expect(opts).toContain("Scalping ✎"); expect(opts).toContain("Mine ✎"); expect(opts).toContain("Clean Chart");
    expect(opts).toHaveLength(1 + Object.keys(BUILTIN_PRESETS).length + 1);
  });

  it("applies a chosen preset but ignores the empty 'custom' option", () => {
    const apply = vi.fn(); useSettings.setState({ applyPreset: apply });
    render(<PresetPicker />);
    const sel = screen.getByLabelText("Workspace preset");
    fireEvent.change(sel, { target: { value: "Scalping" } }); expect(apply).toHaveBeenCalledWith("Scalping");
    apply.mockClear();
    act(() => useSettings.setState({ activePreset: "Scalping" }));
    fireEvent.change(sel, { target: { value: "" } }); expect(apply).not.toHaveBeenCalled();
  });

  it("saves under the prompted name (prefilled with the active preset), skipping cancel and blank", () => {
    const save = vi.fn(); useSettings.setState({ savePreset: save, activePreset: "Scalping" });
    const prompt = vi.spyOn(window, "prompt");
    render(<PresetPicker />);
    prompt.mockReturnValueOnce("  My layout "); fireEvent.click(screen.getByText("Save"));
    expect(prompt).toHaveBeenCalledWith("Save workspace preset as", "Scalping"); expect(save).toHaveBeenCalledWith("  My layout ");
    save.mockClear();
    prompt.mockReturnValueOnce(null); fireEvent.click(screen.getByText("Save"));
    prompt.mockReturnValueOnce("   "); fireEvent.click(screen.getByText("Save"));
    expect(save).not.toHaveBeenCalled();
    act(() => useSettings.setState({ activePreset: "" }));
    prompt.mockReturnValueOnce(null); fireEvent.click(screen.getByText("Save"));
    expect(prompt).toHaveBeenLastCalledWith("Save workspace preset as", "");
  });

  it("opens the settings modal", () => {
    render(<PresetPicker />);
    fireEvent.click(screen.getByText("⚙ Settings"));
    expect(useUi.getState().settings).toBe(true);
  });
});
