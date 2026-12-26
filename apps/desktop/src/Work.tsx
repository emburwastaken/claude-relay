import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EditorView } from "@codemirror/view";
import { EditorState } from "@codemirror/state";
import { basicSetup } from "codemirror";
import * as Y from "yjs";
import { yCollab } from "y-codemirror.next";
import { ApiError, type Artifact, type Live } from "./net";
import { pick, plural, say, size, useAct, when } from "./ui";
import { Creature } from "./Presence";
import { useUi } from "./prefs";

type Root = { id: string; name: string; path?: string };
export function useRoots(live: Live) {
  const [roots, set] = useState<Root[]>([]);
  useEffect(() => { if (live.status === "online" && live.can("files.read")) live.api<Root[]>("GET", "/api/roots").then(set, () => {}); }, [live, live.status, live.policy]);
  return roots;
}
const q = encodeURIComponent;
type Open = { kind: string; doc?: string; canWrite?: boolean; private?: boolean; size?: number };
type DocState = { dirty: boolean; conflict: boolean; disk: string };

function Editor({ live, doc, path, write, hidden }: { live: Live; doc: string; path: string; write: boolean; hidden: boolean }) {
  const el = useRef<HTMLDivElement>(null), d = live.draft(doc);
  useEffect(() => {
    if (!d.ready) return;
    const undo = new Y.UndoManager(d.text);
    const ed = new EditorView({ parent: el.current!, state: EditorState.create({ doc: d.text.toString(), extensions: [basicSetup, EditorState.readOnly.of(!write), EditorView.contentAttributes.of({ "aria-label": path }), yCollab(d.text, d.aware, { undoManager: undo })] }) });
    live.announce({ view: hidden ? "a private file" : path.split("/").pop(), doc });
    return () => { d.aware.setLocalStateField("cursor", null); ed.destroy(); undo.destroy(); };
  }, [live, doc, d.ready, write]);
  return <div className="code" ref={el}>{!d.ready && <p className="muted">Opening file</p>}</div>;
}

function FileView({ live, root, path, close }: { live: Live; root: string; path: string; close: () => void }) {
  const [f, setF] = useState<Open | null>(null), [st, setSt] = useState<DocState | null>(null), [diff, setDiff] = useState<string | null>(null), { act, busy, note, setNote } = useAct();
  useEffect(() => { let on = true; live.api<Open & DocState>("POST", "/api/filedoc", { root, path }).then((r) => { if (on) { setF(r); setSt(r); } }, (e) => on && setNote({ text: say(e), bad: true })); return () => { on = false; }; }, [live, root, path]);
  const doc = f?.doc, saved = doc ? live.saved[doc]?.at : 0;
  const check = useCallback(() => { if (doc) live.api<DocState>("GET", `/api/filedoc?doc=${doc}`).then(setSt, () => {}); }, [live, doc]);
  useEffect(() => {
    if (!doc) return; check();
    const t = setInterval(() => { if (!document.hidden && live.status === "online") check(); }, 4000), y = live.draft(doc).doc; let later = 0;
    const up = () => { clearTimeout(later); later = window.setTimeout(check, 500); }; y.on("update", up);
    return () => { clearInterval(t); clearTimeout(later); y.off("update", up); };
  }, [check, doc, saved]);
  const save = (resolve = "") => act(async () => { await live.api("POST", "/api/filedoc/save", { doc, resolve, disk: st?.disk ?? "" }); check(); }, resolve === "disk" ? "Loaded the version on disk" : "Saved").then(check);
  const get = () => act(async () => { await live.download(await live.api<Artifact>("POST", "/api/publish", { root, path })); }, "Download started");
  return <><h2 className="path">{path}</h2>
    <div className="row"><button onClick={close}>Back</button>{f?.canWrite && <button className="primary" disabled={busy || !st?.dirty || st.conflict || live.status !== "online"} onClick={() => save()}>Save</button>}
      {live.can("files.download") && <button disabled={busy} onClick={get}>Download</button>}
      {f?.kind === "text" && <button aria-pressed={diff !== null} onClick={() => diff !== null ? setDiff(null) : act(async () => { const r = await live.api("GET", `/api/git/diff?root=${root}&path=${q(path)}`); setDiff(r.diff || "No changes since the last commit."); })}>Changes</button>}</div>
    {st?.conflict && <div className="ask" role="alert"><h2>This file changed on disk</h2><p>Someone or something outside Relay saved it while there were unsaved edits here.</p><div className="row"><button onClick={() => { if (confirm("Replace everyone's unsaved edits with the version on disk?")) void save("disk"); }}>Load version on disk</button><button onClick={() => { if (confirm("Save these edits over the version on disk?")) void save("ours"); }}>Keep our edits</button></div></div>}
    {note}{f?.kind === "text" && <p className="muted">{st?.dirty ? "Unsaved edits, shared as you type" : live.saved[doc!] ? `Saved by ${live.saved[doc!].by}` : "Matches the file on disk"}{f.canWrite ? "" : ". You can read this file but not change it"}</p>}
    {diff !== null ? <Diff text={diff} /> : f?.kind === "text" ? <Editor live={live} doc={doc!} path={path} write={!!f.canWrite} hidden={!!f.private} />
      : f && <p className="muted">{f.kind === "binary" ? "This isn't a text file" : f.kind === "mixed" ? "This file mixes line-ending styles, so editing it here could change lines nobody touched" : "This file is too large to edit here"} ({size(f.size ?? 0)}). Download it instead.</p>}</>;
}
export const Diff = ({ text }: { text: string }) => <pre className="diff">{text.split("\n").slice(0, 5000).map((l, i) => <span key={i} className={l.startsWith("+") && !l.startsWith("+++") ? "add" : l.startsWith("-") && !l.startsWith("---") ? "del" : l.startsWith("@@") ? "hunk" : ""}>{l + "\n"}</span>)}</pre>;

