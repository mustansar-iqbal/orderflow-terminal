// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import "../../test/dom";
import { useFaults } from "../lib/faults";
import ErrorBoundary, { FaultBanner } from "./ErrorBoundary";

let boom = true;
const Bomb = () => { if (boom) throw new Error("kaboom"); return <p>fine</p>; };

describe("ErrorBoundary", () => {
  it("renders children when nothing throws", () => {
    render(<ErrorBoundary label="X"><p>ok</p></ErrorBoundary>);
    expect(screen.getByText("ok")).toBeTruthy();
  });
  it("contains a crash: shows label + message, reports onError, logs, and Reload re-mounts children", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {}), onError = vi.fn();
    boom = true;
    render(<ErrorBoundary label="Chart" onError={onError}><Bomb /></ErrorBoundary>);
    expect(screen.getByRole("alert").textContent).toContain("Chart crashed"); expect(screen.getByText("kaboom")).toBeTruthy();
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: "kaboom" })); expect(err).toHaveBeenCalled();
    boom = false;
    fireEvent.click(screen.getByText("Reload Chart"));
    expect(screen.getByText("fine")).toBeTruthy();
  });
  it("works without onError and uses a custom fallback with a working reset", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    boom = true;
    render(<ErrorBoundary label="P" fallback={(e, reset) => <button onClick={reset}>custom {e.message}</button>}><Bomb /></ErrorBoundary>);
    boom = false;
    fireEvent.click(screen.getByText("custom kaboom"));
    expect(screen.getByText("fine")).toBeTruthy();
  });
});

describe("FaultBanner", () => {
  it("is empty without faults, lists them and dismisses one", () => {
    useFaults.setState({ list: [] });
    const { container } = render(<FaultBanner />);
    expect(container.innerHTML).toBe("");
    act(() => { useFaults.getState().push("first"); useFaults.getState().push("second"); });
    expect(screen.getAllByRole("alert")).toHaveLength(2);
    fireEvent.click(screen.getAllByLabelText("Dismiss")[0]);
    expect(screen.getAllByRole("alert")).toHaveLength(1); expect(screen.queryByText("first")).toBeNull();
  });
});
