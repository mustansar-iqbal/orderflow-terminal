// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import "../../test/dom";
import { Badge, btn, btnPrimary, Card, Empty, money, Notice, num, Page, Stat, utc } from "./ui";

describe("ui primitives", () => {
  it("Card shows title, optional right slot and children; className is appended", () => {
    const { container } = render(<Card title="T" right={<i>R</i>} className="extra">body</Card>);
    expect(screen.getByText("T")).toBeTruthy(); expect(screen.getByText("R")).toBeTruthy(); expect(screen.getByText("body")).toBeTruthy();
    expect(container.querySelector("section")!.className).toContain("extra");
    render(<Card title="plain">x</Card>);
    expect(screen.getByText("plain").closest("section")!.className).not.toContain("undefined");
  });
  it("Badge maps tone to colour (default mute) and carries the title", () => {
    render(<Badge tone="bad" title="why">B</Badge>); render(<Badge>M</Badge>);
    expect(screen.getByText("B").className).toContain("bg-down"); expect(screen.getByText("B").title).toBe("why");
    expect(screen.getByText("M").className).toContain("bg-slate-600");
  });
  it("Stat renders the sub line only when given and honours tone", () => {
    const { container, rerender } = render(<Stat label="L" value="V" />);
    expect(container.textContent).toBe("LV"); expect(container.innerHTML).toContain("text-slate-100");
    rerender(<Stat label="L" value="V" sub="S" tone="text-up" title="t" />);
    expect(container.textContent).toBe("LVS"); expect(container.innerHTML).toContain("text-up");
  });
  it("Empty is a status; Notice is an alert only for tone=bad and styles each tone", () => {
    render(<Empty>nothing</Empty>); expect(screen.getByRole("status").textContent).toBe("nothing");
    const { container, rerender } = render(<Notice>w</Notice>);
    expect(container.firstElementChild!.getAttribute("role")).toBe("status"); expect(container.innerHTML).toContain("border-amber-500");
    rerender(<Notice tone="bad">b</Notice>); expect(container.firstElementChild!.getAttribute("role")).toBe("alert"); expect(container.innerHTML).toContain("border-down");
    rerender(<Notice tone="info">i</Notice>); expect(container.innerHTML).toContain("border-sky-500");
  });
  it("Page renders title, optional subtitle and actions", () => {
    const { container, rerender } = render(<Page title="Home">c</Page>);
    expect(screen.getByRole("heading").textContent).toBe("Home"); expect(container.querySelector("p")).toBeNull();
    rerender(<Page title="Home" subtitle="sub" actions={<button>go</button>}>c</Page>);
    expect(container.querySelector("p")!.textContent).toBe("sub"); expect(screen.getByText("go")).toBeTruthy();
  });
  it("class constants are non-empty", () => { expect(btn).toContain("border"); expect(btnPrimary).toContain("bg-accent"); });
});

describe("formatters", () => {
  it("num: dash for null/undefined/non-finite, else fixed digits", () => {
    expect(num(null)).toBe("—"); expect(num(undefined)).toBe("—"); expect(num(NaN)).toBe("—"); expect(num(Infinity)).toBe("—");
    expect(num(1.234)).toBe("1.23"); expect(num(1.234, 0)).toBe("1");
  });
  it("utc: dash for null/undefined/invalid, else ISO without millis", () => {
    expect(utc(null)).toBe("—"); expect(utc(undefined)).toBe("—"); expect(utc("nope")).toBe("—");
    expect(utc(0)).toBe("1970-01-01 00:00:00Z"); expect(utc("2024-01-02T03:04:05.678Z")).toBe("2024-01-02 03:04:05Z");
  });
  it("money: B / M / K / plain", () => {
    expect(money(2.5e9)).toBe("2.50B"); expect(money(3.456e6)).toBe("3.46M"); expect(money(1500)).toBe("1.5K"); expect(money(12.4)).toBe("12");
  });
});