export function Files({ live, target }: { live: Live; target: { root: string; path: string; n: number } | null }) {
  const roots = useRoots(live), [root, setRoot] = useState(target?.root ?? ""), [path, setPath] = useState(""), [file, setFile] = useState(target?.path ?? ""), [mode, setMode] = useState<"files" | "changes">("files");
  const [list, setList] = useState<{ entries: { name: string; dir: boolean; size: number }[]; truncated: boolean } | null>(null), [up, setUp] = useState<{ name: string; f: number; stop: AbortController } | null>(null), [over, setOver] = useState(false), { act, busy, note, setNote } = useAct();
  useEffect(() => { if (target) { setRoot(target.root); setFile(target.path); } }, [target?.n]);
  useEffect(() => { if (!root && roots[0]) setRoot(roots[0].id); }, [roots, root]);
  const load = useCallback(() => { if (root && live.status === "online") live.api("GET", `/api/files?root=${root}&path=${q(path)}`).then(setList, (e) => setNote({ text: say(e), bad: true })); }, [live, live.status, root, path]);
  useEffect(load, [load, live.filesRev]);
  if (file) return <FileView key={root + file} live={live} root={root} path={file} close={() => { setFile(""); load(); }} />;
  const at = (n: string) => (path ? `${path}/${n}` : n), manage = live.can("files.manage");
  const op = (op: string, p: string, to = "", done = "") => act(() => live.api("POST", "/api/fileop", { op, root, path: p, to }), done).then(load);
  const send = (files: File[]) => act(async () => {
    for (const f of files) {
      const stop = new AbortController(), go = (replace: boolean) => live.upload(`/api/upload?root=${root}&path=${q(at(f.name))}${replace ? "&replace=true" : ""}`, f, (x) => setUp({ name: f.name, f: x, stop }), stop.signal);
      try { setUp({ name: f.name, f: 0, stop }); await go(false).catch((e) => { if (e instanceof ApiError && e.status === 409 && confirm(`${f.name} already exists. Replace it? The old version goes to the host's Recycle Bin.`)) return go(true); throw e; }); } finally { setUp(null); }
    }
  }, `${plural(files.length, "file")} uploaded`).then(load);
  return <><h2>Files</h2>{roots.length ? <label>Folder<select value={root} onChange={(e) => { setRoot(e.target.value); setPath(""); }}>{roots.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label> : <p className="muted">No folders are shared yet. The host adds them in Settings.</p>}
    {root && <div className="row seg"><button aria-pressed={mode === "files"} onClick={() => setMode("files")}>Browse</button><button aria-pressed={mode === "changes"} onClick={() => setMode("changes")}>Git changes</button></div>}
    {root && mode === "changes" ? <Changes live={live} root={root} open={setFile} /> : root && <>
      <div className="row">{manage && <><button disabled={busy} onClick={async () => { const f = await pick("", true); if (f.length) void send(f); }}>Upload</button>
        <button disabled={busy} onClick={() => { const n = prompt("Name the new folder"); if (n) void op("mkdir", at(n)); }}>New folder</button></>}
        {live.can("files.write") && <button disabled={busy} onClick={() => { const n = prompt("Name the new file"); if (n) void act(async () => { await live.api("PUT", "/api/file", { root, path: at(n), text: "", base: null }); setFile(at(n)); }); }}>New file</button>}
        {live.can("files.download") && <button disabled={busy} title="Leaves out secrets, dependency folders and build folders" onClick={() => act(async () => { await live.download(await live.api<Artifact>("POST", "/api/archive", { root, path })); }, "Download started")}>Download as zip</button>}</div>
      {up && <div className="row"><progress value={up.f} aria-label={`Uploading ${up.name}`} /><span className="grow">{up.name}</span><button onClick={() => up.stop.abort()}>Cancel</button></div>}{note}
      <div className={over ? "scroll files over" : "scroll files"} onDragOver={(e) => { if (manage) { e.preventDefault(); setOver(true); } }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); if (manage && e.dataTransfer.files.length) void send([...e.dataTransfer.files]); }}>
        {path && <button className="ghost" onClick={() => setPath(path.split("/").slice(0, -1).join("/"))}>Up from {path}</button>}
        {list?.entries.map((e) => { const p = at(e.name); return <div key={e.name} className="row"><button className="grow" onClick={() => (e.dir ? setPath(p) : setFile(p))}>{e.dir ? `${e.name}/` : e.name}</button>{!e.dir && <small>{size(e.size)}</small>}
          {manage && <select className="more" aria-label={`Actions for ${e.name}`} value="" disabled={busy} onChange={(x) => { const v = x.target.value; if (v === "rename") { const t = prompt("New name or path inside this folder", p); if (t && t !== p) void op("rename", p, t); } if (v === "delete" && confirm(`Move ${e.name} to the host's Recycle Bin?`)) void op("delete", p, "", "Moved to the host's Recycle Bin"); }}><option value="">•••</option><option value="rename">Rename or move</option><option value="delete">Delete</option></select>}</div>; })}
        {list && !list.entries.length && <p className="muted">This folder is empty.{manage ? " Drop files here to upload them." : ""}</p>}{list?.truncated && <p className="muted">Showing the first 5,000 items.</p>}</div></>}</>;
}

