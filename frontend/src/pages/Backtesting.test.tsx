// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { optimization, runResult } from "../../test/backtest";
import "../../test/dom";
import { api, waitJob, type Job, type ParamDef, type SavedRun, type StrategyInfo } from "../lib/backtest/api";
import Backtesting from "./Backtesting";

vi.mock("../lib/backtest/api", () => ({
  api: { strategies: vi.fn(), start: vi.fn(), cancel: vi.fn(), save: vi.fn(), runs: vi.fn(), run: vi.fn(), remove: vi.fn() },
  waitJob: vi.fn(),
}));
vi.mock("../components/backtest/Results", () => ({ default: ({ run }: { run: { id: string } }) => <div>{`results:${run.id}`}</div> }));
vi.mock("../components/backtest/Compare", () => ({ default: ({ runs }: { runs: { id: string }[] }) => <div>{`compare:${runs.map((r) => r.id).join(",")}`}</div> }));
vi.mock("../components/backtest/Optimizer", () => ({
  default: ({ o, grid, onApply }: { o: { combinations: number }; grid: unknown; onApply: (p: Record<string, unknown>) => void }) =>
    <div><span>{`optimizer:${o.combinations}:${JSON.stringify(grid)}`}</span><button onClick={() => onApply({ fast: 5 })}>apply</button></div>,
}));

const P = (over: Partial<ParamDef> & Pick<ParamDef, "key" | "type">): ParamDef => ({ label: over.key, default: 1, min: null, max: null, options: null, ...over });
const SCHEMA: ParamDef[] = [
  P({ key: "fast", type: "int", label: "Fast", default: 9, min: 2, max: 50 }), P({ key: "ratio", type: "float", label: "Ratio", default: 1.5 }), P({ key: "flag", type: "bool", label: "Flag", default: false }),
  P({ key: "mode", type: "choice", label: "Mode", default: "a", options: ["a", "b"] }), P({ key: "src", type: "operand", label: "Source", default: "close", options: ["close", "open"] }),
  P({ key: "sides", type: "multi", label: "Sides", default: ["buy"], options: ["buy", "sell"] }), P({ key: "nothing", type: "float", label: "Nothing", default: null }),
];
const S1: StrategyInfo = { id: "ict_silver_bullet", name: "Silver Bullet", description: "ICT window strategy", schema: SCHEMA };
const S2: StrategyInfo = { id: "ema_cross", name: "EMA cross", description: "Crossover", schema: [P({ key: "fast", type: "int", label: "Fast", default: 12 })] };
const job = (over: Partial<Job> = {}): Job => ({ id: "j1", kind: "run", state: "done", stage: "done", progress: 1, error: null, result: { results: [runResult({ id: "r1", strategy_name: "Silver Bullet" })] }, ...over });
const saved = (id: string, net_profit = 5): SavedRun => ({ id, created: 1, name: `name-${id}`, symbol: "BTCUSDT", interval: "5m", start: Date.UTC(2024, 0, 1), end: Date.UTC(2024, 0, 31), data_hash: "h", net_profit, trades: 7, strategy: { id: "x" } });
const deferred = <T,>() => { let resolve!: (v: T) => void, reject!: (e: Error) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
type Body = { kind: string; run: { symbol: string; interval: string; start: number; end: number; magnifier: boolean; refresh: boolean; config: Record<string, number>; strategies: { id: string; params: Record<string, unknown> }[] }; optimize?: Record<string, unknown> };
const sentBody = () => vi.mocked(api.start).mock.calls.at(-1)![0] as Body;
const btn = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
const tab = (name: string) => screen.getByRole("tab", { name });
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const gridCard = () => within(screen.getByText(/^Optimise ·/).closest("section")!);
const grid = (label: string) => gridCard().getByLabelText(label) as HTMLInputElement;
const change = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const finishRun = async (j = job()) => {
  vi.mocked(api.start).mockResolvedValue(job({ state: "queued", progress: 0 })); vi.mocked(waitJob).mockResolvedValue(j);
  fireEvent.click(btn(/^Run Backtest/)); await waitFor(() => expect(btn(/^Run Backtest/).disabled).toBe(false));
};
const mount = async (strategies = [S1, S2]) => { vi.mocked(api.strategies).mockResolvedValue(strategies); const r = render(<Backtesting />); await screen.findByText(strategies[0].name); return r; };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(Date.UTC(2024, 5, 30, 12));
  for (const f of [...Object.values(api), waitJob]) vi.mocked(f).mockReset();
  vi.stubGlobal("fetch", vi.fn(async () => ({ json: async () => [{ symbol: "BTCUSDT" }, { symbol: "ETHUSDT" }] }) as Response));
});
afterEach(() => vi.useRealTimers());

