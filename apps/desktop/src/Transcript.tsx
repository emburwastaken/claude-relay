import { memo, useMemo, useState, type ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import type { Artifact, Live } from "./net";
import { copyText } from "./net";
import { useUi } from "./prefs";
import { size, useAct } from "./ui";

type Block = { type: string; id?: string; tool_use_id?: string; text?: string; name?: string; input?: any; content?: unknown; is_error?: boolean; title?: string; size?: number; index?: string };
/** A stored message, or something else (a decision, a note) that sits between messages. */
export type Entry = { key: string; m?: { role: string; content: unknown; parent?: unknown; uuid?: string }; node?: ReactNode; turn?: boolean };

function Copy({ text }: { text: () => string }) {
  const [ok, set] = useState(false);
  return <button type="button" className="copy" onClick={() => copyText(text()).then(() => { set(true); setTimeout(() => set(false), 1500); }, () => {})}>{ok ? "Copied" : "Copy"}</button>;
}
function Pre({ children }: { children?: ReactNode }) {
  const [el, set] = useState<HTMLPreElement | null>(null);
  return <div className="codebox"><pre ref={set}>{children}</pre><Copy text={() => el?.textContent ?? ""} /></div>;
}
export const Md = memo(({ text }: { text: string }) => <Markdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeHighlight]} components={{
  a: ({ href, children }) => <a href={href} title={href} target="_blank" rel="noreferrer noopener">{children}</a>,
  img: ({ alt }) => <em>[image: {alt || "no description"}]</em>, // never fetch remote images from chat content
  pre: ({ children }) => <Pre>{children}</Pre>,
}}>{text}</Markdown>);
const plain = (c: unknown): string => typeof c === "string" ? c : Array.isArray(c) ? c.map((b) => b?.text ?? (b?.type === "image" ? "[image]" : "")).join("\n") : "";