function Changes({ live, root, open }: { live: Live; root: string; open: (p: string) => void }) {
  const [g, setG] = useState<{ repo: boolean; branch?: string; changes?: { status: string; path: string }[] } | null>(null), [on, setOn] = useState<Set<string>>(new Set()), [msg, setMsg] = useState(""), { act, busy, note } = useAct();
  const load = useCallback(() => act(async () => { setG(await live.api("GET", `/api/git?root=${root}`)); }), [live, root]);
  useEffect(() => { void load(); }, [root, live.filesRev]);
  if (!g) return note ?? <p className="muted">Checking Git</p>;
  if (!g.repo) return <p className="muted">This folder isn't a Git repository.</p>;
  const word: Record<string, string> = { M: "Changed", A: "Added", D: "Deleted", "??": "New", AM: "Added", MM: "Changed" };
  return <><p className="muted">On branch {g.branch || "(none)"}. {g.changes!.length ? plural(g.changes!.length, "changed file") : "Nothing has changed"} since the last commit.</p>
    <div className="scroll files">{g.changes!.map((c) => <div key={c.path} className="row">{live.can("dev.git") && <input type="checkbox" aria-label={`Include ${c.path}`} checked={on.has(c.path)} onChange={() => { const s = new Set(on); s.delete(c.path) || s.add(c.path); setOn(s); }} />}<button className="grow" disabled={c.status === "D"} onClick={() => open(c.path)}>{c.path}</button><small>{word[c.status] ?? c.status}</small></div>)}</div>{note}
    {live.can("dev.git") && g.changes!.length > 0 && <form onSubmit={(e) => { e.preventDefault(); void act(async () => { const r = await live.api("POST", "/api/git/commit", { root, paths: [...on].filter((p) => g.changes!.some((c) => c.path === p)), message: msg }); setMsg(""); setOn(new Set()); setG(await live.api("GET", `/api/git?root=${root}`)); return r; }, "Committed"); }}><label>Commit message<input value={msg} onChange={(e) => setMsg(e.target.value)} /></label><button className="primary" disabled={busy || !on.size || !msg.trim()}>Commit {plural(on.size, "file")}</button></form>}</>;
}

