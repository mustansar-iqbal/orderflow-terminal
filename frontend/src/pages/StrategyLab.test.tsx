// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runResult } from "../../test/backtest";
import "../../test/dom";
import { api, waitJob, type Job } from "../lib/backtest/api";
import { lab, type DataStatus, type Diagnostic, type InventoryRow, type Script, type ScriptInfo, type Validation } from "../lib/lab/api";
import StrategyLab from "./StrategyLab";

vi.mock("../lib/backtest/api", () => ({ api: { cancel: vi.fn(), save: vi.fn() }, waitJob: vi.fn() }));
vi.mock("../lib/lab/api", async (orig) => ({
  ...(await orig<typeof import("../lib/lab/api")>()),
  lab: { scripts: vi.fn(), script: vi.fn(), versions: vi.fn(), save: vi.fn(), duplicate: vi.fn(), remove: vi.fn(), validate: vi.fn(), format: vi.fn(), inventory: vi.fn(), data: vi.fn(), run: vi.fn() },
}));
vi.mock("../components/backtest/Results", () => ({ default: ({ run }: { run: { id: string } }) => <div>{`results:${run.id}`}</div> }));
vi.mock("../components/lab/MonacoEditor", () => ({
  default: ({ value, onChange, diagnostics, onRun, onSave }: { value: string; onChange: (v: string) => void; diagnostics: Diagnostic[]; onRun: () => void; onSave: () => void }) =>
    <div><textarea aria-label="editor" value={value} onChange={(e) => onChange(e.target.value)} /><span>{`markers:${diagnostics.map((d) => `${d.line}:${d.severity}`).join(",")}`}</span><button onClick={onRun}>hotkey-run</button><button onClick={onSave}>hotkey-save</button></div>,
}));

const BUILTIN: ScriptInfo = { id: "b1", name: "ema.py", title: "EMA crossover", builtin: true, version: 1 };
const MINE: ScriptInfo = { id: "u1", name: "mine.py", title: "mine", builtin: false, version: 2 };
const ROW: InventoryRow = { symbol: "BTCUSDT", interval: "5m", first: Date.UTC(2024, 0, 1), last: Date.UTC(2024, 5, 30), candles: 50_000, expected: 52_000, missing: 2000 };
const ROW_ETH: InventoryRow = { symbol: "ETHUSDT", interval: "1h", first: Date.UTC(2024, 2, 1), last: Date.UTC(2024, 3, 10), candles: 900, expected: 900, missing: 0 };
const VALID: Validation = { ok: true, diagnostics: [], class_name: "MyStrategy", params: { fast: 9 } };
const DS: DataStatus = { start: 1, end: 2, expected: 8640, present: 8600, missing: 40, coverage_pct: 99.537, missing_ranges_total: 1, integrity: "ok", integrity_errors: [], funding_events: 90 };
const script = (i: ScriptInfo, source = `src-${i.id}`): Script => ({ ...i, source });
const diag = (over: Partial<Diagnostic> = {}): Diagnostic => ({ line: 3, col: 1, end_line: 3, end_col: 5, message: "bad name", severity: "error", ...over });
const doneJob = (over: Partial<Job> = {}): Job => ({ id: "j1", kind: "run", state: "done", stage: "done", progress: 1, error: null, result: { results: [runResult({ id: "r1", logs: ["hello from script"] })], warnings: ["thin data"] }, ...over });
const deferred = <T,>() => { let resolve!: (v: T) => void, reject!: (e: Error) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };

const flush = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const mount = async () => { const r = render(<StrategyLab />); await flush(); await flush(1000); return r; };
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const btn = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
const change = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const click = async (el: HTMLElement) => { fireEvent.click(el); await flush(); };
const logText = () => screen.getByText(/^No runs yet\.$|^\d\d:\d\d:\d\d /).textContent!;
const alertText = () => screen.getByRole("alert").textContent;
const runBody = () => vi.mocked(lab.run).mock.calls.at(-1)![0];
const openScript = async (id: string) => { change(field("Open script"), id); await flush(); };

beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(Date.UTC(2024, 6, 1, 12));
  for (const f of [...Object.values(lab), ...Object.values(api), waitJob]) vi.mocked(f).mockReset();
  vi.mocked(lab.scripts).mockResolvedValue([BUILTIN, MINE]); vi.mocked(lab.inventory).mockResolvedValue([ROW_ETH, ROW]); vi.mocked(lab.validate).mockResolvedValue(VALID); vi.mocked(lab.data).mockResolvedValue(DS);
  vi.mocked(lab.script).mockImplementation(async (id, version) => ({ ...script(id === "b1" ? BUILTIN : MINE), version: version ?? (id === "b1" ? 1 : 2) }));
  vi.mocked(lab.versions).mockResolvedValue([{ version: 2, created: 2, note: "fix" }, { version: 1, created: 1, note: "" }]);
});
afterEach(() => vi.useRealTimers());

describe("StrategyLab loading", () => {
  it("lists library and user scripts and starts with a new script", async () => {
    await mount(); const sel = field("Open script"); expect(sel.value).toBe(""); expect(within(sel).getByText("+ New script")).toBeTruthy(); expect(within(sel).getByText("EMA crossover")).toBeTruthy(); expect(within(sel).getByText("mine.py (v2)")).toBeTruthy();
    expect(field("File name").value).toBe("my_strategy.py"); expect((screen.getByLabelText("editor") as HTMLTextAreaElement).value).toContain("class MyStrategy(Strategy):"); expect(screen.getByText("No runs yet.")).toBeTruthy();
  });

  it("selects BTCUSDT 5m local data and its latest 30 days by default", async () => {
    await mount(); expect(field("Symbol").value).toBe("BTCUSDT"); expect(field("Timeframe").value).toBe("5m"); expect(field("Start (UTC)").value).toBe("2024-05-31"); expect(field("End (UTC, inclusive)").value).toBe("2024-06-30");
    expect(screen.getByText("2024-01-01 → 2024-06-30").parentElement!.textContent).toBe("Stored: 2024-01-01 → 2024-06-30 · 50,000 candles · 2,000 missing"); expect(document.querySelectorAll("#lab-symbols option")).toHaveLength(2);
  });

  it("falls back to the first stored data set when there is no BTCUSDT 5m", async () => {
    vi.mocked(lab.inventory).mockResolvedValue([ROW_ETH]); await mount(); expect(field("Symbol").value).toBe("ETHUSDT"); expect(field("Timeframe").value).toBe("1h"); expect(field("End (UTC, inclusive)").value).toBe("2024-04-10");
  });

  it("explains that nothing is stored locally and keeps Run disabled", async () => {
    vi.mocked(lab.inventory).mockResolvedValue([]); await mount(); expect(screen.getByText(/^No local BTCUSDT 5m candles\./)).toBeTruthy(); expect(btn(/Run/).disabled).toBe(true); expect(lab.data).not.toHaveBeenCalled(); expect(field("Timeframe").value).toBe("5m");
  });

  it("shows load failures", async () => {
    vi.mocked(lab.inventory).mockRejectedValue(new Error("inventory down")); await mount(); expect(alertText()).toBe("inventory down");
  });

  it("shows a script list failure", async () => {
    vi.mocked(lab.scripts).mockRejectedValue(new Error("scripts down")); await mount(); expect(alertText()).toBe("scripts down");
  });

  it("aborts a running job on unmount", async () => {
    const wait = deferred<Job>(); vi.mocked(lab.run).mockResolvedValue({ id: "j1" }); vi.mocked(waitJob).mockReturnValue(wait.promise); const { unmount } = await mount(); await click(btn(/Run/));
    const signal = vi.mocked(waitJob).mock.calls[0][2]; unmount(); expect(signal.aborted).toBe(true); wait.reject(new Error("aborted")); await flush();
  });
});

