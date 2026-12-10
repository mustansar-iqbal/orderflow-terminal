// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../../test/dom";
import { resetStore } from "../../test/fixtures";
import { makeDrawing, useDrawings } from "../lib/drawings/store";
import { SCOPE_ALL, type Drawing } from "../lib/drawings/tools";
import { useTool } from "../lib/drawings/ui";
import { getS, useSettings } from "../lib/settings/store";
import { useStore } from "../store";
import DrawingToolbar from "./DrawingToolbar";

const pts = [{ t: 1, p: 1 }, { t: 2, p: 2 }];
const add = (tool: string, over: Partial<Drawing> = {}) => { const d = { ...makeDrawing(tool, pts, "5m"), ...over }; act(() => useDrawings.getState().add(d)); return d; };
const list = () => useDrawings.getState().list();
const btn = (title: string) => screen.getByTitle(title) as HTMLButtonElement;
const MORE = "More: undo, redo, style, order, clear";
const openMore = () => fireEvent.click(btn(MORE));
const item = (re: RegExp | string, root: HTMLElement = document.body) => within(root).getByRole("button", { name: re }) as HTMLButtonElement;
const editor = () => document.querySelector(".w-72") as HTMLElement;
const num = (min: string, max: string) => editor().querySelector(`input[type=number][min="${min}"][max="${max}"]`) as HTMLInputElement;
const color = (i: number) => editor().querySelectorAll("input[type=color]")[i] as HTMLInputElement;
const openStyle = () => { openMore(); fireEvent.click(item(/^Style of selected/)); };

beforeEach(() => {
  resetStore();
  useDrawings.setState({ db: { active: {}, sets: {} }, selected: [], past: [], future: [], clipboard: [], hideAll: false, lockAll: false });
  act(() => useDrawings.getState().setSymbol("BTCUSDT"));
  useTool.setState({ tool: null });
  useStore.setState({ interval: "5m" });
  useSettings.getState().set("draw.magnet", "off");
});

describe("rail", () => {
  it("opens one category flyout at a time, picks and toggles a tool, and shows the active-tool hint", () => {
    render(<DrawingToolbar />);
    fireEvent.click(btn("Lines"));
    expect(screen.getByText("Trend Line")).toBeTruthy(); expect(screen.getByText("Alt+T")).toBeTruthy();
    fireEvent.click(btn("Fibonacci")); expect(screen.queryByText("Trend Line")).toBeNull(); expect(screen.getByText("Fib Retracement")).toBeTruthy();
    fireEvent.click(btn("Fibonacci")); expect(screen.queryByText("Fib Retracement")).toBeNull();
    fireEvent.click(btn("Lines")); fireEvent.click(screen.getByText("Trend Line"));
    expect(useTool.getState().tool).toBe("trend"); expect(screen.queryByText("Trend Line", { selector: "button" })).toBeNull();
    expect(screen.getByText(/2 point\(s\): click each anchor or press-drag/)).toBeTruthy();
    expect(btn("Lines").className).toContain("text-accent"); expect(btn("Cursor — select / edit (Esc)").className).not.toContain("text-accent");
    fireEvent.click(btn("Lines")); fireEvent.click(screen.getByText("Trend Line", { selector: "button" })); // re-pick = deselect
    expect(useTool.getState().tool).toBeNull();
    fireEvent.click(btn("Annotation")); fireEvent.click(screen.getByText("Brush"));
    expect(screen.getByText(/press and drag/)).toBeTruthy();
    fireEvent.click(btn("Cursor — select / edit (Esc)")); expect(useTool.getState().tool).toBeNull();
  });

  it("closes an open flyout on an outside press but not on a press inside the rail", () => {
    render(<DrawingToolbar />);
    fireEvent.click(btn("Lines"));
    fireEvent.mouseDown(btn("Lines")); expect(screen.getByText("Trend Line")).toBeTruthy();
    fireEvent.mouseDown(document.body); expect(screen.queryByText("Trend Line")).toBeNull();
  });

  it("cycles the magnet off → weak → strong → off", () => {
    render(<DrawingToolbar />);
    for (const next of ["weak", "strong", "off"]) { fireEvent.click(screen.getByText("Mag")); expect(getS("draw.magnet")).toBe(next); }
    fireEvent.click(screen.getByText("Mag")); expect(screen.getByText("Mag").className).toContain("text-accent");
  });

  it("lock-all, hide-all and delete-selected act on the store; Del is disabled with no selection", () => {
    render(<DrawingToolbar />);
    expect(btn("Remove selected (Del)").disabled).toBe(true);
    fireEvent.click(btn("Lock every drawing against edits")); expect(useDrawings.getState().lockAll).toBe(true); expect(btn("Lock every drawing against edits").className).toContain("text-accent");
    fireEvent.click(btn("Hide/show all drawings (data is kept)")); expect(useDrawings.getState().hideAll).toBe(true);
    add("trend"); expect(btn("Remove selected (Del)").disabled).toBe(false);
    fireEvent.click(btn("Remove selected (Del)")); expect(list()).toHaveLength(0);
  });
});

