// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../../test/dom";
import { INDICATOR_BY_ID, newInstance, type IndicatorInstance } from "../lib/indicators";
import { useIndLayout } from "../lib/indicators/layout";
import { useIndStatus } from "../lib/indicators/status";
import { useIndicators } from "../lib/indicators/store";
import { useUi } from "../lib/ui";
import { Chip, InstanceEditor, InstanceMenu, Popover, detail, dnd, label, openMenu, paneName, saveAsTemplate } from "./InstanceEditor";

const mk = (id: string, over: Partial<IndicatorInstance> = {}): IndicatorInstance => ({ ...newInstance(id), ...over });
const seed = (list: IndicatorInstance[]) => act(() => { useIndicators.setState({ list }); });
const cur = (uid: string) => useIndicators.getState().list.find((i) => i.uid === uid)!;

beforeEach(() => {
  useIndicators.setState({ list: [], templates: {} });
  useIndLayout.getState().reset();
  useIndStatus.setState({ err: {}, note: {}, nonce: {}, val: {} });
  useUi.setState({ ind: false, editUid: null, tab: "library" });
});

describe("label / detail / paneName", () => {
  it("formats names with parameters, tolerates unknown indicators and numbers panes", () => {
    expect(label(mk("ema"))).toBe("EMA (21)"); expect(label(mk("supertrend"))).toBe("Supertrend (10, 3)");
    expect(label(mk("vwap"))).toBe("VWAP (session, UTC)");
    expect(label({ ...mk("ema"), id: "gone" })).toBe("gone"); expect(detail({ ...mk("ema"), id: "gone" }, "Main chart")).toBe("gone");
    expect(detail(mk("ema"), "Main chart")).toBe("EMA · Trend\nLength: 21\nPlacement: Main chart");
    expect(detail(mk("vwap"), "Main chart")).toContain("No parameters");
    const r = mk("rsi"), r2 = mk("macd");
    expect(paneName([r, r2], "main")).toBe("Main chart"); expect(paneName([r, r2], r2.pane)).toBe("Pane 2");
  });
});

describe("saveAsTemplate", () => {
  it("saves the instance under the prompted name and ignores cancel / blank", () => {
    const i = mk("ema"); seed([i]);
    const prompt = vi.spyOn(window, "prompt").mockReturnValueOnce("  My EMA ");
    saveAsTemplate(i); expect(prompt).toHaveBeenCalledWith("Save this indicator's settings as a template named:", "EMA (21)");
    expect(Object.keys(useIndicators.getState().templates)).toEqual(["My EMA"]);
    prompt.mockReturnValueOnce(null); saveAsTemplate(i); prompt.mockReturnValueOnce("  "); saveAsTemplate(i);
    expect(Object.keys(useIndicators.getState().templates)).toEqual(["My EMA"]);
  });
});

