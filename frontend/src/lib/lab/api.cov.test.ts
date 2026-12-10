import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { copyName, lab, type RunBody } from "./api";

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => { fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => vi.unstubAllGlobals());

describe("lab endpoints", () => {
  it("each call hits its path with the right method / body", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(json({})));
    const run = { name: "n" } as RunBody;
    await lab.scripts(); await lab.script("a b"); await lab.script("a", 3); await lab.versions("a"); await lab.save("n", "src"); await lab.save("n", "src", "id1");
    await lab.duplicate("a", "b"); await lab.remove("a"); await lab.validate("s"); await lab.format("s"); await lab.inventory(); await lab.data("BTCUSDT", "1m", 1, 2); await lab.run(run);
    expect(fetchMock.mock.calls.map((c) => [c[0], c[1]?.method, c[1]?.body])).toEqual([
      ["/api/lab/scripts", undefined, undefined], ["/api/lab/scripts/a%20b", undefined, undefined], ["/api/lab/scripts/a?version=3", undefined, undefined],
      ["/api/lab/scripts/a/versions", undefined, undefined], ["/api/lab/scripts", "POST", '{"name":"n","source":"src","id":null}'], ["/api/lab/scripts", "POST", '{"name":"n","source":"src","id":"id1"}'],
      ["/api/lab/scripts/a/duplicate", "POST", '{"name":"b"}'], ["/api/lab/scripts/a", "DELETE", undefined], ["/api/lab/validate", "POST", '{"source":"s"}'], ["/api/lab/format", "POST", '{"source":"s"}'],
      ["/api/lab/inventory", undefined, undefined], ["/api/lab/data?symbol=BTCUSDT&interval=1m&start=1&end=2", undefined, undefined], ["/api/lab/run", "POST", '{"name":"n"}'],
    ]);
  });
  it("errors use a string detail, a validation list, or the HTTP status", async () => {
    fetchMock.mockResolvedValueOnce(json({ detail: "bad" }, 400));
    await expect(lab.scripts()).rejects.toThrow("bad");
    fetchMock.mockResolvedValueOnce(json({ detail: [{ loc: ["body", "src"], msg: "required" }, { msg: "oops" }] }, 422));
    await expect(lab.scripts()).rejects.toThrow("src: required; : oops");
    fetchMock.mockResolvedValueOnce(json({ detail: 5 }, 500));
    await expect(lab.scripts()).rejects.toThrow("HTTP 500");
    fetchMock.mockResolvedValueOnce(new Response("<html>", { status: 502 }));
    await expect(lab.scripts()).rejects.toThrow("HTTP 502");
  });
});

describe("copyName", () => {
  it("handles names without an extension", () => {
    expect(copyName("notes", [])).toBe("notes (copy)");
    expect(copyName("notes", ["notes (copy)"])).toBe("notes (copy 2)");
  });
});