describe("more menu", () => {
  it("disables selection / history actions when there is nothing to act on", () => {
    render(<DrawingToolbar />); openMore();
    for (const n of [/^Undo/, /^Redo/, /^Style of selected/, /^Duplicate/, /^Bring to front/, /^Send to back/, /^Remove all/]) expect(item(n).disabled, String(n)).toBe(true);
  });

  it("undo / redo / duplicate / order / style act on drawings and close the menu", () => {
    const a = add("trend"), b = add("hline");
    render(<DrawingToolbar />); openMore();
    fireEvent.click(item(/^Undo/)); expect(list()).toHaveLength(1); expect(screen.queryByText(/^Redo/)).toBeNull();
    openMore(); fireEvent.click(item(/^Redo/)); expect(list()).toHaveLength(2);
    act(() => useDrawings.getState().select([a.id])); openMore(); fireEvent.click(item(/^Duplicate/)); expect(list()).toHaveLength(3);
    act(() => useDrawings.getState().select([a.id])); openMore(); fireEvent.click(item(/^Bring to front/)); expect(list().at(-1)!.id).toBe(a.id);
    openMore(); fireEvent.click(item(/^Send to back/)); expect(list()[0].id).toBe(a.id);
    expect(b.id).toBeTruthy();
  });

  it("Remove all asks for confirmation and mentions the set name", () => {
    add("trend"); add("hline");
    render(<DrawingToolbar />);
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false);
    openMore(); fireEvent.click(item(/^Remove all \(2\)/));
    expect(confirm).toHaveBeenCalledWith('Remove all 2 drawings in set "Default"?'); expect(list()).toHaveLength(2);
    confirm.mockReturnValueOnce(true); openMore(); fireEvent.click(item(/^Remove all/)); expect(list()).toHaveLength(0);
  });

  it("toggles the sets row", () => {
    render(<DrawingToolbar />);
    openMore(); fireEvent.click(item("Sets / export / import…")); expect(screen.getByText(/in set/)).toBeTruthy();
    openMore(); fireEvent.click(item("Hide sets / export")); expect(screen.queryByText(/in set/)).toBeNull();
  });

  it("closes the more menu on toggle", () => {
    render(<DrawingToolbar />);
    openMore(); expect(screen.getByText(/^Undo/)).toBeTruthy(); openMore(); expect(screen.queryByText(/^Undo/)).toBeNull();
  });
});

