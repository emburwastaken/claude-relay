import { useEffect, useRef, useState, type ReactNode } from "react";
import { hasLocalHost, shell } from "./net";
import { useAct } from "./ui";

/** A small menu that closes after a choice, a click elsewhere or Escape. */
export function Menu({ label, children }: { label: string; children: ReactNode }) {
  const r = useRef<HTMLDetailsElement>(null);
  useEffect(() => { const f = (e: Event) => { if (r.current?.open && (e instanceof KeyboardEvent ? e.key === "Escape" : !r.current.contains(e.target as Node))) r.current.open = false; }; addEventListener("pointerdown", f); addEventListener("keydown", f); return () => { removeEventListener("pointerdown", f); removeEventListener("keydown", f); }; }, []);
  return <details className="menu" ref={r}><summary>{label}</summary><div onClick={() => { r.current!.open = false; }}>{children}</div></details>;
}
/** Updates download by themselves. The person only chooses when to restart. */
export function UpdateBar({ busy }: { busy: boolean }) {
  const [v, set] = useState(""), [later, setLater] = useState(""), { act, busy: wait, note } = useAct();
  useEffect(() => { if (!hasLocalHost()) return; const f = () => shell("update").then((r) => set(r.ready ?? ""), () => {}); void f(); const t = setInterval(f, 60000); return () => clearInterval(t); }, []);
  if (!v || v === later) return null;
  return <div className="lost fresh-version" role="status"><span className="grow"><strong>Relay {v} is ready</strong><small>Windows asks once, then Relay opens again.</small></span>{note}<button className="primary" disabled={wait} onClick={() => { if (!busy || confirm("Claude is working in Relay. Restarting stops it. Update anyway?")) void act(() => shell("installUpdate")); }}>Restart to update</button><button onClick={() => setLater(v)}>Later</button></div>;
}
export function CheckUpdates() {
  const { act, busy, note } = useAct(), [t, set] = useState("");
  return hasLocalHost() ? <div className="row"><button disabled={busy} onClick={() => act(async () => { const r = await shell("checkUpdate"); set(r.ready ? `Version ${r.ready} is downloaded and ready.` : "You have the latest version."); })}>{busy ? "Checking" : "Check for updates"}</button><span className="muted" role="status">{t}</span>{note}</div> : null;
}
