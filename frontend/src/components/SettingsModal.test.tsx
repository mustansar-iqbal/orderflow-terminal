// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../../test/dom";
import { resetStore } from "../../test/fixtures";
import { CATS, DEFS } from "../lib/settings/defs";
import { getS, useSettings } from "../lib/settings/store";
import { useUi } from "../lib/ui";
import { useStore } from "../store";
import SettingsModal from "./SettingsModal";

const openModal = (q = "") => { act(() => useUi.getState().open("settings", q)); return render(<SettingsModal />); };
const nav = (c: string) => fireEvent.click(within(screen.getByRole("navigation")).getByText(c));
const control = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const row = (label: string) => screen.getByText(label, { exact: false }).closest("div.flex.items-center.gap-3") as HTMLElement;
const search = () => screen.getByPlaceholderText("Search all settings…") as HTMLInputElement;
const footer = (label: string) => screen.getByText(label, { selector: "span" }).parentElement as HTMLElement;

beforeEach(() => {
  resetStore();
  useSettings.setState({ presets: {}, activePreset: "" });
  useSettings.getState().resetAll();
  useUi.setState({ settings: false, settingsQuery: "" });
  vi.restoreAllMocks();
});

describe("visibility and navigation", () => {
  it("renders nothing while closed", () => {
    const { container } = render(<SettingsModal />);
    expect(container.innerHTML).toBe("");
  });

  it("opens on the first category, hides `hidden` settings and switches category from the nav", () => {
    openModal();
    expect(screen.getByRole("dialog", { name: "Settings" })).toBeTruthy();
    expect(screen.getByText("Reset category")).toBeTruthy();
    expect(control("Up candle colour")).toBeTruthy();
    nav("Footprint");
    expect(control("Cell opacity")).toBeTruthy(); expect(screen.queryByLabelText("Up candle colour")).toBeNull();
    nav("Workspace & Layout");
    expect(screen.queryByLabelText("Bottom tab")).toBeNull(); // hidden def
    for (const c of CATS) { nav(c); expect(screen.getAllByText(c, { selector: "b" })).toHaveLength(1); }
  });

  it("starts from the query passed to useUi.open and cancels it when a category is picked", () => {
    openModal("liquidation");
    expect(search().value).toBe("liquidation");
    expect(screen.getByText(/Results for “liquidation”/)).toBeTruthy();
    expect(screen.queryByText("Reset category")).toBeNull();
    nav("Footprint");
    expect(search().value).toBe(""); expect(screen.getByText("Reset category")).toBeTruthy();
  });

  it("closes from the ✕ button and from a backdrop click but not from a click inside the dialog", () => {
    openModal();
    fireEvent.mouseDown(screen.getByRole("dialog")); expect(useUi.getState().settings).toBe(true);
    fireEvent.mouseDown(screen.getByRole("dialog").parentElement!); expect(useUi.getState().settings).toBe(false);
    act(() => useUi.getState().open("settings"));
    fireEvent.click(screen.getByLabelText("Close")); expect(useUi.getState().settings).toBe(false);
  });
});