describe("InstanceEditor", () => {
  it("renders nothing for an unknown indicator", () => {
    const { container } = render(<InstanceEditor inst={{ ...mk("ema"), id: "gone" }} />);
    expect(container.innerHTML).toBe("");
  });

  it("shows a parameterless indicator and a failed run's error with a Retry that clears it", () => {
    const i = mk("vwap"); seed([i]);
    act(() => useIndStatus.getState().setErr(i.uid, "boom"));
    render(<InstanceEditor inst={i} />);
    expect(screen.getByText("No parameters")).toBeTruthy(); expect(screen.getByRole("alert").textContent).toContain("⚠ boom");
    fireEvent.click(screen.getByText("Retry"));
    expect(useIndStatus.getState().err[i.uid]).toBeUndefined(); expect(useIndStatus.getState().nonce[i.uid]).toBe(1);
  });

  it("edits parameters (with and without an explicit step), ignoring non-finite input", () => {
    const i = mk("supertrend"); seed([i]);
    render(<InstanceEditor inst={i} />);
    const [len, mult] = screen.getAllByRole("spinbutton").slice(0, 2) as HTMLInputElement[];
    expect(len.step).toBe("1"); expect(mult.step).toBe("0.1");
    fireEvent.change(len, { target: { value: "14" } }); expect(cur(i.uid).params.len).toBe(14);
    fireEvent.change(mult, { target: { value: "2.5" } }); expect(cur(i.uid).params.mult).toBe(2.5);
    Object.defineProperty(len, "valueAsNumber", { configurable: true, get: () => NaN });
    fireEvent.change(len, { target: { value: "5" } }); expect(cur(i.uid).params.len).toBe(14);
  });

  it("edits colours (falling back to the line default), width (1–4 only) and line style", () => {
    const i = mk("ema", { colors: {} }); seed([i]);
    render(<InstanceEditor inst={i} />);
    const col = screen.getByText("EMA", { selector: "label" }).querySelector("input")!;
    expect(col.value).toBe("#38bdf8");
    fireEvent.change(col, { target: { value: "#010203" } }); expect(cur(i.uid).colors.v).toBe("#010203");
    const width = screen.getByText("Width").querySelector("input")!;
    fireEvent.change(width, { target: { value: "3" } }); expect(cur(i.uid).width).toBe(3);
    fireEvent.change(width, { target: { value: "9" } }); expect(cur(i.uid).width).toBe(3);
    fireEvent.change(screen.getByLabelText("Line style"), { target: { value: "2" } }); expect(cur(i.uid).style).toBe(2);
  });

  it("offers Main chart only to overlay-capable indicators and lists compatible panes", () => {
    const e = mk("ema"), r = mk("rsi"), s = mk("stoch", { pane: mk("rsi").pane }), m = mk("macd");
    s.pane = r.pane; seed([e, r, s, m]);
    const { unmount } = render(<InstanceEditor inst={e} />);
    let opts = Array.from(screen.getByLabelText("Pane").querySelectorAll("option")).map((o) => o.value);
    expect(opts).toContain("main"); expect(opts).toContain("new");
    unmount();
    render(<InstanceEditor inst={r} />);
    opts = Array.from(screen.getByLabelText("Pane").querySelectorAll("option")).map((o) => o.value);
    expect(opts).not.toContain("main"); expect(opts).toContain(r.pane); expect(opts).not.toContain(m.pane);
    expect(screen.getByLabelText("Pane").textContent).toContain("Pane 1: RSI, Stochastic");
    fireEvent.change(screen.getByLabelText("Pane"), { target: { value: "new" } });
    expect(cur(r.uid).pane).not.toBe(s.pane); expect(cur(r.uid).pane).toMatch(/^pane-/);
  });

  it("moves an overlay into a pane and back, toggles the label and saves a template", () => {
    const e = mk("ema"), m = mk("macd"); seed([e, m]);
    render(<InstanceEditor inst={e} />);
    fireEvent.change(screen.getByLabelText("Pane"), { target: { value: "new" } }); expect(cur(e.uid).pane).toMatch(/^pane-/);
    fireEvent.click(screen.getByLabelText("Show label")); expect(cur(e.uid).showLabel).toBe(false);
    vi.spyOn(window, "prompt").mockReturnValueOnce("tpl");
    fireEvent.click(screen.getByText("💾 Save as template")); expect(useIndicators.getState().templates.tpl).toHaveLength(1);
  });
});