describe("StrategyLab validation and data status", () => {
  it("shows validating… until the debounced static check returns", async () => {
    render(<StrategyLab />); await flush(); expect(screen.getByText("validating…")).toBeTruthy(); expect(lab.validate).not.toHaveBeenCalled(); await flush(500); expect(lab.validate).toHaveBeenCalledTimes(1); expect(screen.getByText("✓ script valid")).toBeTruthy();
  });

  it("validates once after the user stops typing", async () => {
    await mount(); vi.mocked(lab.validate).mockClear(); const ed = screen.getByLabelText("editor"); change(ed, "a"); await flush(300); change(ed, "ab"); await flush(499); expect(lab.validate).not.toHaveBeenCalled(); await flush(1); expect(lab.validate).toHaveBeenCalledTimes(1); expect(lab.validate).toHaveBeenCalledWith("ab");
  });

  it("lists diagnostics with their severity and passes them to the editor, and blocks Run on an invalid script", async () => {
    vi.mocked(lab.validate).mockResolvedValue({ ok: false, diagnostics: [diag(), diag({ line: 9, severity: "warning", message: "unused" })], class_name: null, params: {} }); await mount();
    expect(screen.getByText("line 3: bad name").className).toContain("text-down"); expect(screen.getByText("line 9: unused").className).toContain("text-yellow-400"); expect(screen.getByText("markers:3:error,9:warning")).toBeTruthy(); expect(btn(/Run/).disabled).toBe(true);
  });

  it("keeps validating… and Run disabled when the validator is unreachable", async () => {
    vi.mocked(lab.validate).mockRejectedValue(new Error("down")); await mount(); expect(screen.getByText("validating…")).toBeTruthy(); expect(btn(/Run/).disabled).toBe(true);
  });

  it("shows the coverage of the selected range", async () => {
    await mount(); expect(lab.data).toHaveBeenCalledWith("BTCUSDT", "5m", Date.UTC(2024, 4, 31), Date.UTC(2024, 5, 30) + 86_400_000);
    const line = screen.getByText(/^Range:/); expect(line.textContent).toBe("Range: 8,600 / 8,640 candles · coverage 99.54% · 40 missing · integrity ok · funding 90"); expect(screen.getByText("ok").className).toContain("text-up");
  });

  it("flags integrity errors with their details and a data failure", async () => {
    vi.mocked(lab.data).mockResolvedValueOnce({ ...DS, integrity: "errors", integrity_errors: ["gap at 1", "dup at 2"] }); await mount(); const i = screen.getByText("errors"); expect(i.className).toContain("text-down"); expect(i.getAttribute("title")).toBe("gap at 1\ndup at 2");
    vi.mocked(lab.data).mockRejectedValueOnce(new Error("data 500")); change(field("End (UTC, inclusive)"), "2024-06-29"); await flush(300); expect(screen.getByText("data 500").className).toContain("text-down"); expect(screen.queryByText(/^Range:/)).toBeNull();
  });

  it("omits the missing-candles note for complete data", async () => {
    vi.mocked(lab.inventory).mockResolvedValue([ROW_ETH]); await mount(); expect(screen.getByText(/^Stored:/).textContent).toBe("Stored: 2024-03-01 → 2024-04-10 · 900 candles");
  });

  it("warns when the selected range is outside the local data and does not query it", async () => {
    await mount(); vi.mocked(lab.data).mockClear(); change(field("Start (UTC)"), "2023-12-01"); await flush(300); expect(screen.getByText("Selected range is outside the local data.")).toBeTruthy(); expect(btn(/Run/).disabled).toBe(true);
  });

  it("does not query an empty or inverted range", async () => {
    await mount(); vi.mocked(lab.data).mockClear(); change(field("Start (UTC)"), ""); await flush(300); expect(lab.data).not.toHaveBeenCalled(); change(field("Start (UTC)"), "2024-06-30"); change(field("End (UTC, inclusive)"), "2024-06-01"); await flush(300); expect(lab.data).not.toHaveBeenCalled(); expect(btn(/Run/).disabled).toBe(true);
  });

  it("debounces range changes into one data query", async () => {
    await mount(); vi.mocked(lab.data).mockClear(); change(field("End (UTC, inclusive)"), "2024-06-28"); await flush(200); change(field("End (UTC, inclusive)"), "2024-06-27"); await flush(300); expect(lab.data).toHaveBeenCalledTimes(1);
  });

  it("moves to the stored range of another symbol or timeframe, and leaves the range alone when none is stored", async () => {
    await mount(); change(field("Timeframe"), "1h"); expect(field("Timeframe").value).toBe("1h"); expect(field("End (UTC, inclusive)").value).toBe("2024-06-30"); expect(within(field("Timeframe")).getByText("1h (no local data)")).toBeTruthy(); expect(within(field("Timeframe")).getByText("5m")).toBeTruthy();
    change(field("Symbol"), " ethusdt "); expect(field("Symbol").value).toBe("ETHUSDT"); expect(field("Start (UTC)").value).toBe("2024-03-11"); expect(field("End (UTC, inclusive)").value).toBe("2024-04-10"); expect(screen.queryByText(/^No local/)).toBeNull();
  });
});