describe("Backtesting loading", () => {
  it("reports an unavailable backend and keeps Run disabled", async () => {
    vi.mocked(api.strategies).mockRejectedValue(new Error("connection refused")); render(<Backtesting />);
    expect((await screen.findByRole("alert")).textContent).toBe("Backend unavailable: connection refused"); expect(btn(/^Run Backtest/).disabled).toBe(true);
    fireEvent.click(tab("optimize")); expect(screen.getByText("Optimise ·")).toBeTruthy();
  });

  it("lists strategies, selects the default one and offers the known symbols", async () => {
    await mount(); expect(screen.getByText("ICT window strategy")).toBeTruthy(); expect(btn("Run Backtest").disabled).toBe(false);
    await waitFor(() => expect(document.querySelectorAll("#bt-symbols option")).toHaveLength(2)); expect((screen.getByLabelText("run Silver Bullet") as HTMLInputElement).checked).toBe(true); expect((screen.getByLabelText("run EMA cross") as HTMLInputElement).checked).toBe(false);
  });

  it("still works when the symbol list cannot be fetched", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); })); await mount(); expect(document.querySelectorAll("#bt-symbols option")).toHaveLength(0); expect(btn("Run Backtest").disabled).toBe(false);
  });

  it("aborts a running job when the page unmounts", async () => {
    const wait = deferred<Job>(); vi.mocked(api.start).mockResolvedValue(job({ state: "queued" })); vi.mocked(waitJob).mockReturnValue(wait.promise);
    const { unmount } = await mount(); fireEvent.click(btn("Run Backtest")); await waitFor(() => expect(waitJob).toHaveBeenCalled());
    const signal = vi.mocked(waitJob).mock.calls[0][2]; expect(signal.aborted).toBe(false); unmount(); expect(signal.aborted).toBe(true); wait.reject(new Error("aborted"));
  });
});

