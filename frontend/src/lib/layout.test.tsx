// @vitest-environment jsdom
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { pointer } from "../../test/dom";
import { DEFAULT_LAYOUT, Splitter, useLayout } from "./layout";

beforeEach(() => localStorage.clear());

describe("useLayout", () => {
  it("starts from defaults, persists patches and resets", () => {
    const { result } = renderHook(() => useLayout());
    expect(result.current.layout).toEqual(DEFAULT_LAYOUT);
    act(() => result.current.patch({ sidebar: 400 }));
    expect(result.current.layout.sidebar).toBe(400); expect(JSON.parse(localStorage.getItem("layout.v1")!).sidebar).toBe(400);
    act(() => result.current.reset());
    expect(result.current.layout).toEqual(DEFAULT_LAYOUT);
  });
  it("merges stored partial layouts over defaults", () => {
    localStorage.setItem("layout.v1", JSON.stringify({ bottom: 111 }));
    expect(renderHook(() => useLayout()).result.current.layout).toEqual({ ...DEFAULT_LAYOUT, bottom: 111 });
  });
  it("falls back to defaults on corrupt storage", () => {
    localStorage.setItem("layout.v1", "{nope");
    expect(renderHook(() => useLayout()).result.current.layout).toEqual(DEFAULT_LAYOUT);
  });
});

describe("Splitter", () => {
  const setup = (axis: "x" | "y", dir: 1 | -1 = 1, value = 100) => {
    const onChange = vi.fn();
    render(<Splitter axis={axis} value={value} onChange={onChange} min={50} max={200} dir={dir} reset={77} />);
    return { sep: screen.getByRole("separator"), onChange };
  };
  it("exposes orientation and value for assistive tech", () => {
    const { sep } = setup("x");
    expect(sep.getAttribute("aria-orientation")).toBe("vertical"); expect(sep.getAttribute("aria-label")).toBe("Resize width");
    expect(sep.getAttribute("aria-valuenow")).toBe("100"); expect(sep.getAttribute("aria-valuemin")).toBe("50"); expect(sep.getAttribute("aria-valuemax")).toBe("200");
  });
  it("vertical orientation labels the height", () => {
    const { sep } = setup("y");
    expect(sep.getAttribute("aria-orientation")).toBe("horizontal"); expect(sep.getAttribute("aria-label")).toBe("Resize height");
  });
  it("drags along x with the direction sign, clamps, shows a badge and locks the body cursor until released", () => {
    const { sep, onChange } = setup("x", -1);
    fireEvent(sep, pointer("pointermove", { clientX: 5, buttons: 1 })); expect(onChange).not.toHaveBeenCalled(); // no drag started
    fireEvent(sep, pointer("pointerdown", { button: 2, clientX: 0 })); expect(sep.dataset.dragging).toBeUndefined(); // non-primary ignored
    fireEvent(sep, pointer("pointerdown", { button: 0, clientX: 100 }));
    expect(sep.dataset.dragging).toBe("true"); expect(document.body.style.cursor).toBe("col-resize"); expect(document.body.style.userSelect).toBe("none"); expect(screen.getByText("100px")).toBeTruthy();
    fireEvent(sep, pointer("pointermove", { clientX: 130, buttons: 1 })); expect(onChange).toHaveBeenLastCalledWith(70);
    fireEvent(sep, pointer("pointermove", { clientX: -500, buttons: 1 })); expect(onChange).toHaveBeenLastCalledWith(200);
    fireEvent(sep, pointer("pointermove", { clientX: 900, buttons: 1 })); expect(onChange).toHaveBeenLastCalledWith(50);
    fireEvent(sep, pointer("pointerup")); expect(sep.dataset.dragging).toBeUndefined(); expect(document.body.style.cursor).toBe("");
  });
  it("drags along y; a move with no buttons pressed ends the drag; cancel / lost capture also end it", () => {
    const { sep, onChange } = setup("y");
    fireEvent(sep, pointer("pointerdown", { button: 0, clientY: 10 }));
    expect(document.body.style.cursor).toBe("row-resize");
    fireEvent(sep, pointer("pointermove", { clientY: 30, buttons: 1 })); expect(onChange).toHaveBeenLastCalledWith(120);
    fireEvent(sep, pointer("pointermove", { clientY: 40, buttons: 0 })); expect(sep.dataset.dragging).toBeUndefined();
    for (const type of ["pointercancel", "lostpointercapture"]) {
      fireEvent(sep, pointer("pointerdown", { button: 0, clientY: 0 })); expect(sep.dataset.dragging).toBe("true");
      fireEvent(sep, pointer(type)); expect(sep.dataset.dragging).toBeUndefined();
    }
  });
  it("arrow keys nudge (Shift = x5, direction-aware); other keys are ignored; double-click resets", () => {
    const { sep, onChange } = setup("x", 1);
    fireEvent.keyDown(sep, { key: "ArrowRight" }); expect(onChange).toHaveBeenLastCalledWith(110);
    fireEvent.keyDown(sep, { key: "ArrowLeft", shiftKey: true }); expect(onChange).toHaveBeenLastCalledWith(50);
    onChange.mockClear(); fireEvent.keyDown(sep, { key: "ArrowUp" }); fireEvent.keyDown(sep, { key: "a" }); expect(onChange).not.toHaveBeenCalled();
    fireEvent.doubleClick(sep); expect(onChange).toHaveBeenCalledWith(77);
  });
  it("vertical splitter uses Up/Down", () => {
    const { sep, onChange } = setup("y", -1);
    fireEvent.keyDown(sep, { key: "ArrowDown" }); expect(onChange).toHaveBeenLastCalledWith(90);
    fireEvent.keyDown(sep, { key: "ArrowUp" }); expect(onChange).toHaveBeenLastCalledWith(110);
    onChange.mockClear(); fireEvent.keyDown(sep, { key: "ArrowLeft" }); expect(onChange).not.toHaveBeenCalled();
  });
});