describe("StrategyLab scripts", () => {
  it("opens a library script read-only-style: shows the note, no version list and a disabled Delete", async () => {
    await mount(); await openScript("b1"); expect((screen.getByLabelText("editor") as HTMLTextAreaElement).value).toBe("src-b1"); expect(field("File name").value).toBe("ema.py"); expect(screen.getByText("Library script: edits are saved as your own copy.")).toBeTruthy();
    expect(lab.versions).not.toHaveBeenCalled(); expect(screen.queryByLabelText("Version")).toBeNull(); expect(btn("Delete").disabled).toBe(true); expect(btn("Duplicate").disabled).toBe(false);
  });

  it("opens a user script with its versions and switches version", async () => {
    await mount(); await openScript("u1"); expect(lab.versions).toHaveBeenCalledWith("u1"); expect(screen.queryByText(/^Library script/)).toBeNull(); const v = field("Version"); expect(v.value).toBe("2"); expect(within(v).getByText("v2 · fix")).toBeTruthy(); expect(within(v).getByText("v1")).toBeTruthy();
    change(v, "1"); await flush(); expect(lab.script).toHaveBeenLastCalledWith("u1", 1); expect(field("Version").value).toBe("1");
  });

  it("hides the version list when there is only one version", async () => {
    vi.mocked(lab.versions).mockResolvedValue([{ version: 1, created: 1, note: "" }]); await mount(); await openScript("u1"); expect(screen.queryByLabelText("Version")).toBeNull();
  });

  it("returns to a blank new script", async () => {
    await mount(); await openScript("u1"); await openScript(""); expect(field("File name").value).toBe("my_strategy.py"); expect((screen.getByLabelText("editor") as HTMLTextAreaElement).value).toContain("class MyStrategy"); expect(btn("Duplicate").disabled).toBe(true); expect(screen.queryByLabelText("Version")).toBeNull();
  });

  it("clears an earlier error when a script opens, and reports one that cannot be opened", async () => {
    vi.mocked(lab.inventory).mockRejectedValue(new Error("inventory down")); await mount(); expect(alertText()).toBe("inventory down"); await openScript("u1"); expect(screen.queryByRole("alert")).toBeNull();
    vi.mocked(lab.script).mockRejectedValue(new Error("script gone")); await openScript("b1"); expect(alertText()).toBe("script gone");
  });

  it("marks edits as unsaved", async () => {
    await mount(); expect(btn("Save").textContent).toBe("Save"); change(screen.getByLabelText("editor"), "x"); expect(btn(/^Save( \*)?$/).textContent).toBe("Save *"); await openScript("u1"); expect(btn("Save").textContent).toBe("Save"); change(field("File name"), "other.py"); expect(btn(/^Save( \*)?$/).textContent).toBe("Save *");
  });

  it("saves a new script, reports the version and refreshes the lists", async () => {
    vi.mocked(lab.save).mockResolvedValue({ ...script(MINE), name: "new.py", id: "n1", version: 1 }); await mount(); change(field("File name"), "new.py"); vi.mocked(lab.scripts).mockClear(); await click(btn(/^Save( \*)?$/));
    expect(lab.save).toHaveBeenCalledWith("new.py", expect.stringContaining("class MyStrategy"), undefined); expect(screen.getByText("Saved new.py (v1)")).toBeTruthy(); expect(lab.scripts).toHaveBeenCalledTimes(1); expect(lab.versions).toHaveBeenCalledWith("n1"); expect(btn("Save").textContent).toBe("Save");
  });

  it("saves a new version of the open user script under the same name", async () => {
    vi.mocked(lab.save).mockResolvedValue({ ...script(MINE), version: 3 }); await mount(); await openScript("u1"); await click(btn("Save")); expect(lab.save).toHaveBeenCalledWith("mine.py", "src-u1", "u1"); expect(screen.getByText("Saved mine.py (v3)")).toBeTruthy();
  });

  it("saves a renamed user script as a new script", async () => {
    vi.mocked(lab.save).mockResolvedValue({ ...script(MINE), name: "renamed.py", id: "n2", version: 1 }); await mount(); await openScript("u1"); change(field("File name"), "renamed.py"); await click(btn(/^Save( \*)?$/)); expect(lab.save).toHaveBeenCalledWith("renamed.py", "src-u1", undefined);
  });

  it("forks a library script into a numbered copy and keeps a chosen new name", async () => {
    vi.mocked(lab.scripts).mockResolvedValue([BUILTIN, MINE, { ...MINE, id: "c", name: "ema (copy).py" }]); vi.mocked(lab.save).mockResolvedValue({ ...script(MINE), name: "x", id: "f1", version: 1 }); await mount(); await openScript("b1");
    await click(btn("Save")); expect(lab.save).toHaveBeenLastCalledWith("ema (copy 2).py", "src-b1", undefined); change(field("File name"), "mine.py"); await click(btn(/^Save( \*)?$/)); expect(lab.save).toHaveBeenLastCalledWith("mine.py", "src-b1", undefined);
  });

  it("shows a save failure and clears the previous message", async () => {
    vi.mocked(lab.save).mockResolvedValueOnce({ ...script(MINE), version: 3 }).mockRejectedValueOnce(new Error("disk full")); await mount(); await openScript("u1"); await click(btn("Save")); expect(screen.getByText("Saved mine.py (v3)")).toBeTruthy(); await click(btn("Save")); expect(alertText()).toBe("disk full"); expect(screen.queryByText(/^Saved/)).toBeNull();
  });

  it("saves with the editor shortcut", async () => {
    vi.mocked(lab.save).mockResolvedValue({ ...script(MINE), version: 1 }); await mount(); await click(btn("hotkey-save")); expect(lab.save).toHaveBeenCalledTimes(1);
  });

  it("duplicates the open script under a free copy name and opens the copy", async () => {
    vi.mocked(lab.duplicate).mockResolvedValue(script({ ...MINE, id: "d1", name: "mine (copy).py" })); vi.mocked(lab.script).mockImplementation(async (id) => (id === "d1" ? script({ ...MINE, id: "d1", name: "mine (copy).py" }) : script(MINE))); await mount(); await openScript("u1"); vi.mocked(lab.scripts).mockClear();
    await click(btn("Duplicate")); expect(lab.duplicate).toHaveBeenCalledWith("u1", "mine (copy).py"); expect(lab.scripts).toHaveBeenCalled(); expect(field("File name").value).toBe("mine (copy).py");
  });

  it("shows a duplicate failure", async () => {
    vi.mocked(lab.duplicate).mockRejectedValue(new Error("cannot copy")); await mount(); await openScript("u1"); await click(btn("Duplicate")); expect(alertText()).toBe("cannot copy");
  });

  it("deletes a user script after confirmation and falls back to a new script", async () => {
    const ask = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true); vi.mocked(lab.remove).mockResolvedValue({ deleted: 1 }); await mount(); await openScript("u1");
    await click(btn("Delete")); expect(ask).toHaveBeenCalledWith("Delete mine.py and all its versions?"); expect(lab.remove).not.toHaveBeenCalled();
    await click(btn("Delete")); expect(lab.remove).toHaveBeenCalledWith("u1"); expect(field("File name").value).toBe("my_strategy.py"); expect(field("Open script").value).toBe(""); expect(screen.queryByLabelText("Version")).toBeNull();
  });

  it("shows a delete failure", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true); vi.mocked(lab.remove).mockRejectedValue(new Error("in use")); await mount(); await openScript("u1"); await click(btn("Delete")); expect(alertText()).toBe("in use"); expect(field("File name").value).toBe("mine.py");
  });

  it("formats the source, or reports why it could not", async () => {
    vi.mocked(lab.format).mockResolvedValueOnce({ source: "formatted" }).mockRejectedValueOnce(new Error("syntax error")); await mount(); await click(btn("Format")); expect((screen.getByLabelText("editor") as HTMLTextAreaElement).value).toBe("formatted"); await click(btn("Format")); expect(alertText()).toBe("syntax error");
  });
});