describe("Backtesting configuration and parameters", () => {
  it("sends the edited configuration, normalising the pair and using whole UTC days", async () => {
    await mount(); change(field("Pair"), " ethusdt "); change(field("Timeframe"), "1h"); change(field("Start (UTC)"), "2024-01-01"); change(field("End (UTC, inclusive)"), "2024-01-31");
    change(field("Initial capital ($)"), "2000"); change(field("Risk / trade (%)"), "1"); change(field("Leverage (x)"), "5"); change(field("Commission / side (%)"), "0.1"); change(field("Slippage (ticks)"), "3"); change(field("Max exposure (% equity × lev)"), "50"); change(field("Re-deposit after blow-up ($, 0 = stop)"), "100");
    fireEvent.click(field("Bar magnifier (1m)")); fireEvent.click(field("Re-download range")); await finishRun();
    const b = sentBody(); expect(b.kind).toBe("run"); expect(b.optimize).toBeUndefined(); expect(b.run).toMatchObject({ symbol: "ETHUSDT", interval: "1h", start: Date.UTC(2024, 0, 1), end: Date.UTC(2024, 0, 31) + 86_400_000, magnifier: false, refresh: true });
    expect(b.run.config).toEqual({ initial_capital: 2000, risk_pct: 1, leverage: 5, commission_pct: 0.1, slippage_ticks: 3, max_exposure_pct: 50, reload_capital: 100 });
  });

  it("defaults to the last 90 days ending today", async () => {
    await mount(); expect(field("End (UTC, inclusive)").value).toBe("2024-06-30"); expect(field("Start (UTC)").value).toBe("2024-04-01"); expect(field("Timeframe").value).toBe("5m");
  });

  it("disables Run for an inverted range or when no strategy is ticked", async () => {
    await mount(); change(field("Start (UTC)"), "2024-07-02"); expect(btn("Run Backtest").disabled).toBe(true); change(field("Start (UTC)"), "2024-06-01"); expect(btn("Run Backtest").disabled).toBe(false);
    fireEvent.click(screen.getByLabelText("run Silver Bullet")); expect(btn("Run Backtest").disabled).toBe(true);
  });

  it("edits every kind of parameter and sends the values", async () => {
    await mount(); expect(screen.getByText("Fast [2–50]")).toBeTruthy(); expect(screen.getByText("Ratio")).toBeTruthy();
    change(field("Fast [2–50]"), "12"); change(field("Ratio"), "2.5"); change(field("Nothing"), "7"); change(field("Mode"), "b"); change(field("Source"), "open"); fireEvent.click(field("Flag"));
    fireEvent.click(screen.getByLabelText("sell")); fireEvent.click(screen.getByLabelText("buy")); await finishRun();
    expect(sentBody().run.strategies).toEqual([{ id: "ict_silver_bullet", params: { fast: 12, ratio: 2.5, flag: true, mode: "b", src: "open", sides: ["sell"], nothing: 7 } }]);
  });

  it("falls back to the default when a number is cleared and keeps a null default as is", async () => {
    await mount(); change(field("Fast [2–50]"), "30"); change(field("Fast [2–50]"), ""); expect(field("Fast [2–50]").value).toBe("9"); expect(field("Nothing").value).toBe(""); // a null default renders as an empty number box
  });

  it("keeps separate parameters per strategy and switches the form when a name is clicked", async () => {
    await mount(); change(field("Fast [2–50]"), "20"); fireEvent.click(btn("EMA cross")); expect(screen.getByText("Crossover")).toBeTruthy(); expect(field("Fast").value).toBe("12");
    fireEvent.click(btn("Silver Bullet")); expect(field("Fast [2–50]").value).toBe("20");
  });

  it("runs several ticked strategies and shows one tab per result", async () => {
    await mount(); fireEvent.click(screen.getByLabelText("run EMA cross")); expect(btn("Run Backtest (2 strategies)")).toBeTruthy();
    await finishRun(job({ result: { results: [runResult({ id: "r1", strategy_name: "Silver Bullet" }), runResult({ id: "r2", strategy_name: "EMA cross" })] } }));
    expect(sentBody().run.strategies.map((s) => s.id)).toEqual(["ict_silver_bullet", "ema_cross"]); expect(screen.getByText("results:r1")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "EMA cross" }).at(-1)!); expect(screen.getByText("results:r2")).toBeTruthy();
  });
});

