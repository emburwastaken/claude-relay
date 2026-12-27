import { useEffect, useMemo, useRef, useState } from "react";
import type { Live } from "./net";
import { Invite, HowItWorks } from "./Setup";
import { useUi } from "./prefs";
import { Action, Md, Transcript, type Entry } from "./Transcript";
import { useAct, when } from "./ui";

export type FriendAsk = { id: string; tool: string; input: any };
export type FriendChat = { id: string; friend: string; color: string; title: string; state: "busy" | "waiting" | "idle"; canSend: boolean; canApprove: boolean; live: boolean; rev: number; queued: number; asks: FriendAsk[] };
type Msg = { role: string; content: unknown };
type Past = { id: string; title: string; folder: string; at: number };
const deviceOf = (id: string) => id.split("~")[0], sessionOf = (id: string) => id.split("~")[1];
const byline = (c: unknown) => Array.isArray(c) ? c.map((b) => b?.type === "text" ? { ...b, text: String(b.text).replace(/^[\s\S]{0,400}?(\S[^\n]{0,60}) says, through Relay: /, "$1: ") } : b) : c;
const entriesOf = (m: Msg[] | null): Entry[] => (m ?? []).map((x, i) => ({ key: "f" + i, m: { role: x.role, content: x.role === "user" ? byline(x.content) : x.content } }));

/** Everything a friend shows from their own Claude. Checks often only while something is connected. */
export function useFriends(live: Live, on: boolean) {
  const [list, set] = useState<FriendChat[]>([]);
  useEffect(() => { if (!on) return; const f = () => live.api<FriendChat[]>("GET", "/api/friends").then(set, () => {}); void f(); const t = setInterval(() => { if (!document.hidden) void f(); }, list.length ? 1000 : 4000); return () => clearInterval(t); }, [live, on, list.length > 0]);
  return list;
}

/** Claude's own questions get their choices. Everything else gets Allow and Deny. */
export function Decide({ ask, answer }: { ask: FriendAsk; answer: (allow: boolean, answers?: Record<string, string>) => Promise<unknown> }) {
  const { act, busy, note } = useAct(), [got, set] = useState<Record<string, string[]>>({}), qs: any[] = ask.tool === "AskUserQuestion" && Array.isArray(ask.input?.questions) ? ask.input.questions : [];
  if (qs.length) return <div className="ask" role="group" aria-label="Question from Claude">{qs.map((q) => <fieldset key={q.question}><legend>{q.question}</legend>{(q.options ?? []).map((o: any) => { const on = got[q.question]?.includes(o.label) ?? false; return <label key={o.label} className="opt"><input type={q.multiSelect ? "checkbox" : "radio"} name={ask.id + q.question} checked={on} onChange={() => set({ ...got, [q.question]: q.multiSelect ? on ? got[q.question].filter((x) => x !== o.label) : [...(got[q.question] ?? []), o.label] : [o.label] })} /><span>{o.label}{o.description && <small>{o.description}</small>}</span></label>; })}
    <input aria-label="Something else" placeholder="Something else" onChange={(e) => set({ ...got, [q.question]: e.target.value ? [e.target.value] : [] })} /></fieldset>)}
    <div className="row"><button className="primary" disabled={busy || qs.some((q) => !got[q.question]?.length)} onClick={() => act(() => answer(true, Object.fromEntries(qs.map((q) => [q.question, got[q.question].join(", ")]))))}>Answer</button><button disabled={busy} onClick={() => act(() => answer(false))}>Skip</button></div>{note}</div>;
  const plan = ask.tool === "ExitPlanMode";
  return <div className="ask" role="group" aria-label="Permission request from Claude"><h3>{plan ? "Approve this plan?" : `Allow ${ask.tool}?`}</h3>{plan && ask.input?.plan ? <Md text={String(ask.input.plan)} /> : <Action name={ask.tool} input={ask.input} />}<div className="row"><button className="primary" disabled={busy} onClick={() => act(() => answer(true))}>{plan ? "Approve plan" : "Allow once"}</button><button disabled={busy} onClick={() => act(() => answer(false))}>Deny</button></div>{note}</div>;
}

