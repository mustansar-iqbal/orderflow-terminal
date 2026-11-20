import { useEffect, useMemo, useRef, useState } from "react";
import { subscribe } from "../ws";
import { useStore } from "../store";

const MAX_ROWS = 200;

/** Searchable symbol dropdown (replaces a 500+ option native <select>). Prefix matches rank first. */
export default function SymbolPicker() {
  const symbol = useStore((s) => s.symbol);
  const symbols = useStore((s) => s.symbols);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [hi, setHi] = useState(0);
  const root = useRef<HTMLDivElement>(null);

  const rows = useMemo(() => {
    const t = q.trim().toUpperCase();
    if (!t) return symbols.slice(0, MAX_ROWS);
    const hit = symbols.filter((s) => s.symbol.includes(t));
    return [...hit.filter((s) => s.base.startsWith(t)), ...hit.filter((s) => !s.base.startsWith(t))].slice(0, MAX_ROWS);
  }, [q, symbols]);

  useEffect(() => setHi(0), [q]);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);

  const pick = (s: string) => { setOpen(false); setQ(""); if (s !== symbol) subscribe(s, useStore.getState().interval, 1); };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setHi((h) => Math.min(h + 1, rows.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)); }
    else if (e.key === "Enter" && rows[hi]) pick(rows[hi].symbol);
    else if (e.key === "Escape") setOpen(false);
  };

  return (
    <div ref={root} className="relative">
      <button onClick={() => setOpen((o) => !o)} aria-haspopup="listbox" aria-expanded={open} aria-label="Symbol"
        className="bg-bg border border-line rounded px-3 py-1 w-40 text-sm font-semibold flex justify-between items-center hover:border-accent">
        {symbol}<span className="text-slate-500 text-xs">▾</span>
      </button>
      {open && (
        <div className="absolute z-50 mt-1 w-72 bg-panel border border-line rounded shadow-xl">
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey} placeholder="Search symbol (e.g. SOL)"
            aria-label="Search symbol" className="w-full bg-bg border-b border-line px-3 py-2 text-sm outline-none" />
          <ul role="listbox" className="max-h-80 overflow-y-auto overflow-x-hidden">
            {rows.map((s, i) => (
              <li key={s.symbol} role="option" aria-selected={s.symbol === symbol} onMouseEnter={() => setHi(i)} onClick={() => pick(s.symbol)}
                ref={(el) => { if (el && i === hi) el.scrollIntoView({ block: "nearest" }); }}
                className={`px-3 py-1.5 text-sm cursor-pointer flex justify-between gap-3 ${i === hi ? "bg-line" : ""} ${s.symbol === symbol ? "text-accent" : ""}`}>
                <span className="font-semibold truncate">{s.base}</span><span className="text-slate-500 shrink-0">{s.symbol}</span>
              </li>
            ))}
            {!rows.length && <li className="px-3 py-3 text-sm text-slate-500">No match</li>}
          </ul>
        </div>
      )}
    </div>
  );
}
