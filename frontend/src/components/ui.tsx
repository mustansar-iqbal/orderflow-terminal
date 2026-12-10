import type { ReactNode } from "react";

/** Small presentational primitives shared by the unified pages. */
export const Card = ({ title, right, children, className = "" }: { title: string; right?: ReactNode; children: ReactNode; className?: string }) => (
  <section className={`bg-panel border border-line rounded min-w-0 ${className}`}>
    <div className="flex items-center justify-between gap-2 px-3 h-8 border-b border-line text-slate-300 font-semibold text-xs uppercase tracking-wide"><span>{title}</span>{right}</div>
    <div className="p-3">{children}</div>
  </section>
);

const TONE = { ok: "bg-up/90 text-black", warn: "bg-amber-500 text-black", bad: "bg-down text-white", info: "bg-sky-600 text-white", mute: "bg-slate-600 text-strong" } as const;
export type Tone = keyof typeof TONE;
export const Badge = ({ tone = "mute", children, title }: { tone?: Tone; children: ReactNode; title?: string }) => (
  <span title={title} className={`inline-block px-2 py-0.5 rounded text-[11px] font-bold ${TONE[tone]}`}>{children}</span>
);

export const Stat = ({ label, value, sub, tone, title }: { label: string; value: ReactNode; sub?: ReactNode; tone?: string; title?: string }) => (
  <div title={title} className="min-w-0"><div className="text-[10px] uppercase text-slate-500">{label}</div><div className={`mono text-base ${tone ?? "text-slate-100"} truncate`}>{value}</div>{sub && <div className="text-[11px] text-slate-400">{sub}</div>}</div>
);

export const Empty = ({ children }: { children: ReactNode }) => <div role="status" className="p-4 text-slate-400 border border-dashed border-line rounded">{children}</div>;
export const Notice = ({ tone = "warn", children }: { tone?: "warn" | "bad" | "info"; children: ReactNode }) => (
  <div role={tone === "bad" ? "alert" : "status"} className={`px-3 py-2 rounded border text-xs ${tone === "bad" ? "border-down text-down" : tone === "info" ? "border-sky-500 text-sky-300" : "border-amber-500 text-amber-300"}`}>{children}</div>
);

export const Page = ({ title, subtitle, actions, children }: { title: string; subtitle?: ReactNode; actions?: ReactNode; children: ReactNode }) => (
  <div className="h-full overflow-auto"><div className="p-3 md:p-4 flex flex-col gap-3 max-w-[1500px] mx-auto">
    <div className="flex flex-wrap items-end justify-between gap-2"><div><h1 className="text-lg font-semibold text-slate-100">{title}</h1>{subtitle && <p className="text-xs text-slate-400">{subtitle}</p>}</div>{actions}</div>
    {children}
  </div></div>
);

export const btn = "px-3 h-8 rounded border border-line text-slate-300 hover:text-strong hover:bg-line/40 disabled:opacity-40 disabled:cursor-not-allowed text-xs";
export const btnPrimary = "px-4 h-9 rounded bg-accent text-black font-semibold hover:brightness-110 disabled:opacity-40 disabled:cursor-not-allowed text-sm";

export const num = (v: number | null | undefined, d = 2): string => (v === null || v === undefined || !Number.isFinite(v) ? "—" : v.toFixed(d));
export const utc = (s: string | number | null | undefined): string => { if (s === null || s === undefined) return "—"; const d = new Date(s); return Number.isNaN(+d) ? "—" : d.toISOString().replace("T", " ").slice(0, 19) + "Z"; };
export const money = (x: number): string => (x >= 1e9 ? `${(x / 1e9).toFixed(2)}B` : x >= 1e6 ? `${(x / 1e6).toFixed(2)}M` : x >= 1e3 ? `${(x / 1e3).toFixed(1)}K` : x.toFixed(0));