describe("StrategyLab running", () => {
  const ticks = (...stages: [string, number][]) => vi.mocked(waitJob).mockImplementation(async (_id, onTick) => { for (const [stage, p] of stages) onTick(doneJob({ state: "running", stage, progress: p, result: undefined })); return doneJob(); });
  const start = async () => { vi.mocked(lab.run).mockResolvedValue({ id: "j1" }); await click(btn(/Run/)); };

  it("sends the script with the selected data, settings and defaults", async () => {
    ticks(); await mount(); change(field("Initial capital ($)"), "2000"); change(field("Risk / trade (%)"), "1"); change(field("Leverage (x)"), "5"); change(field("Commission / side (%)"), "0.1"); change(field("Slippage (ticks)"), "3"); change(field("Max exposure (%)"), "50"); change(field("Default stop (%)"), "2"); fireEvent.click(field("Bar magnifier (1m)"));
    await start(); expect(runBody()).toEqual({ source: expect.stringContaining("class MyStrategy"), name: "my_strategy.py", symbol: "BTCUSDT", interval: "5m", start: Date.UTC(2024, 4, 31), end: Date.UTC(2024, 5, 30) + 86_400_000, params: {}, magnifier: false, default_stop_pct: 2,
      config: { initial_capital: 2000, risk_pct: 1, leverage: 5, commission_pct: 0.1, slippage_ticks: 3, max_exposure_pct: 50 } });
  });

  it("logs the stages, shows progress and then the result with the script's own output and warnings", async () => {
    const wait = deferred<Job>(); vi.mocked(waitJob).mockImplementation((_id, onTick) => { onTick(doneJob({ state: "running", stage: "loading", progress: 0.25, result: undefined })); onTick(doneJob({ state: "running", stage: "loading", progress: 0.3, result: undefined })); return wait.promise; });
    await mount(); expect(screen.getByText("No results yet. Pick a script and local data, then press Run.")).toBeTruthy(); await start();
    const bar = screen.getByRole("progressbar"); expect(bar.getAttribute("aria-valuenow")).toBe("30"); expect(bar.textContent).toBe("loading · 30%"); expect(screen.getByText("running")).toBeTruthy(); expect(screen.getByText("Running…")).toBeTruthy(); expect(btn(/Run/).disabled).toBe(true); expect(btn("■ Stop").disabled).toBe(false);
    wait.resolve(doneJob()); await flush(); expect(screen.queryByRole("progressbar")).toBeNull(); expect(screen.getByText("done")).toBeTruthy(); expect(screen.getByText("results:r1")).toBeTruthy(); expect(btn("■ Stop").disabled).toBe(true);
    expect(logText().split("\n")).toEqual(["12:00:01 run my_strategy.py · BTCUSDT 5m · 2024-05-31 → 2024-06-30", "12:00:01 loading", "12:00:01 done: 2 trades, net 3.00", "12:00:01 script: hello from script", "12:00:01 warning: thin data"]);
    expect(screen.getByText(/^EMA cross · BTCUSDT 1m · .* · 60 candles · data abcdef01$/)).toBeTruthy();
  });

  it("logs a finished run without warnings", async () => {
    ticks(); vi.mocked(waitJob).mockResolvedValue(doneJob({ result: { results: [runResult({ id: "r1", logs: [] })] } })); await mount(); await start(); expect(logText().split("\n")).toHaveLength(2);
  });

  it("shows the error with its script line and marks that line in the editor", async () => {
    vi.mocked(waitJob).mockResolvedValue(doneJob({ state: "error", result: undefined, detail: { kind: "runtime", message: "division by zero", line: 12, type: "ZeroDivisionError" } })); await mount(); await start();
    expect(alertText()).toBe("line 12: ZeroDivisionError: division by zero"); expect(screen.getByText("error")).toBeTruthy(); expect(screen.getByText("markers:12:error")).toBeTruthy(); expect(logText()).toContain("error: line 12: ZeroDivisionError: division by zero");
  });

  it.each([["a plain job error", { error: "worker died", detail: null }, "worker died"], ["a generic message", { error: null }, "run failed"], ["a detail without a line", { detail: { kind: "validation", message: "no class", line: null } }, "no class"]])("shows %s", async (_n, over, text) => {
    vi.mocked(waitJob).mockResolvedValue(doneJob({ state: "error", result: undefined, ...over } as Partial<Job>)); await mount(); await start(); expect(alertText()).toBe(text); expect(screen.getByText("markers:")).toBeTruthy();
  });

  it("logs a cancelled run", async () => {
    vi.mocked(waitJob).mockResolvedValue(doneJob({ state: "cancelled", result: undefined })); await mount(); await start(); expect(screen.getByText("cancelled", { selector: "span" })).toBeTruthy(); expect(logText()).toMatch(/ cancelled$/);
  });

  it("ignores a finished job that has no results", async () => {
    vi.mocked(waitJob).mockResolvedValue(doneJob({ result: { warnings: [] } })); await mount(); await start(); expect(screen.getByText(/^No results yet/)).toBeTruthy(); expect(btn("Save result").disabled).toBe(true);
  });

  it("reports a run that cannot start", async () => {
    vi.mocked(lab.run).mockRejectedValue(new Error("HTTP 422")); await mount(); await click(btn(/Run/)); expect(alertText()).toBe("HTTP 422"); expect(logText()).toMatch(/error: HTTP 422$/); expect(btn(/Run/).disabled).toBe(false);
  });

  it("clears the previous error and message when running again", async () => {
    vi.mocked(lab.run).mockRejectedValueOnce(new Error("first")); await mount(); await click(btn(/Run/)); expect(alertText()).toBe("first"); ticks(); await start(); expect(screen.queryByText("first")).toBeNull();
  });

  it("runs from the editor shortcut only when a run is possible", async () => {
    ticks(); vi.mocked(lab.run).mockResolvedValue({ id: "j1" }); vi.mocked(lab.validate).mockResolvedValue({ ok: false, diagnostics: [], class_name: null, params: {} }); await mount(); await click(btn("hotkey-run")); expect(lab.run).not.toHaveBeenCalled();
    vi.mocked(lab.validate).mockResolvedValue(VALID); change(screen.getByLabelText("editor"), "ok"); await flush(500); await click(btn("hotkey-run")); expect(lab.run).toHaveBeenCalledTimes(1);
  });

  it("stops the running job on the server and reports a failed stop", async () => {
    const wait = deferred<Job>(); vi.mocked(waitJob).mockReturnValue(wait.promise); vi.mocked(api.cancel).mockRejectedValueOnce(new Error("stop refused")).mockResolvedValue(doneJob()); await mount(); await start();
    await click(btn("■ Stop")); expect(api.cancel).toHaveBeenCalledWith("j1"); expect(alertText()).toBe("stop refused"); wait.resolve(doneJob({ state: "cancelled", result: undefined })); await flush();
  });

  it("does not call stop before the server returned a job id", async () => {
    const started = deferred<{ id: string }>(); vi.mocked(lab.run).mockReturnValue(started.promise); await mount(); await click(btn(/Run/)); await click(btn("■ Stop")); expect(api.cancel).not.toHaveBeenCalled(); vi.mocked(waitJob).mockResolvedValue(doneJob()); started.resolve({ id: "j1" }); await flush();
  });

  it("saves the last result under the script name and reports a failure", async () => {
    ticks(); vi.mocked(api.save).mockResolvedValueOnce(["a"]).mockRejectedValueOnce(new Error("db locked")); await mount(); expect(btn("Save result").disabled).toBe(true); await start();
    await click(btn("Save result")); expect(api.save).toHaveBeenCalledWith("j1", "my_strategy.py"); expect(screen.getByText("Result saved (Backtesting → Saved)")).toBeTruthy(); await click(btn("Save result")); expect(alertText()).toBe("db locked");
  });

  it("keeps the ten newest results, newest first, and switches between them", async () => {
    let n = 0; vi.mocked(lab.run).mockResolvedValue({ id: "j1" }); vi.mocked(waitJob).mockImplementation(async () => { n++; return doneJob({ result: { results: [runResult({ id: `r${n}`, strategy_name: `S${n}` })] } }); }); await mount();
    for (let i = 0; i < 11; i++) await click(btn(/Run/)); const tabs = screen.getAllByRole("button", { name: /^S\d+ · BTCUSDT 1m$/ }); expect(tabs.map((t) => t.textContent)).toEqual(Array.from({ length: 10 }, (_, i) => `S${11 - i} · BTCUSDT 1m`)); expect(screen.getByText("results:r11")).toBeTruthy();
    fireEvent.click(tabs[3]); expect(screen.getByText("results:r8")).toBeTruthy();
  });

  it("clears the execution log", async () => {
    ticks(); await mount(); await start(); expect(logText()).not.toBe("No runs yet."); await click(btn("Clear")); expect(screen.getByText("No runs yet.")).toBeTruthy();
  });

  it("keeps only the last 500 log lines", async () => {
    vi.mocked(lab.run).mockResolvedValue({ id: "j1" }); vi.mocked(waitJob).mockImplementation(async (_id, onTick) => { for (let i = 0; i < 600; i++) onTick(doneJob({ state: "running", stage: `s${i}`, result: undefined })); return doneJob(); }); await mount(); await start();
    const lines = logText().split("\n"); expect(lines).toHaveLength(500); expect(lines.at(-1)).toMatch(/warning: thin data$/); expect(lines[0]).not.toMatch(/ run my_strategy/);
  });
});

