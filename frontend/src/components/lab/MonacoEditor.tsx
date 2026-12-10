import * as monaco from "monaco-editor/esm/vs/editor/editor.api";
import "monaco-editor/esm/vs/basic-languages/python/python.contribution";
import { useTheme, type Mode } from "../../lib/theme";
import EditorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker";
import { useEffect, useRef } from "react";
import type { Diagnostic } from "../../lib/lab/api";

// Python has no language worker (only the base editor worker is needed); everything else is a Monaco built-in.
(self as unknown as { MonacoEnvironment: monaco.Environment }).MonacoEnvironment = { getWorker: () => new EditorWorker() };

/** Completion items for the script-facing API (docs mirror backend/app/lab/sdk.py). Registered once. */
const API: [string, string, string][] = [
  ["ctx.sma(period)", "ctx.sma(${1:20})", "Simple moving average of closed bars; None while warming up. shift=n looks n bars back"], ["ctx.ema(period)", "ctx.ema(${1:20})", "Exponential moving average; None while warming up"],
  ["ctx.rsi(period)", "ctx.rsi(${1:14})", "Relative strength index (0-100)"], ["ctx.atr(period)", "ctx.atr(${1:14})", "Average true range"],
  ["ctx.macd()", "ctx.macd(${1:12}, ${2:26}, ${3:9})", "-> (macd, signal, histogram) or None"], ["ctx.bollinger_bands()", "ctx.bollinger_bands(${1:20}, ${2:2.0})", "-> (middle, upper, lower) or None"],
  ["ctx.highest(period)", "ctx.highest(${1:20})", "Highest high of the last N closed bars"], ["ctx.lowest(period)", "ctx.lowest(${1:20})", "Lowest low of the last N closed bars"],
  ["ctx.buy()", "ctx.buy(stop=${1:price}, take_profit=${2:price})", "Open a LONG: market at next open, or limit=price (expire_bars). Sizing: qty / risk_pct / pct_equity"],
  ["ctx.sell()", "ctx.sell(stop=${1:price}, take_profit=${2:price})", "Open a SHORT (same arguments as buy)"],
  ["ctx.close_position()", "ctx.close_position()", "Exit at the next open; side='long'|'short' limits it"],
  ["ctx.stop_loss(price)", "ctx.stop_loss(${1:price})", "Move the open position's stop (or default stop for this bar's entries)"], ["ctx.take_profit(price)", "ctx.take_profit(${1:price})", "Move/set the take-profit"],
  ["ctx.position", "ctx.position", "Open position or None"], ["ctx.equity", "ctx.equity", "Account equity"],
  ["ctx.balance", "ctx.balance", "Realised balance"], ["ctx.current_bar", "ctx.current_bar", "Just-closed bar (open/high/low/close/volume)"], ["ctx.history", "ctx.history", "Read-only closed bars; no future access"],
  ["class Strategy", "class ${1:MyStrategy}(Strategy):\n    params = {}\n\n    def initialize(self, ctx):\n        pass\n\n    def on_bar(self, ctx):\n        $0\n", "Strategy skeleton"],
];
let registered = false;
const register = () => {
  if (registered) return; registered = true;
  monaco.languages.registerCompletionItemProvider("python", {
    triggerCharacters: ["."],
    provideCompletionItems: (model, pos) => {
      const w = model.getWordUntilPosition(pos), range = { startLineNumber: pos.lineNumber, endLineNumber: pos.lineNumber, startColumn: w.startColumn, endColumn: w.endColumn };
      return { suggestions: API.map(([label, insertText, documentation]) => ({ label, insertText, documentation, range, kind: monaco.languages.CompletionItemKind.Function, insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet })) };
    },
  });
};

const monacoTheme = (m: Mode) => (m === "light" ? "vs" : "vs-dark");
interface Props { value: string; onChange: (v: string) => void; diagnostics: Diagnostic[]; onRun: () => void; onSave: () => void; readOnly?: boolean }

export default function MonacoEditor({ value, onChange, diagnostics, onRun, onSave, readOnly }: Props) {
  const host = useRef<HTMLDivElement>(null), ed = useRef<monaco.editor.IStandaloneCodeEditor | null>(null), cb = useRef({ onChange, onRun, onSave });
  cb.current = { onChange, onRun, onSave };
  const mode = useTheme((s) => s.mode);
  useEffect(() => { monaco.editor.setTheme(monacoTheme(mode)); }, [mode]); // editor themes are global to monaco
  useEffect(() => {
    register();
    const e = monaco.editor.create(host.current!, { value, language: "python", theme: monacoTheme(useTheme.getState().mode), automaticLayout: true, minimap: { enabled: false }, lineNumbers: "on", fontSize: 13, tabSize: 4, insertSpaces: true, scrollBeyondLastLine: false, ariaLabel: "Strategy script editor", readOnly });
    e.onDidChangeModelContent(() => cb.current.onChange(e.getValue()));
    e.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => cb.current.onRun());
    e.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => cb.current.onSave());
    ed.current = e;
    return () => { e.getModel()?.dispose(); e.dispose(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- created once; value/readOnly synced below
  }, []);
  useEffect(() => { const e = ed.current; if (e && e.getValue() !== value) e.setValue(value); }, [value]);
  useEffect(() => { ed.current?.updateOptions({ readOnly }); }, [readOnly]);
  useEffect(() => {
    const m = ed.current?.getModel(); if (!m) return;
    monaco.editor.setModelMarkers(m, "lab", diagnostics.map((d) => ({ startLineNumber: d.line, startColumn: d.col, endLineNumber: d.end_line || d.line, endColumn: d.end_col || d.col + 1, message: d.message, severity: d.severity === "error" ? monaco.MarkerSeverity.Error : monaco.MarkerSeverity.Warning })));
  }, [diagnostics]);
  return <div ref={host} className="h-full min-h-[360px] border border-line rounded overflow-hidden" />;
}