// --- builds and downloads ----------------------------------------------------------------------
type Cfg = { id: string; name: string; command: string; outputs: string; folder: string };
type Build = { id: string; config: string; name: string; state: string; started: number; ended: number | null; by: string; revision: string; outputs: Artifact[]; note: string };
const stateWord: Record<string, string> = { running: "Building", succeeded: "Succeeded", failed: "Failed", cancelled: "Cancelled", interrupted: "Interrupted", "no output": "No new output" };
export function Builds({ live }: { live: Live }) {
  const [d, setD] = useState<{ configs: Cfg[]; builds: Build[] } | null>(null), [add, setAdd] = useState(false), { act, busy, note, setNote } = useAct(), host = live.me?.role === "host";
  const mark = live.events.filter((e) => e.kind === "build").length;
  useEffect(() => { if (live.status === "online") live.api("GET", "/api/builds").then(setD, (e) => setNote({ text: say(e), bad: true })); }, [live, live.status, mark, live.policy]);
  return <><h2>Builds</h2><p className="muted">Files appear only when a build writes them itself. A failed build never replaces an earlier result.</p>{note}
    <div className="scroll">{d?.configs.map((c) => { const run = d.builds.find((b) => b.config === c.id && b.state === "running"), good = d.builds.find((b) => b.config === c.id && b.state === "succeeded"); return <div key={c.id} className="art"><strong>{c.name}</strong><small>{c.folder}</small><code>{c.command}</code>
        <div className="row">{run ? <button disabled={busy} onClick={() => act(() => live.api("POST", `/api/builds/${run.id}/cancel`))}>Stop build</button> : <button className="primary" disabled={busy} onClick={() => act(() => live.api("POST", `/api/builds/${c.id}/start`))}>Build</button>}
          {good?.outputs[0] && live.can("files.download") && <button onClick={() => act(() => live.download(good.outputs[0]), "Download started")}>Download latest</button>}{host && <button className="ghost" onClick={() => { if (confirm(`Remove ${c.name}? Files it already produced stay in Downloads.`)) void act(() => live.api("POST", `/api/builds/${c.id}/remove`)); }}>Remove</button>}</div></div>; })}
      {d && !d.configs.length && !add && <p className="muted">{host ? "Add the command that builds your project, and which files it produces." : "The host hasn't added any builds yet."}</p>}
      {host && (add ? <AddBuild live={live} done={() => setAdd(false)} /> : <button onClick={() => setAdd(true)}>Add a build</button>)}
      {!!d?.builds.length && <h3>History</h3>}{d?.builds.map((b) => <BuildRow key={b.id} live={live} b={b} />)}</div></>;
}
function BuildRow({ live, b }: { live: Live; b: Build }) {
  const [open, setOpen] = useState(b.state === "running"), [old, setOld] = useState(""), { act, note } = useAct(), pre = useRef<HTMLPreElement>(null), text = b.state === "running" ? live.logs[b.id] ?? old : old;
  useEffect(() => { if (open) live.api("GET", `/api/builds/${b.id}/log`).then((r) => setOld(r.text), () => {}); }, [open, b.state]);
  useEffect(() => { if (pre.current) pre.current.scrollTop = 1e9; }, [text]);
  return <div className="art"><span><strong className={b.state === "failed" ? "bad" : ""}>{stateWord[b.state] ?? b.state}</strong> {b.name}</span><small>{b.by}, {when(b.started)}{b.ended && b.state !== "interrupted" ? `, took ${Math.max(1, Math.round((b.ended - b.started) / 1000))} s` : ""}{b.revision ? `, ${b.revision}` : ""}</small>{b.note && <small>{b.note}</small>}
    {live.can("files.download") && b.outputs.map((a) => <button key={a.id} onClick={() => act(() => live.download(a), "Download started")}>{a.name}, {size(a.size)}</button>)}
    <div className="row"><button className="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Hide log" : "Show log"}</button>{open && live.can("files.download") && b.state !== "running" && <button className="ghost" onClick={() => act(async () => live.download(await live.api("POST", `/api/builds/${b.id}/log`)))}>Download log</button>}</div>{open && <pre className="log" ref={pre} tabIndex={0}>{text || "No output yet"}</pre>}{note}</div>;
}
function AddBuild({ live, done }: { live: Live; done: () => void }) {
  const roots = useRoots(live), [f, set] = useState({ root: "", name: "", command: "", outputs: "" }), [hint, setHint] = useState<Omit<typeof f, "root">[]>([]), { act, busy, note } = useAct(), root = f.root || roots[0]?.id || "";
  useEffect(() => { if (root) live.api("GET", `/api/builds/suggest?root=${root}`).then(setHint, () => {}); }, [live, root]);
  return <form className="art" onSubmit={(e) => { e.preventDefault(); void act(() => live.api("POST", "/api/builds", { ...f, root })).then((ok) => ok && done()); }}><strong>Add a build</strong>
    <label>Folder<select value={root} onChange={(e) => set({ ...f, root: e.target.value })}>{roots.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
    {hint.length > 0 && <div className="row"><small>Found in this folder:</small>{hint.map((h) => <button type="button" key={h.name} onClick={() => set({ ...f, ...h })}>{h.name}</button>)}</div>}
    <label>Name<input required value={f.name} onChange={(e) => set({ ...f, name: e.target.value })} /></label><label>Command<input required value={f.command} onChange={(e) => set({ ...f, command: e.target.value })} placeholder="gradlew.bat build" /></label>
    <label>Files it produces<input required value={f.outputs} onChange={(e) => set({ ...f, outputs: e.target.value })} placeholder="build/libs/*.jar" /></label><p className="muted">People with build access can run this command on this PC whenever they like.</p>{note}
    <div className="row"><button className="primary" disabled={busy || !root}>Add build</button><button type="button" onClick={done}>Cancel</button></div></form>;
}
export function Downloads({ live, openFolder }: { live: Live; openFolder?: () => void }) {
  const [list, setList] = useState<Artifact[] | null>(null), [find, setFind] = useState(""), { act, note, setNote } = useAct(), { prefs } = useUi(), n = live.events.filter((e) => e.kind === "artifact").length, [rev, bump] = useState(0);
  useEffect(() => { if (live.status === "online") live.api("GET", "/api/artifacts").then(setList, (e) => setNote({ text: say(e), bad: true })); }, [live, live.status, n, live.policy, rev]);
  const shown = useMemo(() => list?.filter((a) => (a.name + a.source + a.creator).toLowerCase().includes(find.toLowerCase())), [list, find]);
  return <><h2>Downloads</h2><p className="muted">Each entry is a fixed copy from when it was captured. Later edits don't change it.</p>{openFolder && <button onClick={openFolder}>Open download folder</button>}{!!list?.length && <input type="search" aria-label="Filter downloads" placeholder="Filter" value={find} onChange={(e) => setFind(e.target.value)} />}{note}
    <div className="scroll">{shown?.slice(0, 200).map((a) => <div key={a.id} className="art"><strong>{a.name}</strong><small>{size(a.size)}, {a.source}<br />{a.creator}, {when(a.created)}</small><small title={a.sha256}>SHA-256 {a.sha256.slice(0, 16)}</small><div className="row"><button onClick={() => act(() => live.download(a), "Download started")}>Download</button>{live.me?.role === "host" && <button className="ghost" onClick={() => { if (confirm(`Delete the stored copy of ${a.name}? This can't be undone. Copies people already downloaded aren't affected.`)) void act(() => live.api("POST", `/api/artifacts/${a.id}/remove`), "Deleted").then(() => bump(rev + 1)); }}>Delete</button>}</div></div>)}
      {list && !list.length && <div className="empty">{prefs.creature && <Creature size={64} />}<p className="muted">Files you download, chat exports and finished builds are kept here.</p></div>}</div></>;
}
