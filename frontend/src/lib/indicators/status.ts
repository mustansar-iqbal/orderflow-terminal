import { create } from "zustand";

/** Per-instance health, kept outside the chart components so the legend/modal can show it and offer Retry. `nonce` re-mounts/re-runs an instance. */
interface Status {
  err: Record<string, string>; note: Record<string, string>; nonce: Record<string, number>; val: Record<string, string>;
  setVal: (uid: string, v: string) => void;
  setErr: (uid: string, msg: string | null) => void; setNote: (uid: string, msg: string | null) => void; retry: (uid: string) => void;
}
const put = (m: Record<string, string>, uid: string, msg: string | null) => {
  if ((m[uid] ?? null) === msg) return m; // no-op writes must not re-render subscribers (guards against effect loops)
  const n = { ...m }; if (msg === null) delete n[uid]; else n[uid] = msg; return n;
};

export const useIndStatus = create<Status>((set) => ({
  err: {}, note: {}, nonce: {}, val: {},
  setVal: (uid, v) => set((s) => { const val = put(s.val, uid, v); return val === s.val ? s : { val }; }),
  setErr: (uid, msg) => set((s) => { const err = put(s.err, uid, msg); return err === s.err ? s : { err }; }),
  setNote: (uid, msg) => set((s) => { const note = put(s.note, uid, msg); return note === s.note ? s : { note }; }),
  retry: (uid) => set((s) => ({ err: put(s.err, uid, null), nonce: { ...s.nonce, [uid]: (s.nonce[uid] ?? 0) + 1 } })),
}));