describe("search and stage filter", () => {
  it("searches across categories by label/description/key, shows the category, and reports no match", () => {
    openModal();
    fireEvent.change(search(), { target: { value: "  FORCEORDER " } });
    expect(screen.getByText(/Results for “ {1,2}FORCEORDER ”/)).toBeTruthy();
    expect(within(row("Alert on single liquidation")).getByText(/Liquidations ·/)).toBeTruthy();
    fireEvent.change(search(), { target: { value: "liq.alertUsd" } });
    expect(screen.getByText(/\(1\)/)).toBeTruthy();
    fireEvent.change(search(), { target: { value: "zzzzzz-nothing" } });
    expect(screen.getByText("No settings match.")).toBeTruthy();
  });

  it("filters by stage and toggles stages off again", () => {
    openModal();
    nav("Liquidations");
    const alerts = screen.getByRole("button", { name: "Alerts" });
    expect(alerts.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(alerts);
    expect(alerts.getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByLabelText("Liquidation markers")).toBeNull(); expect(control("Alert on single liquidation ≥ (USD, 0 = off)")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Data" }));
    expect(control("Observed liquidations kept in memory")).toBeTruthy();
    fireEvent.click(alerts); fireEvent.click(screen.getByRole("button", { name: "Data" }));
    expect(control("Liquidation markers")).toBeTruthy();
  });
});

describe("controls", () => {
  it("bool: toggles, marks the row as changed and resets that row to its default", () => {
    openModal();
    const r = row("Volume histogram");
    expect(within(r).queryByTitle("Changed from default")).toBeNull();
    expect((within(r).getByTitle("Reset to default") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(control("Volume histogram"));
    expect(getS("chart.volume")).toBe(false); expect(control("Volume histogram").checked).toBe(false);
    expect(within(r).getByTitle("Changed from default")).toBeTruthy();
    fireEvent.click(within(r).getByTitle("Reset to default"));
    expect(getS("chart.volume")).toBe(true); expect(within(r).queryByTitle("Changed from default")).toBeNull();
  });

  it("select: stores the chosen option", () => {
    openModal();
    fireEvent.change(control("Header / price-line source"), { target: { value: "mark" } });
    expect(getS("price.source")).toBe("mark"); expect(control("Header / price-line source").value).toBe("mark");
  });

  it("color: stores the picked colour", () => {
    openModal();
    fireEvent.change(control("Up candle colour"), { target: { value: "#112233" } });
    expect(getS("chart.up")).toBe("#112233");
  });

  it("range: shows the value and stores a numeric change", () => {
    openModal(); nav("Footprint");
    fireEvent.change(control("Cell opacity"), { target: { value: "0.8" } });
    expect(getS("fp.opacity")).toBe(0.8); expect(within(row("Cell opacity")).getByText("0.8")).toBeTruthy();
  });

  it("num: stores valid numbers, ignores blank and non-finite input", () => {
    openModal(); nav("Liquidations");
    const inp = control("Alert on single liquidation ≥ (USD, 0 = off)");
    fireEvent.change(inp, { target: { value: "250000" } }); expect(getS("liq.alertUsd")).toBe(250000);
    fireEvent.change(inp, { target: { value: "" } }); expect(getS("liq.alertUsd")).toBe(250000);
    Object.defineProperty(inp, "valueAsNumber", { configurable: true, get: () => NaN });
    fireEvent.change(inp, { target: { value: "7" } }); expect(getS("liq.alertUsd")).toBe(250000);
  });

  it("multi: adds and removes options", () => {
    openModal(); nav("Large Trades");
    const buy = screen.getByLabelText("Buy (aggressor)") as HTMLInputElement, sell = screen.getByLabelText("Sell (aggressor)") as HTMLInputElement;
    expect(buy.checked && sell.checked).toBe(true);
    fireEvent.click(buy); expect(getS("lt.sides")).toEqual(["sell"]); expect(buy.checked).toBe(false);
    fireEvent.click(buy); expect(getS("lt.sides")).toEqual(["sell", "buy"]);
  });

  it("bridged settings read and write the underlying store", () => {
    openModal(); nav("Liquidations");
    expect(control("Liquidation markers").checked).toBe(true);
    fireEvent.click(control("Liquidation markers"));
    expect(useStore.getState().liqOverlays.markers).toBe(false); expect(control("Liquidation markers").checked).toBe(false);
    act(() => useStore.setState({ liqs: [], liqMax: 500 }));
    expect(control("Observed liquidations kept in memory").value).toBe("500");
    fireEvent.change(control("Observed liquidations kept in memory"), { target: { value: "1500" } });
    expect(useStore.getState().liqMax).toBe(1500);
  });
});

describe("defaults", () => {
  it("falls back to the definition default when no value is stored", () => {
    act(() => useSettings.setState({ values: {} }));
    openModal();
    expect(control("Volume histogram").checked).toBe(true);
  });

  it("treats a multi-select with neither a stored value nor a default as nothing selected", () => {
    const d = DEFS.find((x) => x.key === "lt.sides")!, saved = d.def;
    try {
      d.def = undefined as unknown as typeof d.def;
      act(() => useSettings.setState({ values: {} }));
      openModal(); nav("Large Trades");
      expect((screen.getByLabelText("Buy (aggressor)") as HTMLInputElement).checked).toBe(false);
    } finally { d.def = saved; }
  });
});

describe("resets", () => {
  it("Reset category asks first and only resets that category", () => {
    openModal();
    fireEvent.click(control("Volume histogram")); fireEvent.change(control("Up candle colour"), { target: { value: "#112233" } });
    useSettings.getState().set("fp.opacity", 0.9);
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false);
    fireEvent.click(screen.getByText("Reset category"));
    expect(confirm).toHaveBeenCalledWith("Reset “Chart Settings” to defaults?"); expect(getS("chart.volume")).toBe(false);
    confirm.mockReturnValueOnce(true); fireEvent.click(screen.getByText("Reset category"));
    expect(getS("chart.volume")).toBe(true); expect(getS("chart.up")).toBe("#0ecb81"); expect(getS("fp.opacity")).toBe(0.9);
  });

  it("Reset all asks first and restores every default", () => {
    openModal();
    useSettings.getState().set("fp.opacity", 0.9); act(() => useSettings.setState({ activePreset: "Scalping" }));
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false);
    fireEvent.click(screen.getByText("Reset all")); expect(getS("fp.opacity")).toBe(0.9);
    confirm.mockReturnValueOnce(true); fireEvent.click(screen.getByText("Reset all"));
    expect(getS("fp.opacity")).toBe(DEFS.find((d) => d.key === "fp.opacity")!.def); expect(useSettings.getState().activePreset).toBe("");
  });
});

describe("presets", () => {
  it("applies a preset from the dropdown and ignores 'Custom'", () => {
    openModal();
    const sel = footer("Presets").querySelector("select")!;
    fireEvent.change(sel, { target: { value: "Clean Chart" } });
    expect(useSettings.getState().activePreset).toBe("Clean Chart"); expect(getS("cvd.show")).toBe(false);
    fireEvent.change(sel, { target: { value: "" } }); expect(useSettings.getState().activePreset).toBe("Clean Chart");
  });

  it("saves the workspace under a typed name; Save is disabled until a name exists; the saved preset can be reverted", () => {
    openModal();
    const save = screen.getByText("Save preset") as HTMLButtonElement, revert = screen.getByText("Revert / delete") as HTMLButtonElement, name = screen.getByPlaceholderText("Save as…") as HTMLInputElement;
    expect(save.disabled).toBe(true); expect(revert.disabled).toBe(true);
    fireEvent.change(name, { target: { value: "   " } }); expect(save.disabled).toBe(true);
    fireEvent.change(name, { target: { value: "Mine" } }); expect(save.disabled).toBe(false);
    fireEvent.click(save);
    expect(Object.keys(useSettings.getState().presets)).toEqual(["Mine"]); expect(useSettings.getState().activePreset).toBe("Mine"); expect(name.value).toBe("");
    expect(revert.disabled).toBe(false);
    fireEvent.click(revert);
    expect(useSettings.getState().presets).toEqual({}); expect(useSettings.getState().activePreset).toBe("");
  });
});

describe("export / import", () => {
  const importFile = async (text: string | null) => {
    const input = document.querySelector("input[type=file]") as HTMLInputElement;
    fireEvent.change(input, { target: { files: text === null ? [] : [{ text: () => Promise.resolve(text) }] } });
  };

  it("exports the settings as a JSON download", () => {
    openModal();
    const url = vi.fn(() => "blob:settings"), revoke = vi.fn();
    Object.assign(URL, { createObjectURL: url, revokeObjectURL: revoke });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    fireEvent.click(screen.getByText("Export"));
    expect(url).toHaveBeenCalledOnce(); expect((url.mock.calls[0] as unknown as [Blob])[0].type).toBe("application/json");
    expect(click).toHaveBeenCalledOnce(); expect((click.mock.contexts[0] as HTMLAnchorElement).download).toBe("orderflow-settings.json");
    expect(revoke).toHaveBeenCalledWith("blob:settings");
  });

  it("Import opens the file chooser", () => {
    openModal();
    const click = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
    fireEvent.click(screen.getByText("Import"));
    expect(click).toHaveBeenCalledOnce(); expect((click.mock.contexts[0] as HTMLInputElement).type).toBe("file");
  });

  it("imports a valid file and reports success", async () => {
    openModal();
    await importFile(JSON.stringify({ kind: "of-settings", values: { "chart.volume": false } }));
    await waitFor(() => expect(screen.getByText("Imported")).toBeTruthy());
    expect(getS("chart.volume")).toBe(false);
  });

  it("reports why an import failed and does nothing when no file was chosen", async () => {
    openModal();
    await importFile("{\"kind\":\"other\"}");
    await waitFor(() => expect(screen.getByText("Import failed: not a settings export")).toBeTruthy());
    await importFile("not json");
    await waitFor(() => expect(screen.getByText(/^Import failed: /).textContent).not.toContain("not a settings export"));
    await importFile(null);
    expect(screen.getByText(/^Import failed: /)).toBeTruthy();
  });
});