describe("StrategyLab parameters", () => {
  const params = () => screen.getByLabelText("Parameters (JSON, overrides the script's defaults)") as HTMLTextAreaElement;

  it("uses the script's own defaults as the placeholder", async () => {
    await mount(); expect(params().placeholder).toBe('{"fast":9}');
  });

  it("uses an empty object as the placeholder until validation returns", async () => {
    render(<StrategyLab />); await flush(); expect(params().placeholder).toBe("{}");
  });

  it("sends a JSON object override", async () => {
    vi.mocked(waitJob).mockResolvedValue(doneJob()); vi.mocked(lab.run).mockResolvedValue({ id: "j1" }); await mount(); change(params(), '{"fast": 5}'); expect(screen.queryByText("Parameters must be a JSON object.")).toBeNull(); await click(btn(/Run/)); expect(runBody().params).toEqual({ fast: 5 });
  });

  it.each([["invalid JSON", "{nope"], ["an array", "[1]"], ["a number", "5"], ["null", "null"]])("rejects %s and blocks Run", async (_n, text) => {
    await mount(); change(params(), text); expect(screen.getByText("Parameters must be a JSON object.")).toBeTruthy(); expect(params().className).toContain("border-down"); expect(btn(/Run/).disabled).toBe(true);
  });

  it("treats blank parameters as no override", async () => {
    await mount(); change(params(), "   "); expect(btn(/Run/).disabled).toBe(false); expect(params().className).not.toContain("border-down");
  });
});