/** A plain message box: what is written here goes straight to Claude. */
export function SendBox({ id, to, send, tools, off }: { id: string; to: string; send: (t: string) => Promise<unknown>; tools?: React.ReactNode; off?: string }) {
  const K = "relay.typing." + id, [t, set] = useState(() => sessionStorage.getItem(K) ?? ""), { act, busy, note } = useAct(), { prefs } = useUi();
  useEffect(() => { sessionStorage.setItem(K, t); }, [t]);
  const go = () => { if (t.trim() && !off) void act(() => send(t)).then((ok) => { if (ok) set(""); }); };
  return <div className="composer">{note}<div className="box"><textarea className="say" rows={3} aria-label={`Message ${to}`} placeholder={off ?? `Message ${to}`} value={t} onChange={(e) => set(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing && (prefs.sendKey === "enter" ? !e.shiftKey : e.ctrlKey || e.metaKey)) { e.preventDefault(); go(); } }} />
    <div className="row tools">{tools}<span className="grow" /><button className="primary" title={prefs.sendKey === "enter" ? "Enter" : "Ctrl+Enter"} disabled={busy || !t.trim() || !!off} onClick={go}>Send</button></div></div></div>;
}

export function FriendList({ live, chats, at, open }: { live: Live; chats: FriendChat[]; at: string; open: (id: string) => void }) {
  const [past, setPast] = useState<Record<string, Past[]>>({}), [err, setErr] = useState(""), [q, setQ] = useState(""), people = [...new Map(chats.filter((c) => c.live && c.canSend).map((c) => [deviceOf(c.id), c.friend]))], mark = people.map((p) => p[0]).join();
  useEffect(() => { let on = true; const f = () => { for (const [d] of people) live.api<{ chats: Past[] }>("GET", `/api/friends/past/${d}`).then((r) => { if (on) { setErr(""); setPast((p) => ({ ...p, [d]: r.chats ?? [] })); } }, (e) => on && setErr(e.message)); }; f(); const t = setInterval(f, 120000); return () => { on = false; clearInterval(t); }; }, [live, mark]);
  const hit = (t: string) => t.toLowerCase().includes(q.trim().toLowerCase());
  return <><button className={at === "friends" ? "item on" : "item"} onClick={() => open("friends")}><i className="glyph">+</i><span>Connect a friend</span></button>
    {chats.length > 0 && <input type="search" aria-label="Search your friend's chats" placeholder="Search their chats" value={q} onChange={(e) => setQ(e.target.value)} />}
    {chats.some((c) => hit(c.title)) && <section><h2>Open now</h2>{chats.filter((c) => hit(c.title)).map((c) => <button key={c.id} className={at === c.id ? "item on" : "item"} onClick={() => open(c.id)}><i className={"dot " + (!c.live ? "" : c.asks.length ? "waiting" : c.state === "busy" ? "running" : "")} /><span title={c.title}>{c.title}<small>{c.friend}{c.live ? "" : ", not answering"}</small></span>{c.asks.length > 0 && <small>Decide</small>}</button>)}</section>}
    {Object.entries(past).map(([d, l]) => { const busy = new Set(chats.map((c) => sessionOf(c.id))), who = chats.find((c) => deviceOf(c.id) === d)?.friend; if (!who) return null; return <section key={d}><h2>{who}'s earlier chats</h2>{l.filter((s) => !busy.has(s.id) && hit(s.title + " " + s.folder)).map((s) => <button key={s.id} className={at === `${d}~${s.id}` ? "item on" : "item"} onClick={() => open(`${d}~${s.id}`)}><i className="dot" /><span title={`${s.title}\n${when(s.at)}`}>{s.title}<small>{s.folder}</small></span></button>)}</section>; })}{err && <p className="muted cover">{err}</p>}</>;
}

const MODELS: [string, string][] = [["default", "Default"], ["opus", "Opus"], ["sonnet", "Sonnet"], ["haiku", "Haiku"]], EFFORT = ["low", "medium", "high", "xhigh", "max"];
export function FriendView({ live, id, chats }: { live: Live; id: string; chats: FriendChat[] }) {
  const c = chats.find((x) => x.id === id), [m, setM] = useState<Msg[] | null>(null), [err, setErr] = useState(""), { act, busy, note } = useAct(), box = useRef<HTMLDivElement>(null), stick = useRef(true), d = deviceOf(id), other = chats.find((x) => deviceOf(x.id) === d);
  useEffect(() => { setM(null); setErr(""); stick.current = true; }, [id]);
  useEffect(() => { let on = true; const p = c ? live.api<{ messages: Msg[] | null }>("GET", `/api/friends/chat/${encodeURIComponent(id)}`) : live.api<{ messages: Msg[] }>("GET", `/api/friends/past/${d}?chat=${sessionOf(id)}`); p.then((r) => { if (on) { setM(r.messages ?? []); setErr(""); } }, (e) => on && setErr(e.message)); return () => { on = false; }; }, [live, id, c?.rev, !!c]);
  useEffect(() => { const e = box.current; if (e && stick.current) e.scrollTop = e.scrollHeight; }, [m, c?.asks.length]);
  const entries = useMemo(() => entriesOf(m), [m]), url = `/api/friends/chat/${encodeURIComponent(id)}`, send = (text: string) => live.api("POST", url, { text }), who = c?.friend ?? other?.friend ?? "your friend";
  return <><div className="title"><h1>{c?.title ?? "Earlier chat"}</h1><p className="muted" role="status">{!c ? `Saved on ${who}'s PC` : !c.live ? `${who}'s PC isn't answering` : c.asks.length ? "Claude needs an answer" : c.state === "busy" ? `${who}'s Claude is working` : `${who}'s Claude is ready`}</p></div>
    <div className="scroll" ref={box} onScroll={() => { const e = box.current!; stick.current = e.scrollHeight - e.scrollTop - e.clientHeight < 80; }}>{!m && !err && <p className="muted">Loading chat</p>}{err && <p className="bad" role="alert">{err}</p>}<Transcript entries={entries} busy={c?.live && c.state === "busy"} /></div>
    {c && <div className="inwrap">{c.asks.map((a) => <Decide key={a.id} ask={a} answer={(allow, answers) => live.api("POST", url + "/decide", { ask: a.id, allow, answers })} />)}{c.queued > 0 && <p className="muted" role="status">Sending</p>}{note}</div>}
    {!c ? <p className="muted under">To write here, have {who} open this chat in Claude. You can write in any chat under Open now.</p> : !c.canSend ? <p className="muted under">{who} lets you watch. To write here, they click Allow everything in Claude.</p>
      : <SendBox id={id} to={`${who}'s Claude`} send={send} off={c.live ? undefined : `${who}'s PC isn't answering`} tools={<>
        <select aria-label="Model" value="" disabled={busy || !c.live} onChange={(e) => { const v = e.target.value; if (v) void act(() => send("/model " + v), `Asked to switch to ${v}`); }}><option value="">Model</option>{MODELS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>
        <select aria-label="Effort" value="" disabled={busy || !c.live} onChange={(e) => { const v = e.target.value; if (v) void act(() => send("/effort " + v), `Asked for ${v} effort`); }}><option value="">Effort</option>{EFFORT.map((v) => <option key={v}>{v}</option>)}</select>
        <button className="ghost" disabled={busy || !c.live} onClick={() => { if (confirm("Start a new chat in this window? This one stays in the earlier chats.")) void act(() => send("/clear")); }}>New chat</button>
        {c.state !== "idle" && <button className="ghost" disabled={busy} onClick={() => act(() => live.api("POST", url + "/stop"))}>Stop</button>}</>} />}</>;
}

export function ConnectFriend({ live, sharing }: { live: Live; sharing?: boolean }) {
  return <div className="scroll"><div className="setup connect"><h1>Use a friend's Claude</h1><p>See all their Claude Code chats here, write in them, and approve what Claude does. They don't install Relay. They add a small add-on to their Claude, then click once to allow it.</p><Invite live={live} auto={sharing !== false} watch /><HowItWorks watch /></div></div>;
}