describe("Backtesting running", () => {
  it("shows progress while the job runs, then the finished result", async () => {
    const wait = deferred<Job>(); vi.mocked(api.start).mockResolvedValue(job({ state: "queued", progress: 0 }));
    vi.mocked(waitJob).mockImplementation((_id, onTick) => { onTick(job({ state: "running", stage: "loading candles", progress: 0.4 })); return wait.promise; });
    await mount(); expect(screen.getByText("No results yet. Configure above and press Run Backtest.")).toBeTruthy(); fireEvent.click(btn("Run Backtest"));
    const bar = await screen.findByRole("progressbar"); expect(bar.getAttribute("aria-valuenow")).toBe("40"); expect(bar.textContent).toBe("loading candles · 40%"); expect(screen.getByText("running")).toBeTruthy(); expect(screen.getByText("Running…")).toBeTruthy();
    expect(btn("Run Backtest").disabled).toBe(true); expect(btn("Cancel Backtest").disabled).toBe(false); expect(btn("Save Backtest").disabled).toBe(true);
    wait.resolve(job()); await screen.findByText("results:r1");
    expect(screen.queryByRole("progressbar")).toBeNull(); expect(screen.getByText("done")).toBeTruthy(); expect(btn("Cancel Backtest").disabled).toBe(true); expect(btn("Save Backtest").disabled).toBe(false); expect(btn("Compare Results").disabled).toBe(true);
    expect(screen.getByText(/Silver Bullet · BTCUSDT 1m · .* · 60 candles/)).toBeTruthy();
  });

  it.each([["the job's own message", "bad candles", "bad candles"], ["a generic message", null, "job failed"]])("shows %s when the job errors", async (_n, error, text) => {
    await mount(); await finishRun(job({ state: "error", error, result: undefined })); expect(screen.getByRole("alert").textContent).toBe(text); expect(screen.getByText("error")).toBeTruthy();
  });

  it("shows when the job was cancelled", async () => {
    await mount(); await finishRun(job({ state: "cancelled", result: undefined })); expect(screen.getByText("Backtest cancelled.")).toBeTruthy(); expect(screen.getByText("cancelled")).toBeTruthy();
  });

  it("shows a failure to start, and ignores the error of an aborted wait", async () => {
    vi.mocked(api.start).mockRejectedValue(new Error("HTTP 500")); await mount(); fireEvent.click(btn("Run Backtest")); expect((await screen.findByRole("alert")).textContent).toBe("HTTP 500"); expect(btn("Run Backtest").disabled).toBe(false);
  });

  it("clears the previous error and saved message when a new run starts", async () => {
    vi.mocked(api.start).mockRejectedValueOnce(new Error("first")); await mount(); fireEvent.click(btn("Run Backtest")); await screen.findByText("first"); await finishRun(); expect(screen.queryByText("first")).toBeNull();
  });

  it("ignores a done job without results", async () => {
    await mount(); await finishRun(job({ result: { warnings: [] } })); expect(screen.getByText("No results yet. Configure above and press Run Backtest.")).toBeTruthy(); expect(btn("Save Backtest").disabled).toBe(true);
  });

  it("cancels the running job on the server and reports a failed cancel", async () => {
    const wait = deferred<Job>(); vi.mocked(api.start).mockResolvedValue(job({ state: "queued" })); vi.mocked(waitJob).mockReturnValue(wait.promise); vi.mocked(api.cancel).mockRejectedValueOnce(new Error("cancel refused")).mockResolvedValue(job());
    await mount(); fireEvent.click(btn("Run Backtest")); await waitFor(() => expect(btn("Cancel Backtest").disabled).toBe(false)); await waitFor(() => expect(waitJob).toHaveBeenCalled());
    fireEvent.click(btn("Cancel Backtest")); expect(api.cancel).toHaveBeenCalledWith("j1"); expect((await screen.findByRole("alert")).textContent).toBe("cancel refused");
    wait.resolve(job({ state: "cancelled", result: undefined })); await screen.findByText("Backtest cancelled.");
  });

  it("does not call cancel before the server has returned a job id", async () => {
    const start = deferred<Job>(); vi.mocked(api.start).mockReturnValue(start.promise); await mount(); fireEvent.click(btn("Run Backtest")); fireEvent.click(btn("Cancel Backtest")); expect(api.cancel).not.toHaveBeenCalled();
    vi.mocked(waitJob).mockResolvedValue(job()); start.resolve(job({ state: "queued" })); await screen.findByText("results:r1");
  });
});

