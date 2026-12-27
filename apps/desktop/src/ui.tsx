import { useEffect, useRef, useState, type ReactNode } from "react";
export const say = (e: unknown) => (e instanceof Error ? e.message : String(e));
export const size = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(1)} GB`);
export const when = (t: number) => new Date(t).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
export const folder = (p?: string) => p?.split(/[\\/]/).filter(Boolean).pop() ?? "Unknown folder";
export const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
export function Dialog({ title, close, children, wide }: { title: string; close: () => void; children: ReactNode; wide?: boolean }) {
  const r = useRef<HTMLDialogElement>(null);
  useEffect(() => { r.current?.showModal(); }, []);
  return <dialog ref={r} className={wide ? "wide" : ""} onClose={close} aria-label={title}><div className="row head"><h1 className="grow">{title}</h1><button className="ghost" onClick={() => r.current?.close()}>Close</button></div>{children}</dialog>;
}
/** Run an action, show what happened, and block double clicks while it runs. */
export function useAct() {
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null), [busy, setBusy] = useState(false);
  const act = async (f: () => Promise<unknown>, done = "") => { if (busy) return false; setBusy(true); setNote(null); try { await f(); if (done) setNote({ text: done, bad: false }); return true; } catch (e) { setNote({ text: say(e), bad: true }); return false; } finally { setBusy(false); } };
  return { act, busy, setNote, note: note && <p className={note.bad ? "bad" : "muted"} role={note.bad ? "alert" : "status"}>{note.text}</p> };
}
export function saveText(name: string, text: string, type = "application/json") {
  const u = URL.createObjectURL(new Blob([text], { type })), l = document.createElement("a"); l.href = u; l.download = name; document.body.append(l); l.click(); l.remove(); setTimeout(() => URL.revokeObjectURL(u), 10000);
}
export const pick = (accept = "", multiple = false) => new Promise<File[]>((r) => { const i = document.createElement("input"); i.type = "file"; i.accept = accept; i.multiple = multiple; i.onchange = () => r([...(i.files ?? [])]); i.oncancel = () => r([]); i.click(); });
