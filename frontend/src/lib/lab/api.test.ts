import { describe, expect, it } from "vitest";
import { copyName, DAY, defaultRange, failureText, rangeMs, withinLocal } from "./api";

const row = { first: Date.UTC(2024, 0, 1), last: Date.UTC(2024, 5, 30, 23, 55) };
describe("lab helpers", () => {
  it("default range is the last 30 days, clamped to stored data", () => {
    expect(defaultRange(row)).toEqual({ startD: "2024-05-31", endD: "2024-06-30" });
    expect(defaultRange({ first: row.last - 3 * DAY, last: row.last }).startD).toBe("2024-06-27");
  });
  it("end date is inclusive: rangeMs end is the next UTC midnight", () => {
    expect(rangeMs("2024-06-01", "2024-06-01")).toEqual({ start: Date.UTC(2024, 5, 1), end: Date.UTC(2024, 5, 2) });
  });
  it("withinLocal rejects ranges outside stored data and missing sets", () => {
    const r = rangeMs("2024-02-01", "2024-02-10");
    expect(withinLocal(row, r.start, r.end)).toBe(true);
    expect(withinLocal(row, Date.UTC(2023, 11, 1), r.end)).toBe(false);
    expect(withinLocal(row, r.start, Date.UTC(2024, 7, 1))).toBe(false);
    expect(withinLocal(undefined, r.start, r.end)).toBe(false);
  });
  it("copyName avoids collisions and keeps the extension", () => {
    expect(copyName("a.py", ["a.py"])).toBe("a (copy).py");
    expect(copyName("a.py", ["a.py", "a (copy).py"])).toBe("a (copy 2).py");
    expect(copyName("a (copy).py", ["a (copy).py"])).toBe("a (copy 2).py");
  });
  it("failureText shows line and exception type for runtime errors", () => {
    expect(failureText({ kind: "runtime", message: "division by zero", line: 12, type: "ZeroDivisionError" })).toBe("line 12: ZeroDivisionError: division by zero");
    expect(failureText({ kind: "data", message: "no local data", line: null })).toBe("no local data");
  });
});
