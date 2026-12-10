// @vitest-environment jsdom
import { act, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../../../test/dom";
import type { Diagnostic } from "../../lib/lab/api";
import { useTheme } from "../../lib/theme";

const h = vi.hoisted(() => {
  const editor = {
    value: "", content: undefined as undefined | (() => void), commands: [] as [number, () => void][],
    getValue: vi.fn(() => editor.value), setValue: vi.fn((v: string) => { editor.value = v; }), updateOptions: vi.fn(), dispose: vi.fn(),
    onDidChangeModelContent: vi.fn((cb: () => void) => { editor.content = cb; }), addCommand: vi.fn((k: number, cb: () => void) => { editor.commands.push([k, cb]); }),
    getModel: vi.fn(() => model),
  };
  const model = { dispose: vi.fn(), getWordUntilPosition: vi.fn(() => ({ startColumn: 3, endColumn: 6 })) };
  return { editor, model, noModel: { on: false }, provider: undefined as undefined | { triggerCharacters: string[]; provideCompletionItems: (m: typeof model, p: { lineNumber: number }) => { suggestions: { label: string; insertText: string; documentation: string; range: unknown; kind: number; insertTextRules: number }[] } } };
});
vi.mock("monaco-editor/esm/vs/editor/editor.api", () => ({
  editor: { create: vi.fn((_host: HTMLElement, opts: { value: string }) => { h.editor.value = opts.value; return h.editor; }), setTheme: vi.fn(), setModelMarkers: vi.fn() },
  languages: { registerCompletionItemProvider: vi.fn((_l: string, p: typeof h.provider) => { h.provider = p; }), CompletionItemKind: { Function: 1 }, CompletionItemInsertTextRule: { InsertAsSnippet: 4 } },
  KeyMod: { CtrlCmd: 2048 }, KeyCode: { Enter: 3, KeyS: 49 }, MarkerSeverity: { Error: 8, Warning: 4 },
}));
vi.mock("monaco-editor/esm/vs/basic-languages/python/python.contribution", () => ({}));
vi.mock("monaco-editor/esm/vs/editor/editor.worker?worker", () => ({ default: class FakeWorker {} }));

const monaco = await import("monaco-editor/esm/vs/editor/editor.api");
const { default: MonacoEditor } = await import("./MonacoEditor");
const diag = (over: Partial<Diagnostic> = {}): Diagnostic => ({ line: 2, col: 3, end_line: 2, end_col: 9, message: "bad", severity: "error", ...over });
const props = (over: Partial<Parameters<typeof MonacoEditor>[0]> = {}) => ({ value: "print(1)", onChange: vi.fn(), diagnostics: [], onRun: vi.fn(), onSave: vi.fn(), ...over });
const markers = () => vi.mocked(monaco.editor.setModelMarkers).mock.calls.at(-1)![2];

beforeEach(() => {
  vi.mocked(monaco.editor.create).mockClear(); vi.mocked(monaco.editor.setTheme).mockClear(); vi.mocked(monaco.editor.setModelMarkers).mockClear();
  h.editor.commands = []; h.editor.value = ""; h.editor.dispose.mockClear(); h.editor.setValue.mockClear(); h.editor.updateOptions.mockClear(); h.model.dispose.mockClear(); h.editor.getModel.mockImplementation(() => h.model);
  useTheme.setState({ mode: "dark" });
});

describe("MonacoEditor", () => {
  // Must run first: registration is a once-per-module side effect.
  it("registers the strategy API completions once, covering the typed word", () => {
    render(<MonacoEditor {...props()} />).unmount(); render(<MonacoEditor {...props()} />); expect(monaco.languages.registerCompletionItemProvider).toHaveBeenCalledTimes(1);
    expect(h.provider!.triggerCharacters).toEqual(["."]); const { suggestions } = h.provider!.provideCompletionItems(h.model, { lineNumber: 7 });
    expect(suggestions.map((s) => s.label)).toEqual(expect.arrayContaining(["ctx.ema(period)", "ctx.buy()", "class Strategy"])); expect(suggestions[0]).toMatchObject({ range: { startLineNumber: 7, endLineNumber: 7, startColumn: 3, endColumn: 6 }, kind: 1, insertTextRules: 4 });
  });

  it("creates an accessible Python editor with the initial value and theme", () => {
    render(<MonacoEditor {...props({ readOnly: true })} />);
    expect(monaco.editor.create).toHaveBeenCalledTimes(1); expect(vi.mocked(monaco.editor.create).mock.calls[0][1]).toMatchObject({ value: "print(1)", language: "python", theme: "vs-dark", ariaLabel: "Strategy script editor", readOnly: true, automaticLayout: true });
    expect(monaco.editor.setTheme).toHaveBeenCalledWith("vs-dark");
  });

  it("follows the app theme in the light and dark editor themes", () => {
    useTheme.setState({ mode: "light" }); render(<MonacoEditor {...props()} />); expect(vi.mocked(monaco.editor.create).mock.calls[0][1]).toMatchObject({ theme: "vs" }); expect(monaco.editor.setTheme).toHaveBeenLastCalledWith("vs");
    act(() => useTheme.setState({ mode: "dark" })); expect(monaco.editor.setTheme).toHaveBeenLastCalledWith("vs-dark");
  });

  it("reports edits, Ctrl/Cmd+Enter as run and Ctrl/Cmd+S as save, using the latest callbacks", () => {
    const a = props(), b = props(), { rerender } = render(<MonacoEditor {...a} />); rerender(<MonacoEditor {...b} />);
    h.editor.value = "x = 1"; h.editor.content!(); expect(b.onChange).toHaveBeenCalledWith("x = 1"); expect(a.onChange).not.toHaveBeenCalled();
    const [[runKey, run], [saveKey, save]] = h.editor.commands; expect(runKey).toBe(2048 | 3); expect(saveKey).toBe(2048 | 49); run(); save(); expect(b.onRun).toHaveBeenCalledTimes(1); expect(b.onSave).toHaveBeenCalledTimes(1); expect(a.onRun).not.toHaveBeenCalled();
  });

  it("pushes a changed value into the editor but not one the editor already has", () => {
    const { rerender } = render(<MonacoEditor {...props({ value: "a" })} />); h.editor.value = "a"; rerender(<MonacoEditor {...props({ value: "a" })} />); expect(h.editor.setValue).not.toHaveBeenCalled();
    rerender(<MonacoEditor {...props({ value: "b" })} />); expect(h.editor.setValue).toHaveBeenCalledWith("b");
  });

  it("updates read-only mode", () => {
    const { rerender } = render(<MonacoEditor {...props({ readOnly: false })} />); rerender(<MonacoEditor {...props({ readOnly: true })} />); expect(h.editor.updateOptions).toHaveBeenLastCalledWith({ readOnly: true });
  });

  it("shows diagnostics as markers, errors and warnings, filling in missing end positions", () => {
    const { rerender } = render(<MonacoEditor {...props()} />); expect(markers()).toEqual([]);
    rerender(<MonacoEditor {...props({ diagnostics: [diag(), diag({ severity: "warning", message: "meh", end_line: 0, end_col: 0 })] })} />);
    expect(vi.mocked(monaco.editor.setModelMarkers).mock.calls.at(-1)![1]).toBe("lab");
    expect(markers()).toEqual([{ startLineNumber: 2, startColumn: 3, endLineNumber: 2, endColumn: 9, message: "bad", severity: 8 }, { startLineNumber: 2, startColumn: 3, endLineNumber: 2, endColumn: 4, message: "meh", severity: 4 }]);
  });

  it("skips markers while the editor has no model", () => {
    h.editor.getModel.mockReturnValue(null as never); render(<MonacoEditor {...props({ diagnostics: [diag()] })} />); expect(monaco.editor.setModelMarkers).not.toHaveBeenCalled();
  });

  it("hands Monaco the base editor worker", () => {
    const env = (self as unknown as { MonacoEnvironment: { getWorker: () => object } }).MonacoEnvironment; expect(env.getWorker().constructor.name).toBe("FakeWorker");
  });

  it("disposes the model and the editor on unmount", () => {
    render(<MonacoEditor {...props()} />).unmount(); expect(h.model.dispose).toHaveBeenCalledTimes(1); expect(h.editor.dispose).toHaveBeenCalledTimes(1);
  });

  it("disposes the editor even when it has no model", () => {
    h.editor.getModel.mockReturnValue(null as never); render(<MonacoEditor {...props()} />).unmount(); expect(h.model.dispose).not.toHaveBeenCalled(); expect(h.editor.dispose).toHaveBeenCalledTimes(1);
  });
});
