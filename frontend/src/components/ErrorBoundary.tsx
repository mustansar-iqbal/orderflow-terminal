import { Component, type ReactNode } from "react";
import { useFaults } from "../lib/faults";

interface Props { label: string; children: ReactNode; onError?: (e: Error) => void; fallback?: (e: Error, reset: () => void) => ReactNode }

/** Contains a render/effect crash to its own subtree. Default fallback = message + Reload (re-mounts children; settings/workspace live in stores/localStorage and are untouched). */
export default class ErrorBoundary extends Component<Props, { err: Error | null }> {
  state = { err: null as Error | null };
  static getDerivedStateFromError(err: Error) { return { err }; }
  componentDidCatch(err: Error, info: { componentStack?: string | null }) {
    console.error(`[${this.props.label}] crashed`, err, info.componentStack);
    this.props.onError?.(err);
  }
  reset = () => this.setState({ err: null });
  render() {
    const { err } = this.state;
    if (!err) return this.props.children;
    if (this.props.fallback) return this.props.fallback(err, this.reset);
    return (
      <div role="alert" className="h-full w-full flex flex-col items-center justify-center gap-2 text-sm text-slate-300 p-4 text-center">
        <b className="text-down">{this.props.label} crashed</b>
        <span className="text-xs text-slate-500 max-w-md break-words">{err.message}</span>
        <button className="px-3 h-7 rounded border border-line hover:text-strong" onClick={this.reset}>Reload {this.props.label}</button>
      </div>
    );
  }
}

/** Dismissible banner for faults caught by the global handlers. */
export function FaultBanner() {
  const { list, dismiss } = useFaults();
  if (!list.length) return null;
  return (
    <div className="fixed top-10 right-4 z-[70] space-y-1 max-w-sm">
      {list.map((f) => (
        <div key={f.id} role="alert" className="bg-panel border border-down text-xs text-slate-200 rounded px-3 py-1.5 shadow-xl flex gap-2">
          <span className="break-words min-w-0">{f.msg}</span><button className="ml-auto text-slate-400 hover:text-strong" onClick={() => dismiss(f.id)} aria-label="Dismiss">✕</button>
        </div>))}
    </div>
  );
}