/** Terminal colour and control sequences are noise here, and never interpreted. */
const clean = (s: string) => s.replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b\[[0-?]*[ -/]*[@-~]|\u001b[@-_]/g, "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "");
/** What the person wrote, without the notes Claude's app adds around it. */
const spoken = (s: string) => {
  const cmd = /<command-name>([^<]*)<\/command-name>/.exec(s);
  if (cmd) return (cmd[1] + " " + (/<command-args>([^<]*)<\/command-args>/.exec(s)?.[1] ?? "")).trim();
  return s.replace(/<(system-reminder|local-command-caveat|local-command-stdout|command-message)>[\s\S]*?<\/\1>/g, "").trim();
};

function Attached({ live, b, sid, uuid }: { live?: Live; b: Block; sid?: string | null; uuid?: string }) {
  const { act, busy, note } = useAct(), name = b.title || (b.type === "image" ? "Image" : "Document");
  return <div className="attached"><span>{name}{b.size ? <small> {size(b.size)}</small> : null}</span>{live && sid && uuid && b.size && live.can("files.download") ? <button disabled={busy} onClick={() => act(async () => live.download(await live.api<Artifact>("POST", `/api/sessions/${sid}/attachment`, { uuid, index: b.index })), "Download started")}>Download</button> : <small>Original not stored in this chat</small>}{note}</div>;
}
const files = (c: unknown): Block[] => (Array.isArray(c) ? c.filter((b) => b?.type === "image" || b?.type === "document") : []);

export function Action({ name, input }: { name: string; input: any }) {
  if (name === "Bash" || name === "PowerShell") return <pre>{input.command}</pre>;
  if (name === "Write") return <><p className="path">{input.file_path}</p><pre>{input.content}</pre></>;
  if (name === "Edit") return <><p className="path">{input.file_path}{input.replace_all ? " (every match)" : ""}</p><pre className="change">{String(input.old_string ?? "").split("\n").map((l, i) => <span key={"o" + i} className="del">{"- " + l + "\n"}</span>)}{String(input.new_string ?? "").split("\n").map((l, i) => <span key={"n" + i} className="add">{"+ " + l + "\n"}</span>)}</pre></>;
  return <pre>{JSON.stringify(input, null, 2)}</pre>;
}

type Call = { b: Block; result?: Block; uuid?: string };
type Step = { content: string; status: string };
type Row = { key: string; ids: string[]; user?: string; claude?: string; files?: Block[]; uuid?: string; calls?: Call[]; plan?: { intro?: string; steps: Step[] }; node?: ReactNode };
const isPlan = (n = "") => n === "TodoWrite" || n.endsWith("__update_plan");

/** The same calls Claude's app shows: a task list that moves on in place. */
function advance(steps: Step[], i: any): Step[] {
  const s = steps.map((x) => ({ ...x }));
  if (i.advance) { const at = s.findIndex((x) => x.status === "in_progress"); if (at >= 0) s[at].status = "completed"; const n = s.find((x) => x.status === "pending"); if (n) n.status = "in_progress"; }
  for (const n of Array.isArray(i.done) ? i.done : []) if (s[n - 1]) s[n - 1].status = "completed";
  if (s[i.start - 1]) s[i.start - 1].status = "in_progress";
  return s;
}
export function rowsOf(entries: Entry[], busy: boolean): Row[] {
  const rows: Row[] = [], calls = new Map<string, Call>(); let plan: Row | null = null, last: Row | null = null;
  const endTurn = () => { if (plan?.plan) for (const s of plan.plan.steps) if (s.status === "in_progress") s.status = "completed"; plan = null; };
  const add = (r: Row) => { rows.push(r); last = r; return r; };
  for (const e of entries) {
    if (e.turn) endTurn();
    if (!e.m) { if (e.node) add({ key: e.key, ids: [e.key], node: e.node }); continue; }
    if (e.m.parent) continue;
    const list: Block[] = typeof e.m.content === "string" ? [{ type: "text", text: e.m.content }] : Array.isArray(e.m.content) ? e.m.content : [];
    list.forEach((b, i) => {
      const key = e.key + "." + i;
      if (b.type === "text") {
        const t = e.m!.role === "user" ? spoken(b.text ?? "") : (b.text ?? "").trim(); if (!t) return;
        if (e.m!.role === "user") {
          const task = /^<task-notification>[\s\S]*?<summary>([\s\S]*?)<\/summary>/.exec(t);
          if (task) return void add({ key, ids: [e.key], node: <p className="note">{task[1]}</p> });
          endTurn(); add({ key, ids: [e.key], user: t });
        } else add({ key, ids: [e.key], claude: b.text! });
      } else if (b.type === "tool_use" && isPlan(b.name)) {
        const steps = b.input?.items ?? b.input?.todos;
        if (Array.isArray(steps)) {
          const p = { intro: b.input.intro ?? plan?.plan?.intro, steps: steps.map((s: any) => ({ content: String(s?.content ?? ""), status: String(s?.status ?? "pending") })) };
          if (plan) plan.plan = p; else { const before = last; plan = add({ key, ids: [e.key], plan: p }); if (before?.calls) last = before; }
        } else if (plan?.plan) plan.plan.steps = advance(plan.plan.steps, b.input ?? {});
        if (b.id) calls.set(b.id, { b });
      } else if (b.type === "tool_use") {
        const c: Call = { b }; if (b.id) calls.set(b.id, c);
        const g = last?.calls ? last : add({ key, ids: [], calls: [] }); g.calls!.push(c); if (!g.ids.includes(e.key)) g.ids.push(e.key);
      } else if (b.type === "tool_result") {
        const c = calls.get(b.tool_use_id ?? "");
        if (c) { c.result = b; c.uuid = e.m!.uuid; if (last?.calls && !last.ids.includes(e.key)) last.ids.push(e.key); return; }
        const g = last?.calls ? last : add({ key, ids: [], calls: [] }); g.calls!.push({ b: { type: "tool_use", name: "Earlier step" }, result: b, uuid: e.m!.uuid }); g.ids.push(e.key);
      } else if (b.type === "image" || b.type === "document") add({ key, ids: [e.key], files: [b], uuid: e.m!.uuid });
    });
  }
  if (!busy) endTurn();
  return rows;
}

const base = (p: unknown) => String(p ?? "").split(/[\\/]/).pop() ?? "";
const toolName = (n = "Tool") => n.startsWith("mcp__") ? n.split("__").pop()!.replace(/_/g, " ") : n;
const kindOf = (n = "") => /^(Bash|PowerShell)$/.test(n) ? "ran" : n === "Read" ? "read" : n === "Write" ? "created" : /Edit$/.test(n) ? "edited" : /^(Grep|Glob|ToolSearch|WebSearch)$/.test(n) ? "searched" : "used";
const words: Record<string, (n: number) => string> = { ran: (n) => n === 1 ? "ran a command" : `ran ${n} commands`, read: (n) => n === 1 ? "read a file" : `read ${n} files`, created: (n) => n === 1 ? "created a file" : `created ${n} files`, edited: (n) => n === 1 ? "edited a file" : `edited ${n} files`, searched: (n) => n === 1 ? "searched" : `searched ${n} times`, used: (n) => n === 1 ? "used a tool" : `used ${n} tools` };
const title = (b: Block) => { const i = b.input ?? {}, k = kindOf(b.name); return i.description ? String(i.description) : k === "read" || k === "created" || k === "edited" ? `${k[0].toUpperCase()}${k.slice(1)} ${base(i.file_path ?? i.notebook_path)}` : `${toolName(b.name)} ${i.command ?? i.pattern ?? i.query ?? i.skill ?? i.url ?? ""}`.slice(0, 160); };

function One({ c, live, sid }: { c: Call; live?: Live; sid?: string | null }) {
  const { openFile } = useUi(), [open, set] = useState(false), t = open && c.result ? clean(plain(c.result.content)) : "";
  return <details className={c.result?.is_error ? "tool err" : "tool"} onToggle={(e) => set(e.currentTarget.open)}><summary title={c.b.name}>{title(c.b)}{c.result?.is_error ? <em> failed</em> : null}</summary>{open && <>
    {c.b.input?.file_path && live?.can("files.read") && <button onClick={() => openFile(c.b.input.file_path)}>Open current file</button>}
    {c.b.input && <Action name={c.b.name!} input={c.b.input} />}
    {c.result ? t && <><p className="muted">{c.result.is_error ? "Error" : "Result"}</p><pre>{t.slice(0, 20000)}{t.length > 20000 ? `\n[${t.length - 20000} more characters. Export the chat to see everything.]` : ""}</pre></> : <p className="muted">No result yet</p>}</>}
    {c.result && files(c.result.content).map((x) => <Attached key={x.index} live={live} b={x} sid={sid} uuid={c.uuid} />)}</details>;
}
function Calls({ calls, live, sid, working }: { calls: Call[]; live?: Live; sid?: string | null; working: boolean }) {
  if (working) { const now = calls.filter((c) => !c.result).at(-1); if (now) return <div className="steps"><p className="now" role="status">{title(now.b)}</p>{calls.length > 1 && <Group calls={calls.filter((c) => c !== now)} live={live} sid={sid} />}</div>; }
  return <div className="steps"><Group calls={calls} live={live} sid={sid} /></div>;
}
function Group({ calls, live, sid }: { calls: Call[]; live?: Live; sid?: string | null }) {
  if (calls.length === 1) return <One c={calls[0]} live={live} sid={sid} />;
  const n = new Map<string, number>(); for (const c of calls) { const k = kindOf(c.b.name); n.set(k, (n.get(k) ?? 0) + 1); }
  const s = [...n].map(([k, x]) => words[k](x)).join(", "), bad = calls.filter((c) => c.result?.is_error).length;
  return <details className="tool group"><summary>{s[0].toUpperCase() + s.slice(1)}{bad ? `, ${bad} failed` : ""}</summary>{calls.map((c, i) => <One key={c.b.id ?? i} c={c} live={live} sid={sid} />)}</details>;
}
function Plan({ intro, steps }: { intro?: string; steps: Step[] }) {
  return <div className="plan">{intro && <p><strong>{intro}</strong></p>}<ol>{steps.map((s, i) => <li key={i} className={s.status}><i aria-hidden>{s.status === "completed" ? "✓" : ""}</i><span>{s.content}</span><small className="sr">{s.status === "completed" ? "done" : s.status === "in_progress" ? "in progress" : "to do"}</small></li>)}</ol></div>;
}

export const Transcript = memo(({ entries, live, sid, at, busy = false }: { entries: Entry[]; live?: Live; sid?: string | null; at?: string; busy?: boolean }) => {
  const rows = useMemo(() => rowsOf(entries, busy), [entries, busy]);
  return <>{rows.map((r, i) => <div key={r.key} data-a={r.ids[0]} className={at && r.ids.includes(at) ? "found" : undefined}>
    {r.ids.slice(1).map((x) => <span key={x} data-a={x} />)}
    {r.user !== undefined ? <div className="msg you"><div className="pre bubble">{r.user}</div></div>
      : r.claude !== undefined ? <div className="msg claude"><Md text={r.claude} /><Copy text={() => r.claude!} /></div>
      : r.calls ? <Calls calls={r.calls} live={live} sid={sid} working={busy && i >= rows.length - 2} />
      : r.plan ? <Plan {...r.plan} /> : r.files ? r.files.map((b, n) => <Attached key={n} live={live} b={b} sid={sid} uuid={r.uuid} />) : r.node}</div>)}</>;
});