describe("drawing sets", () => {
  const sets = () => { render(<DrawingToolbar />); openMore(); fireEvent.click(item("Sets / export / import…")); };
  const select = () => screen.getByText("Set").parentElement!.querySelector("select") as HTMLSelectElement;

  it("creates, switches, renames and deletes sets (Default cannot be deleted)", () => {
    sets();
    const prompt = vi.spyOn(window, "prompt");
    expect(item("Delete set").disabled).toBe(true);
    prompt.mockReturnValueOnce(null); fireEvent.click(item("+")); expect(select().options).toHaveLength(1);
    prompt.mockReturnValueOnce("Swing"); fireEvent.click(item("+"));
    expect(Array.from(select().options).map((o) => o.value)).toEqual(["Default", "Swing"]); expect(select().value).toBe("Swing");
    fireEvent.change(select(), { target: { value: "Default" } }); expect(useDrawings.getState().setName()).toBe("Default");
    fireEvent.change(select(), { target: { value: "Swing" } });
    prompt.mockReturnValueOnce("Renamed"); fireEvent.click(item("Rename")); expect(select().value).toBe("Renamed");
    prompt.mockReturnValueOnce(""); fireEvent.click(item("Rename")); expect(select().value).toBe("Renamed");
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false);
    fireEvent.click(item("Delete set")); expect(select().value).toBe("Renamed");
    confirm.mockReturnValueOnce(true); fireEvent.click(item("Delete set")); expect(select().value).toBe("Default");
    expect(screen.getByText("0 in set")).toBeTruthy();
  });

  it("exports the active set as a JSON download", () => {
    add("trend"); sets();
    Object.assign(URL, { createObjectURL: vi.fn(() => "blob:d"), revokeObjectURL: vi.fn() });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    fireEvent.click(item("Export"));
    expect(click).toHaveBeenCalledOnce(); expect((click.mock.contexts[0] as HTMLAnchorElement).download).toBe("drawings-BTCUSDT-Default.json");
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:d"); expect(screen.getByText("1 in set")).toBeTruthy();
  });

  it("imports a file, shows a message that disappears, reports failures and ignores an empty selection", async () => {
    sets();
    const click = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
    fireEvent.click(item("Import")); expect(click).toHaveBeenCalledOnce();
    const input = document.querySelector("input[type=file]") as HTMLInputElement;
    const send = (text: string | null) => fireEvent.change(input, { target: { files: text === null ? [] : [{ text: () => Promise.resolve(text) }] } });
    const good = JSON.stringify({ kind: "of-drawings", drawings: [makeDrawing("trend", pts, "5m")] });
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    send(good); await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(screen.getByText("Imported 1 drawings")).toBeTruthy(); expect(list()).toHaveLength(1);
    act(() => { vi.advanceTimersByTime(4001); }); expect(screen.queryByText("Imported 1 drawings")).toBeNull();
    send("{\"kind\":\"x\"}"); await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(screen.getByText("Import failed: not a drawings export")).toBeTruthy();
    vi.useRealTimers();
    send(null); expect(list()).toHaveLength(1);
  });
});