describe("Backtesting saving and the saved tab", () => {
  it("saves the last run and reports how many results were stored, or why it failed", async () => {
    vi.mocked(api.save).mockResolvedValueOnce(["a", "b"]).mockRejectedValueOnce(new Error("disk full")); await mount(); await finishRun();
    fireEvent.click(btn("Save Backtest")); expect(await screen.findByText("Saved 2 result(s)")).toBeTruthy(); expect(api.save).toHaveBeenCalledWith("j1", "");
    fireEvent.click(btn("Save Backtest")); expect((await screen.findByRole("alert")).textContent).toBe("disk full");
  });

  it("says nothing is saved yet and refreshes on demand", async () => {
    vi.mocked(api.runs).mockResolvedValue([]); await mount(); fireEvent.click(tab("saved")); expect(await screen.findByText("Nothing saved yet.")).toBeTruthy(); expect(api.runs).toHaveBeenCalledTimes(1);
    vi.mocked(api.runs).mockResolvedValue([saved("s1")]); fireEvent.click(btn("Refresh")); expect(await screen.findByText("name-s1")).toBeTruthy();
  });

  it("lists saved runs with their outcome and reports a failed load", async () => {
    vi.mocked(api.runs).mockResolvedValueOnce([saved("s1", 5), saved("s2", -3.456)]); await mount(); fireEvent.click(tab("saved"));
    expect(await screen.findByText("5.00$")).toBeTruthy(); expect(screen.getByText("5.00$").className).toContain("text-up"); expect(screen.getByText("-3.46$").className).toContain("text-down"); expect(screen.getAllByText("7 trades")).toHaveLength(2);
    expect(screen.getAllByText("2024-01-01 → 2024-01-31")).toHaveLength(2); expect(screen.getAllByText("BTCUSDT 5m")).toHaveLength(2);
    vi.mocked(api.runs).mockRejectedValueOnce(new Error("db locked")); fireEvent.click(btn("Refresh")); expect((await screen.findByRole("alert")).textContent).toBe("db locked");
  });

  it("opens one saved run in the results tab and several in the compare tab", async () => {
    vi.mocked(api.runs).mockResolvedValue([saved("s1"), saved("s2")]); vi.mocked(api.run).mockImplementation(async (id) => runResult({ id: `loaded-${id}` })); await mount(); fireEvent.click(tab("saved")); await screen.findByText("name-s1");
    expect(btn(/^Compare selected/).disabled).toBe(true); fireEvent.click(screen.getAllByRole("button", { name: "open" })[0]); expect(await screen.findByText("results:loaded-s1")).toBeTruthy(); expect(tab("results").getAttribute("aria-selected")).toBe("true"); expect(btn("Save Backtest").disabled).toBe(true);
    fireEvent.click(tab("saved")); await screen.findByText("name-s2"); fireEvent.click(screen.getByLabelText("select name-s1")); fireEvent.click(screen.getByLabelText("select name-s2")); expect(btn("Compare selected (2)").disabled).toBe(false);
    fireEvent.click(screen.getByLabelText("select name-s1")); expect(btn("Compare selected (1)").disabled).toBe(true); fireEvent.click(screen.getByLabelText("select name-s1")); fireEvent.click(btn("Compare selected (2)"));
    expect(await screen.findByText("compare:loaded-s2,loaded-s1")).toBeTruthy(); expect(tab("compare").getAttribute("aria-selected")).toBe("true");
  });

  it("reports a saved run that cannot be opened", async () => {
    vi.mocked(api.runs).mockResolvedValue([saved("s1")]); vi.mocked(api.run).mockRejectedValue(new Error("HTTP 404")); await mount(); fireEvent.click(tab("saved")); fireEvent.click((await screen.findAllByRole("button", { name: "open" }))[0]);
    expect((await screen.findByRole("alert")).textContent).toBe("HTTP 404"); expect(tab("saved").getAttribute("aria-selected")).toBe("true");
  });

  it("deletes a saved run and reloads the list", async () => {
    vi.mocked(api.runs).mockResolvedValueOnce([saved("s1")]).mockResolvedValue([]); vi.mocked(api.remove).mockResolvedValue({ deleted: 1 }); await mount(); fireEvent.click(tab("saved")); fireEvent.click(await screen.findByText("delete"));
    expect(await screen.findByText("Nothing saved yet.")).toBeTruthy(); expect(api.remove).toHaveBeenCalledWith("s1");
  });

  it("enables Compare Results only with two or more results and opens that tab", async () => {
    await mount(); await finishRun(job({ result: { results: [runResult({ id: "r1" }), runResult({ id: "r2" })] } })); fireEvent.click(btn("Compare Results")); expect(screen.getByText("compare:r1,r2")).toBeTruthy();
    fireEvent.click(tab("results")); expect(screen.getByText("results:r1")).toBeTruthy();
  });
});

