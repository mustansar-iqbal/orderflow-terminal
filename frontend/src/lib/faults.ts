import { create } from "zustand";

/** Visible record of uncaught errors. Nothing is swallowed: every fault is also logged to the console with its stack. */
interface Fault { id: number; msg: string }
export const useFaults = create<{ list: Fault[]; push: (msg: string) => void; dismiss: (id: number) => void }>((set, get) => ({
  list: [],
  push: (msg) => { if (get().list.some((f) => f.msg === msg)) return; set((s) => ({ list: [...s.list.slice(-3), { id: Date.now() + Math.random(), msg }] })); },
  dismiss: (id) => set((s) => ({ list: s.list.filter((f) => f.id !== id) })),
}));

/** Last-resort listeners: surface errors that no boundary can catch (event handlers, timers, promises). Returns an uninstall function. */
export function installGlobalHandlers(): () => void {
  const onError = (e: ErrorEvent) => { console.error("uncaught error", e.error ?? e.message); useFaults.getState().push(e.message || "Unexpected error"); };
  const onRej = (e: PromiseRejectionEvent) => { console.error("unhandled rejection", e.reason); useFaults.getState().push(`Unhandled promise rejection: ${e.reason instanceof Error ? e.reason.message : String(e.reason)}`); };
  window.addEventListener("error", onError); window.addEventListener("unhandledrejection", onRej);
  return () => { window.removeEventListener("error", onError); window.removeEventListener("unhandledrejection", onRej); };
}