describe("style editor", () => {
  it("is only offered with a selection and edits colour, width (clamped), dash, fill and timeframe scope", () => {
    const d = add("trend");
    render(<DrawingToolbar />); openStyle();
    expect(screen.getByText("Trend Line", { selector: "div.font-semibold" })).toBeTruthy();
    fireEvent.change(color(0), { target: { value: "#112233" } }); expect(list()[0].style.color).toBe("#112233");
    fireEvent.change(num("1", "8"), { target: { value: "12" } }); expect(list()[0].style.width).toBe(8);
    fireEvent.change(num("1", "8"), { target: { value: "0" } }); expect(list()[0].style.width).toBe(1);
    fireEvent.change(num("1", "8"), { target: { value: "3" } }); expect(list()[0].style.width).toBe(3);
    fireEvent.change(screen.getByDisplayValue("Solid"), { target: { value: "2" } }); expect(list()[0].style.dash).toBe(2);
    fireEvent.change(color(1), { target: { value: "#445566" } }); expect(list()[0].style.fill).toBe("#445566");
    fireEvent.change(editor().querySelector("input[type=range]")!, { target: { value: "0.5" } }); expect(list()[0].style.fillOpacity).toBe(0.5);
    expect(editor().querySelector("textarea")).toBeNull(); expect(editor().querySelector("input[type=checkbox]")).toBeNull(); expect(screen.queryByText("Planning only — never sent to the exchange.")).toBeNull();
    const tf = screen.getByDisplayValue("All"); fireEvent.change(tf, { target: { value: "this" } }); expect(list()[0].tf).toBe("5m");
    fireEvent.change(screen.getByDisplayValue("Only 5m"), { target: { value: "all" } }); expect(list()[0].tf).toBe(SCOPE_ALL);
    expect(d.id).toBe(list()[0].id);
  });

  it("falls back to the tool id for an unknown tool and toggles the style panel closed", () => {
    add("mystery");
    render(<DrawingToolbar />); openStyle();
    expect(screen.getByText("mystery", { selector: "div.font-semibold" })).toBeTruthy();
    openStyle(); expect(editor()).toBeNull();
  });

  it("locks, hides and deletes (disabled while locked)", () => {
    add("trend");
    render(<DrawingToolbar />); openStyle();
    fireEvent.click(item("Lock", editor())); expect(list()[0].locked).toBe(true);
    expect(item("Locked", editor()).className).toContain("text-accent"); expect(item("Delete", editor()).disabled).toBe(true);
    fireEvent.click(item("Locked", editor())); expect(list()[0].locked).toBe(false);
    fireEvent.click(item("Hide", editor())); expect(list()[0].hidden).toBe(true); expect(item("Hidden", editor())).toBeTruthy();
    fireEvent.click(item("Hidden", editor())); expect(list()[0].hidden).toBe(false);
    fireEvent.click(item("Delete", editor())); expect(list()).toHaveLength(0);
  });

  it("textual tools expose text, size (clamped), background and alignment", () => {
    add("text");
    render(<DrawingToolbar />); openStyle();
    fireEvent.change(editor().querySelector("textarea")!, { target: { value: "hello" } }); expect(list()[0].style.text).toBe("hello");
    fireEvent.change(num("8", "48"), { target: { value: "99" } }); expect(list()[0].style.fontSize).toBe(48);
    fireEvent.change(num("8", "48"), { target: { value: "2" } }); expect(list()[0].style.fontSize).toBe(8);
    fireEvent.change(num("8", "48"), { target: { value: "0" } }); expect(list()[0].style.fontSize).toBe(13);
    fireEvent.change(color(2), { target: { value: "#010203" } }); expect(list()[0].style.bg).toBe("#010203");
    fireEvent.change(screen.getByDisplayValue("left"), { target: { value: "right" } }); expect(list()[0].style.align).toBe("right");
  });

  it("price labels also get text controls", () => {
    add("pricelabel");
    render(<DrawingToolbar />); openStyle();
    expect(editor().querySelector("textarea")).toBeTruthy();
  });

  it("fib drawings: prices / extend toggles and a reorderable, editable level list", () => {
    add("fibret", { fib: [{ v: 0, color: "#111111", visible: true }, { v: 0.5, color: "#222222", visible: true }, { v: 1, color: "#333333", visible: true }] });
    render(<DrawingToolbar />); openStyle();
    const priceBox = screen.getByText("prices").querySelector("input") as HTMLInputElement, ext = screen.getByText("extend →").querySelector("input") as HTMLInputElement;
    expect(priceBox.checked).toBe(true); expect(ext.checked).toBe(false);
    fireEvent.click(priceBox); expect(list()[0].showPrices).toBe(false);
    fireEvent.click(ext); expect(list()[0].extendRight).toBe(true);
    const rows = () => Array.from(editor().querySelectorAll("div.space-y-0\\.5 > div.flex"));
    expect(rows()).toHaveLength(3);
    const vals = () => list()[0].fib!.map((l) => l.v);
    fireEvent.click(rows()[1].querySelectorAll("button")[0]); expect(vals()).toEqual([0.5, 0, 1]); // ↑
    fireEvent.click(rows()[0].querySelectorAll("button")[1]); expect(vals()).toEqual([0, 0.5, 1]); // ↓
    expect((rows()[0].querySelectorAll("button")[0] as HTMLButtonElement).disabled).toBe(true);
    expect((rows()[2].querySelectorAll("button")[1] as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(rows()[1].querySelector("input[type=checkbox]")!); expect(list()[0].fib![1].visible).toBe(false);
    const v = rows()[1].querySelector("input[type=number]") as HTMLInputElement;
    fireEvent.change(v, { target: { value: "0.7" } }); expect(vals()).toEqual([0, 0.7, 1]);
    fireEvent.change(v, { target: { value: "" } }); expect(vals()).toEqual([0, 0, 1]); // "" parses to 0 (finite)
    Object.defineProperty(v, "value", { configurable: true, get: () => "abc" });
    fireEvent.change(v); expect(vals()).toEqual([0, 0, 1]);
    fireEvent.change(rows()[1].querySelector("input[type=color]")!, { target: { value: "#abcdef" } }); expect(list()[0].fib![1].color).toBe("#abcdef");
    fireEvent.click(rows()[1].querySelectorAll("button")[2]); expect(list()[0].fib).toHaveLength(2);
    fireEvent.click(item("+ level")); expect(list()[0].fib).toHaveLength(3); expect(list()[0].fib![2]).toMatchObject({ v: 1.5, visible: true });
  });

  it("position drawings edit their parameters, rejecting negatives and non-numbers", () => {
    add("longpos");
    render(<DrawingToolbar />); openStyle();
    expect(screen.getByText("Planning only — never sent to the exchange.")).toBeTruthy();
    const risk = screen.getByText("Risk %").querySelector("input") as HTMLInputElement;
    fireEvent.change(risk, { target: { value: "2.5" } }); expect(list()[0].pos!.riskPct).toBe(2.5);
    fireEvent.change(risk, { target: { value: "-1" } }); expect(list()[0].pos!.riskPct).toBe(2.5);
    Object.defineProperty(risk, "value", { configurable: true, get: () => "x" });
    fireEvent.change(risk); expect(list()[0].pos!.riskPct).toBe(2.5);
  });
});