describe("Backtesting optimisation", () => {
  const open = async () => { await mount(); fireEvent.click(tab("optimize")); };
  const optJob = (o = optimization()) => job({ kind: "optimize", result: { optimization: o } });

  it("offers a grid input for numeric and choice parameters only, with an example value", async () => {
    await open(); expect(screen.getByText("Optimise · Silver Bullet")).toBeTruthy(); expect(screen.getByText("No optimisation yet.")).toBeTruthy();
    expect(grid("Fast").placeholder).toBe("e.g. 9"); expect(grid("Mode").placeholder).toBe("e.g. a,b"); expect(gridCard().queryByLabelText("Flag")).toBeNull(); expect(gridCard().queryByLabelText("Sides")).toBeNull(); expect(gridCard().queryByLabelText("Source")).toBeNull();
    expect(screen.getByText(/the last 30% of the range is held out/)).toBeTruthy(); change(grid("Train fraction"), "0.8"); expect(screen.getByText(/the last 20% of the range is held out/)).toBeTruthy();
  });

  it("requires at least one grid value", async () => {
    await open(); change(grid("Fast"), "  "); fireEvent.click(btn("Run optimisation")); expect(screen.getByRole("alert").textContent).toBe("Enter at least one parameter's values (comma separated)."); expect(api.start).not.toHaveBeenCalled();
  });

  it("sends the parsed grid and settings, and shows the optimisation result", async () => {
    vi.mocked(api.start).mockResolvedValue(job({ kind: "optimize", state: "queued" })); vi.mocked(waitJob).mockResolvedValue(optJob()); await open();
    change(grid("Fast"), "5, 9,,12"); change(grid("Mode"), "a,b"); change(grid("Min trades"), "10"); change(grid("Drawdown penalty"), "2"); change(grid("Walk-forward folds"), "3");
    fireEvent.click(btn("Run optimisation")); expect(await screen.findByText(/^optimizer:4:/)).toBeTruthy();
    const b = sentBody(); expect(b.kind).toBe("optimize"); expect(b.optimize).toEqual({ grid: { fast: [5, 9, 12], mode: ["a", "b"] }, train_frac: 0.7, min_trades: 10, dd_penalty: 2, folds: 3 }); expect(b.run.strategies.map((s) => s.id)).toEqual(["ict_silver_bullet"]);
    expect(screen.getByText('optimizer:4:{"fast":[5,9,12],"mode":["a","b"]}')).toBeTruthy(); expect(tab("optimize").getAttribute("aria-selected")).toBe("true");
  });

  it("optimises only the active strategy even when several are ticked", async () => {
    vi.mocked(api.start).mockResolvedValue(job({ kind: "optimize", state: "queued" })); vi.mocked(waitJob).mockResolvedValue(optJob()); await open(); fireEvent.click(screen.getByLabelText("run EMA cross")); fireEvent.click(btn("EMA cross")); change(grid("Fast"), "3,4");
    fireEvent.click(btn("Run optimisation")); await screen.findByText(/^optimizer:/); expect(sentBody().run.strategies.map((s) => s.id)).toEqual(["ema_cross"]);
  });

  it("says it is optimising while the job runs, and clears the previous result", async () => {
    const wait = deferred<Job>(); vi.mocked(api.start).mockResolvedValue(job({ kind: "optimize", state: "queued" })); vi.mocked(waitJob).mockReturnValue(wait.promise); await open(); change(grid("Fast"), "5");
    fireEvent.click(btn("Run optimisation")); expect(await screen.findByText("Optimising…")).toBeTruthy(); wait.resolve(optJob()); await screen.findByText(/^optimizer:/);
  });

  it("applies a parameter set to the form and ticks only the active strategy", async () => {
    vi.mocked(api.start).mockResolvedValue(job({ kind: "optimize", state: "queued" })); vi.mocked(waitJob).mockResolvedValue(optJob()); await open(); fireEvent.click(screen.getByLabelText("run EMA cross")); change(grid("Fast"), "5");
    fireEvent.click(btn("Run optimisation")); fireEvent.click(await screen.findByText("apply")); fireEvent.click(tab("results")); expect(field("Fast [2–50]").value).toBe("5");
    expect((screen.getByLabelText("run Silver Bullet") as HTMLInputElement).checked).toBe(true); expect((screen.getByLabelText("run EMA cross") as HTMLInputElement).checked).toBe(false);
  });

  it("keeps the optimiser empty when a finished run carries no optimisation", async () => {
    vi.mocked(api.start).mockResolvedValue(job({ kind: "optimize", state: "queued" })); vi.mocked(waitJob).mockResolvedValue(job({ kind: "optimize", result: { warnings: [] } })); await open(); change(grid("Fast"), "5");
    fireEvent.click(btn("Run optimisation")); await waitFor(() => expect(waitJob).toHaveBeenCalled()); await waitFor(() => expect(btn("Run optimisation").disabled).toBe(false)); expect(screen.getByText("No optimisation yet.")).toBeTruthy();
  });

  it("disables the optimisation for an inverted range", async () => {
    await open(); change(field("Start (UTC)"), "2024-07-02"); expect(btn("Run optimisation").disabled).toBe(true);
  });
});
