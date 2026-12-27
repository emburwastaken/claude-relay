import { useCallback, useEffect, useState } from "react";
import type { Device, Live } from "./net";
import { Invite } from "./Setup";
import { Dialog, say, useAct, when } from "./ui";

export const caps: [string, string][] = [
  ["chats.read", "Read and search shared chats"], ["discuss", "Join the discussion"], ["collab", "Write in shared drafts and show their cursor"], ["chats.organize", "Rename, pin and archive chats in Relay"],
  ["agent.approve", "Allow or deny Claude's actions"], ["agent.stop", "Stop Claude"], ["files.read", "Open files in shared folders"], ["files.write", "Edit files"], ["files.manage", "Upload, rename and delete files"],
  ["files.download", "Download files and chats"], ["dev.build", "Run the builds you set up"], ["dev.git", "Commit changes"],
];
const all = caps.map((c) => c[0]);
export const roles: Record<string, string[]> = {
  "Trusted co-owner": all, Contributor: ["chats.read", "discuss", "collab", "files.read", "files.write", "files.manage", "files.download"], Viewer: ["chats.read", "discuss", "files.read", "files.download"],
};
const roleOf = (c: string[]) => Object.entries(roles).find(([, r]) => r.length === c.length && r.every((x) => c.includes(x)))?.[0] ?? "Custom";

function Access({ d, save, cancel }: { d: Device; save: (caps: string[]) => void; cancel?: () => void }) {
  const [on, set] = useState<string[]>(d.status === "pending" ? all : d.caps), role = roleOf(on);
  return <div className="access"><label>Role<select value={role} onChange={(e) => { if (roles[e.target.value]) set(roles[e.target.value]); }}>{Object.keys(roles).map((r) => <option key={r}>{r}</option>)}{role === "Custom" && <option>Custom</option>}</select></label>
    <details><summary>Choose exactly what they can do</summary>{caps.map(([k, t]) => <label key={k} className="opt"><input type="checkbox" checked={on.includes(k)} onChange={() => set(on.includes(k) ? on.filter((x) => x !== k) : [...on, k])} /><span>{t}</span></label>)}</details>
    {(on.includes("agent.approve") || on.includes("dev.build") || on.includes("files.write")) && <p className="muted">This role can lead to commands running on this PC, through an approval, a build or an edited project file.</p>}
    <div className="row"><button className="primary" onClick={() => save(on)}>{d.status === "pending" ? "Numbers match, give access" : "Save access"}</button>{cancel && <button onClick={cancel}>Cancel</button>}</div></div>;
}
export function PeopleList({ live }: { live: Live }) {
  const [list, setList] = useState<Device[]>([]), [edit, setEdit] = useState(""), [old, setOld] = useState(false), { act, note, setNote } = useAct();
  const load = useCallback(() => live.api<Device[]>("GET", "/api/devices").then(setList, (e) => setNote({ text: say(e), bad: true })), [live]);
  useEffect(() => { void load(); }, [load, live, live.policy, live.events.length, live.status]);
  const set = (id: string, action: string, c?: string[]) => act(() => live.api("POST", `/api/devices/${id}`, { action, caps: c })).then(() => { setEdit(""); void load(); });
  const gone = list.filter((d) => d.status === "revoked");
  return <><Invite live={live} />{note}
    <ul className="people">{list.filter((d) => d.status === "active").map((d) => <li key={d.id} style={{ borderColor: d.color }}><div className="grow"><strong>{d.name}</strong><small>{d.role === "host" ? "Host, this PC" : d.caps.includes("chats.show") ? "Shows you their Claude. No access to this PC" : d.status === "active" ? roleOf(d.caps) : "Wants to join. Ask them to read you their number. It should be:"}</small></div>
      {d.role !== "host" && <>{d.status === "active" && !d.caps.includes("chats.show") && <button onClick={() => setEdit(edit === d.id ? "" : d.id)}>Change access</button>}<button onClick={() => { if (d.status === "pending" || confirm(`Remove ${d.name}? They're disconnected at once and need a new invitation to return.`)) void set(d.id, "revoke"); }}>{d.status === "pending" ? "Reject" : "Remove"}</button></>}
      {(d.status === "pending" || edit === d.id) && <Access d={d} save={(c) => set(d.id, "approve", c)} cancel={edit === d.id ? () => setEdit("") : undefined} />}</li>)}</ul>
    {gone.length > 0 && <button className="ghost" aria-expanded={old} onClick={() => setOld(!old)}>{old ? "Hide" : "Show"} removed devices ({gone.length})</button>}{old && gone.map((d) => <p key={d.id} className="muted">{d.name}, joined {when((d as any).created)}</p>)}</>;
}
export const People = ({ live, close }: { live: Live; close: () => void }) => <Dialog title="People" close={close}><PeopleList live={live} /></Dialog>;