describe("Popover", () => {
  it("toggles from its button and closes on outside click / Escape but not on inside click or other keys", () => {
    render(<Popover trigger="⚙" title="Settings: X"><span>body</span></Popover>);
    const trig = screen.getByRole("button", { name: "Settings: X" });
    expect(trig.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(trig); expect(screen.getByRole("dialog", { name: "Settings: X" })).toBeTruthy(); expect(trig.getAttribute("aria-expanded")).toBe("true");
    fireEvent.mouseDown(screen.getByText("body")); fireEvent.keyDown(document, { key: "a" }); expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.mouseDown(document.body); expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(trig); fireEvent.keyDown(document, { key: "Escape" }); expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(trig); fireEvent.click(trig); expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("Chip", () => {
  const dt = () => ({ setData: vi.fn(), effectAllowed: "" });

  it("is hidden when its label is off and nothing failed, but a failure always shows", () => {
    const i = mk("ema", { showLabel: false }); seed([i]);
    const { container } = render(<Chip inst={i} showValue />);
    expect(container.innerHTML).toBe("");
    act(() => useIndStatus.getState().setErr(i.uid, "bad input"));
    expect(screen.getByRole("alert").textContent).toBe("⚠ bad input");
    expect(screen.queryByText("1.23")).toBeNull();
  });

  it("shows name and latest value when allowed, a note otherwise, and dims hidden indicators", () => {
    const i = mk("ema"); seed([i]);
    act(() => useIndStatus.getState().setVal(i.uid, "1.23"));
    const { rerender } = render(<Chip inst={i} showValue />);
    expect(screen.getByText("EMA (21)")).toBeTruthy(); expect(screen.getByText("1.23")).toBeTruthy();
    rerender(<Chip inst={i} showValue={false} />); expect(screen.queryByText("1.23")).toBeNull();
    act(() => useIndStatus.getState().setNote(i.uid, "warming up"));
    expect(screen.getByText("warming up")).toBeTruthy(); expect(screen.getByTitle(/EMA · Trend/).className).toContain("border-amber-500");
    const hidden = { ...i, visible: false };
    rerender(<Chip inst={hidden} showValue />); expect(screen.queryByText("1.23")).toBeNull(); expect(screen.getByTitle(/EMA · Trend/).className).toContain("line-through");
    expect(screen.getByLabelText("Show indicator")).toBeTruthy();
  });

  it("a failed indicator hides its note and value and offers Retry", () => {
    const i = mk("ema"); seed([i]);
    act(() => { useIndStatus.getState().setNote(i.uid, "n"); useIndStatus.getState().setErr(i.uid, "e"); useIndStatus.getState().setVal(i.uid, "9"); });
    render(<Chip inst={i} showValue />);
    expect(screen.queryByText("n")).toBeNull(); expect(screen.queryByText("9")).toBeNull();
    fireEvent.click(screen.getByText("Retry")); expect(useIndStatus.getState().err[i.uid]).toBeUndefined();
  });

  it("toggles visibility, removes, and exposes duplicate / remove in the settings popover", () => {
    const i = mk("ema"); seed([i]);
    render(<Chip inst={i} showValue />);
    fireEvent.click(screen.getByLabelText("Hide indicator")); expect(cur(i.uid).visible).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: /^Settings: EMA/ }));
    const dlg = screen.getByRole("dialog");
    expect(within(dlg).getByText("EMA", { selector: "b" })).toBeTruthy();
    fireEvent.click(within(dlg).getByText("⧉ Duplicate")); expect(useIndicators.getState().list).toHaveLength(2);
    fireEvent.click(within(dlg).getByText("✕ Remove")); expect(useIndicators.getState().list.map((x) => x.uid)).not.toContain(i.uid);
    seed([i]); fireEvent.click(screen.getByLabelText("Remove indicator")); expect(useIndicators.getState().list).toHaveLength(0);
  });

  it("tolerates an instance whose indicator no longer exists", () => {
    render(<Chip inst={{ ...mk("ema"), id: "gone" }} showValue />);
    fireEvent.click(screen.getByRole("button", { name: /^Settings: gone/ }));
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("opens the editor on double-click and the context menu on right-click", () => {
    const i = mk("ema"); seed([i]);
    render(<><Chip inst={i} showValue /><InstanceMenu /></>);
    const chip = screen.getByTitle(/double-click to edit/);
    fireEvent.doubleClick(chip); expect(useUi.getState().editUid).toBe(i.uid);
    fireEvent.contextMenu(chip, { clientX: 10, clientY: 20 }); expect(screen.getByRole("menu", { name: "EMA actions" })).toBeTruthy();
  });

  it("drag and drop reorders chips that share a pane and ignores others", () => {
    const a = mk("ema"), b = mk("sma"), c = mk("rsi"); seed([a, b, c]);
    render(<><Chip inst={a} showValue /><Chip inst={b} showValue /><Chip inst={c} showValue /></>);
    const [ca, cb, cc] = screen.getAllByTitle(/double-click to edit/);
    const d = dt();
    fireEvent.dragStart(ca, { dataTransfer: d }); expect(dnd.uid).toBe(a.uid); expect(d.setData).toHaveBeenCalledWith("text/plain", a.uid); expect(d.effectAllowed).toBe("move");
    expect(fireEvent.dragOver(ca)).toBe(true); // onto itself: not a drop target
    expect(fireEvent.dragOver(cb)).toBe(false); // same pane
    expect(fireEvent.dragOver(cc)).toBe(true); // different pane
    fireEvent.drop(cc); expect(useIndicators.getState().list.map((i) => i.uid)).toEqual([a.uid, b.uid, c.uid]);
    fireEvent.drop(ca); expect(dnd.uid).toBe(a.uid);
    fireEvent.drop(cb); expect(useIndicators.getState().list.map((i) => i.uid)).toEqual([b.uid, a.uid, c.uid]); expect(dnd.uid).toBeNull();
    fireEvent.dragOver(cb); expect(fireEvent.dragOver(cb)).toBe(true); // nothing being dragged
    fireEvent.drop(cb); fireEvent.dragStart(ca, { dataTransfer: dt() }); fireEvent.dragEnd(ca); expect(dnd.uid).toBeNull();
  });
});

describe("InstanceMenu", () => {
  const Row = ({ uid }: { uid: string }) => <div data-testid="row" data-uid={uid} onContextMenu={(e) => openMenu(e, uid)}>row</div>;
  const open = (uid: string, x = 10, y = 20) => { fireEvent.contextMenu(screen.getAllByTestId("row").find((r) => r.dataset.uid === uid)!, { clientX: x, clientY: y }); return screen.getByRole("menu"); };
  const mi = (name: RegExp | string) => screen.getByRole("menuitem", { name });

  it("renders nothing until opened, and for an unknown instance", () => {
    const i = mk("ema"); seed([i]);
    const { rerender } = render(<><Row uid={i.uid} /><InstanceMenu /></>);
    expect(screen.queryByRole("menu")).toBeNull();
    rerender(<><Row uid="missing" /><InstanceMenu /></>); fireEvent.contextMenu(screen.getByTestId("row")); expect(screen.queryByRole("menu")).toBeNull();
    rerender(<><Row uid="x" /><InstanceMenu /></>);
    seed([{ ...i, uid: "x", id: "gone" }]); fireEvent.contextMenu(screen.getByTestId("row")); expect(screen.queryByRole("menu")).toBeNull();
  });

  it("positions inside the viewport and blocks the native context menu", () => {
    const i = mk("ema"); seed([i]);
    render(<><Row uid={i.uid} /><InstanceMenu /></>);
    const m = open(i.uid, 5000, 5000);
    expect(m.style.left).toBe(`${window.innerWidth - 220}px`); expect(m.style.top).toBe(`${window.innerHeight - 340}px`);
    expect(fireEvent.contextMenu(m)).toBe(false);
    expect(within(m).getByText("EMA (21)")).toBeTruthy();
  });

  it("Edit / Hide / Show / Duplicate / Save as template / Remove close the menu and act", () => {
    const i = mk("ema"); seed([i]);
    render(<><Row uid={i.uid} /><InstanceMenu /></>);
    open(i.uid); fireEvent.click(mi(/Edit settings/)); expect(useUi.getState().editUid).toBe(i.uid); expect(screen.queryByRole("menu")).toBeNull();
    open(i.uid); fireEvent.click(mi("Hide")); expect(cur(i.uid).visible).toBe(false);
    open(i.uid); fireEvent.click(mi("Show")); expect(cur(i.uid).visible).toBe(true);
    open(i.uid); fireEvent.click(mi(/Duplicate/)); expect(useIndicators.getState().list).toHaveLength(2);
    vi.spyOn(window, "prompt").mockReturnValueOnce("T");
    open(i.uid); fireEvent.click(mi(/Save as template/)); expect(useIndicators.getState().templates.T).toBeTruthy();
    open(i.uid); fireEvent.click(mi(/Remove/)); expect(useIndicators.getState().list.map((x) => x.uid)).not.toContain(i.uid);
  });

  it("Move to: main chart for overlays in a pane, compatible panes only, empty custom panes and a new pane", () => {
    const e = mk("ema"), r = mk("rsi"), s = mk("stoch"), m = mk("macd");
    s.pane = r.pane; e.pane = m.pane = m.pane; seed([e, r, s, m]);
    act(() => useIndLayout.getState().addCustom("c-empty"));
    render(<><Row uid={e.uid} /><InstanceMenu /></>);
    open(e.uid);
    expect(screen.queryByRole("menuitem", { name: "Main chart" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: /^Pane \d: RSI/ })).toBeNull(); // pct100 pane does not accept price-scale values
    fireEvent.click(mi("Main chart")); expect(cur(e.uid).pane).toBe("main");
    open(e.uid); expect(screen.queryByRole("menuitem", { name: "Main chart" })).toBeNull(); // already there
    expect(mi(/\(empty\)$/)).toBeTruthy();
    fireEvent.click(mi(/\(empty\)$/)); expect(cur(e.uid).pane).toBe("c-empty");
    open(e.uid); fireEvent.click(mi("New pane")); expect(cur(e.uid).pane).toMatch(/^pane-/);
  });

  it("Move to: names a populated target pane after its members", () => {
    const e = mk("ema"), x = mk("ema", { pane: "pane-x" }); seed([e, x]);
    render(<><Row uid={e.uid} /><InstanceMenu /></>);
    open(e.uid); fireEvent.click(mi("Pane 1: EMA")); expect(cur(e.uid).pane).toBe("pane-x");
  });

  it("falls back to a step of 1 for parameter definitions without one", () => {
    const def = INDICATOR_BY_ID.ema.params[0], { step } = def;
    delete def.step;
    try {
      const i = mk("ema"); seed([i]); render(<InstanceEditor inst={i} />);
      expect((screen.getAllByRole("spinbutton")[0] as HTMLInputElement).step).toBe("1");
    } finally { def.step = step; }
  });

  it("offers the main chart only for indicators that can overlay", () => {
    const r = mk("rsi"); seed([r]);
    render(<><Row uid={r.uid} /><InstanceMenu /></>);
    open(r.uid); expect(screen.queryByRole("menuitem", { name: "Main chart" })).toBeNull();
  });

  it("closes on an outside press, Escape, blur and resize but not on an inside press or other keys", () => {
    const i = mk("ema"); seed([i]);
    render(<><Row uid={i.uid} /><InstanceMenu /></>);
    const gone = () => expect(screen.queryByRole("menu")).toBeNull();
    open(i.uid); fireEvent.mouseDown(screen.getByRole("menu")); fireEvent.keyDown(document, { key: "x" }); expect(screen.getByRole("menu")).toBeTruthy();
    fireEvent.mouseDown(document.body); gone();
    open(i.uid); fireEvent.keyDown(document, { key: "Escape" }); gone();
    open(i.uid); fireEvent(window, new Event("blur")); gone();
    open(i.uid); fireEvent(window, new Event("resize")); gone();
  });
});
