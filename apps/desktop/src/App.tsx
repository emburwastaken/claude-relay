import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Live, choose, hasLocalHost, initialConn, remember, shell, useLive, type Artifact, type Conn, type Device, type Ev, type Run, type Session } from "./net";
import { Draft } from "./Draft";
import { applyTheme } from "./themes";
import { UiCtx, isQuiet, loadPrefs, useUi, type Prefs, type Ui } from "./prefs";
import { Builds, Downloads, Files, useRoots } from "./Work";
import { Join, Setup, setupState, saveSetup, ShareFolders, useShell } from "./Setup";
import { Where } from "./Where";
import { People } from "./People";
import { Settings } from "./Settings";
import { Action, Md, Transcript, type Entry } from "./Transcript";
import { Menu, UpdateBar } from "./Extras";
import { ConnectFriend, Decide, FriendList, FriendView, SendBox, useFriends } from "./Friend";
import { Pal } from "./Pal";
import { Pointers, Toasts } from "./Presence";
import { Dialog, folder, pick, say, size, useAct, when } from "./ui";

const stateText: Record<string, string> = { starting: "Starting", running: "Working", waiting: "Needs a decision", idle: "Ready", interrupted: "Interrupted", ended: "Ended", error: "Stopped with an error" };
type View = { kind: "new" } | { kind: "run"; id: string } | { kind: "chat"; id: string; at?: string } | { kind: "friend"; id: string };
type Pane = "talk" | "files" | "builds" | "downloads";
const keyOf = (v: View) => (v.kind === "new" ? "new" : v.id);

export function App() {
  const [conn, setConn] = useState<Conn | null | undefined>(undefined), [prefs, setAll] = useState(loadPrefs), [setup, setSetup] = useState(() => hasLocalHost() && !setupState().done), [joining, setJoining] = useState(false);
  const setPrefs = useCallback((p: Partial<Prefs>) => setAll((o) => ({ ...o, ...p })), []);
  useEffect(() => { initialConn(prefs.autoConnect && !setup).then(setConn, () => setConn(null)); }, []);
  useEffect(() => {
    localStorage.setItem("relay.prefs", JSON.stringify(prefs));
    const f = () => applyTheme(prefs); f();
    const q = matchMedia("(prefers-color-scheme: dark)"); q.addEventListener("change", f); return () => q.removeEventListener("change", f);
  }, [prefs]);
  const live = useMemo(() => (conn ? new Live(conn) : null), [conn]);
  useEffect(() => () => live?.stop(), [live]);
  if (conn === undefined) return <main className="gate"><p className="muted">Opening Claude Relay</p></main>;
  const swap = (c: Conn | null) => { if (c) setConn(c); else { choose(""); initialConn(false).then(setConn); } };
  if (!live || joining) return <main className="gate"><Join name={live?.me && live.me.name !== "Host" ? live.me.name : undefined} onJoin={(c) => { setJoining(false); setConn(c); }} back={live ? () => setJoining(false) : undefined} /></main>;
  if (setup && live.conn.host) return <Setup live={live} prefs={prefs} finish={(c) => { setSetup(false); if (c) { choose(c.base); setConn(c); } }} />;
  return <Shell key={live.conn.base + live.conn.token} live={live} prefs={prefs} setPrefs={setPrefs} swap={swap} join={() => setJoining(true)} setup={() => { saveSetup({ role: "" }); setSetup(true); if (!live.conn.host) swap(null); }} />;
}

function Shell({ live, prefs, setPrefs, swap, join, setup }: { live: Live; prefs: Prefs; setPrefs: (p: Partial<Prefs>) => void; swap: (c: Conn | null) => void; join: () => void; setup: () => void }) {
  useLive(live);
  const K = "relay.tabs." + live.conn.base, start = useRef(Date.now()).current;
  const [st, setSt] = useState<{ tabs: View[]; view: View; side: View | null }>(() => { try { const s = prefs.restore && JSON.parse(localStorage.getItem(K) ?? "null"); if (s?.view) return s; } catch { /* start fresh */ } return { tabs: [], view: { kind: "new" }, side: null }; });
  const [pane, setPane] = useState<Pane | null>(null), [dlg, setDlg] = useState<"" | "people" | "settings" | "find" | "where">(""), sh = useShell(), [hostName, setHostName] = useState(""), [target, setTarget] = useState<{ root: string; path: string; n: number } | null>(null), [follow, setFollow] = useState("");
  const [runs, setRuns] = useState<Run[]>([]), [sessions, setSessions] = useState<Session[]>([]), [q, setQ] = useState(""), [cover, setCover] = useState(""), [err, setErr] = useState(""), [arch, setArch] = useState(false), [all, setAll] = useState(new Set<string>());
  const [hits, setHits] = useState<{ hits: { session: string; uuid: string; text: string }[]; indexed: number; total: number } | null>(null), [seen, setSeen] = useState<Record<string, number>>(() => JSON.parse(localStorage.getItem("relay.seen") ?? "{}")), { act, note, setNote } = useAct();
  const [theirs, setTheirs] = useState(() => st.view.kind === "friend" || sessionStorage.getItem("relay.friend") === "1"), friends = useFriends(live, live.me?.role === "host" && live.status === "online"), asked = friends.filter((c) => c.asks.length).length;
  const { view, side, tabs } = st, isHost = live.me?.role === "host", online = live.status === "online";
  const go = useCallback((v: View, own = true) => { if (own) setFollow(""); setSt((s) => ({ ...s, view: v, side: s.side && keyOf(s.side) === keyOf(v) ? null : s.side, tabs: v.kind === "new" || s.tabs.some((t) => keyOf(t) === keyOf(v)) ? s.tabs : [...s.tabs.slice(-9), { ...v, at: undefined } as View] })); }, []);
  useEffect(() => { if (sessionStorage.getItem("relay.friend")) { sessionStorage.removeItem("relay.friend"); go({ kind: "friend", id: "friends" }); } }, []);
  const shut = (k: string) => setSt((s) => { const t = s.tabs.filter((x) => keyOf(x) !== k); return { tabs: t, side: s.side && keyOf(s.side) === k ? null : s.side, view: keyOf(s.view) === k ? t.at(-1) ?? { kind: "new" } : s.view }; });
  useEffect(() => { localStorage.setItem(K, JSON.stringify(st)); }, [st]);
  const runMark = live.events.filter((e) => e.kind === "run_state" || e.kind === "run_created").length;
  useEffect(() => { if (online && live.can("chats.read")) live.api<Run[]>("GET", "/api/runs").then(setRuns, () => {}); }, [live, online, runMark, live.policy]);
  useEffect(() => {
    if (!online || !live.can("chats.read")) return;
    let on = true;
    const load = () => live.api("GET", "/api/sessions").then((r) => { if (on) { setSessions(r.sessions); setCover(r.coverage); setErr(""); } }, (e) => on && setErr(say(e)));
    void load(); const i = setInterval(() => { if (!document.hidden) void load(); }, 15000);
    return () => { on = false; clearInterval(i); };
  }, [live, online, live.policy]);
  useEffect(() => { setHits(null); if (q.trim().length < 2 || !online) return; let on = true; const t = setTimeout(() => live.api("GET", "/api/search?q=" + encodeURIComponent(q)).then((r) => on && setHits(r), () => {}), 250); return () => { on = false; clearTimeout(t); }; }, [q, online]);
  useEffect(() => { live.style = { shape: prefs.shape, size: prefs.pointerSize, outline: prefs.pointerOutline }; live.announce(); }, [live, prefs.shape, prefs.pointerSize, prefs.pointerOutline]);
  // What others may know about where this person is. Hidden chats are never named.
  const cur = view.kind === "chat" ? sessions.find((s) => s.sessionId === view.id) : undefined, run = view.kind === "run" ? runs.find((r) => r.id === view.id) : undefined;
  const secret = view.kind === "friend" || view.kind === "chat" && (!cur || cur.excluded), title = view.kind === "new" ? "a new chat" : cur ? cur.customTitle || cur.summary : run?.title || "a chat";
  useEffect(() => { live.announce({ view: !prefs.shareView ? undefined : secret ? "a private chat" : title.slice(0, 40), nav: !prefs.shareView || secret ? null : { kind: view.kind, id: keyOf(view) } }); }, [live, keyOf(view), secret, title, prefs.shareView, online]);
  const lead = follow ? [...live.peers.values()].find((p) => p.device === follow) : undefined, nav = lead?.state?.nav;
  useEffect(() => { if (nav && ["new", "run", "chat"].includes(nav.kind) && nav.id !== keyOf(view)) go((nav.kind === "new" ? { kind: "new" } : { kind: nav.kind, id: String(nav.id) }) as View, false); }, [nav?.kind, nav?.id]);
  useEffect(() => { if (cur) setSeen((s) => { const n = { ...s, [cur.sessionId]: cur.lastModified }; localStorage.setItem("relay.seen", JSON.stringify(n)); return n; }); }, [cur?.sessionId, cur?.lastModified]);
  const since = Number(localStorage.getItem("relay.first") ?? 0); if (!since) localStorage.setItem("relay.first", String(Date.now()));
  const unread = (s: Session) => s.lastModified > Math.max(since || Date.now(), seen[s.sessionId] ?? 0);
  // Windows notifications say what kind of thing happened and nothing else.
  const told = useRef(0);
  useEffect(() => {
    const fresh = live.events.filter((e) => e.seq > told.current); told.current = live.events.at(-1)?.seq ?? told.current;
    if (document.hasFocus() || !hasLocalHost() || isQuiet(prefs)) return;
    const kinds = new Set(fresh.filter((e) => e.ts > start && Date.now() - e.ts < 120000).map((e) => e.kind === "request" && prefs.nDecision ? "decision" : e.kind === "turn_end" && prefs.nDone ? "done" : e.kind === "discussion" && e.data.device !== live.me?.id && prefs.nMessage ? "message" : e.kind === "build" && e.data.state !== "running" && prefs.nBuild ? "build" : e.kind === "pair_request" && prefs.nJoin ? "join" : ""));
    kinds.delete(""); for (const kind of kinds) shell("notify", { kind }).catch(() => {});
  }, [live.events.length]);
  useEffect(() => { const f = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "k") { e.preventDefault(); setDlg((d) => (d === "find" ? "" : d || "find")); } if (e.ctrlKey && !e.shiftKey && e.key === "n") { e.preventDefault(); go({ kind: "new" }); } if (e.ctrlKey && e.key === ",") { e.preventDefault(); setDlg("settings"); } if (e.key === "Escape") { setFollow(""); if (!document.querySelector("dialog")) setPane(null); } }; addEventListener("keydown", f); return () => removeEventListener("keydown", f); }, []);
  const openFile = useCallback((p: string) => void act(async () => { const f = await live.api("GET", "/api/find?path=" + encodeURIComponent(p)); setTarget({ ...f, n: Date.now() }); setPane("files"); }), [live]);
  const ui: Ui = { prefs, setPrefs, openFile, follow, setFollow };
  const pairs = live.events.filter((e) => e.kind === "pair_request").length;
  useEffect(() => { void sh.load(); }, [dlg]);
  // Saved friends go by their name, not their address.
  useEffect(() => { if (!online || live.conn.host) return; live.api("GET", "/api/me").then((m) => { if (m.host) { setHostName(m.host); if (hasLocalHost()) void remember(live.conn.base, m.host, live.conn.token).catch(() => {}); } }, () => {}); }, [live, online]);
  const leave = () => { void remember(live.conn.base, "", "").finally(() => swap(null)); };

  useTitle(live.status === "online" ? sessions.filter((s) => !s.archived && unread(s)).length + runs.filter((r) => r.state === "waiting").length : 0);
  if (live.status === "pending") return <main className="gate"><form><h1>Almost there</h1><p>Tell your friend this number. They press Yes, and you're in.</p><p className="verify">{live.me?.verify}</p><div className="row"><button type="button" onClick={leave}>Cancel</button>{hasLocalHost() && <button type="button" onClick={() => swap(null)}>Go back to my Claude</button>}</div></form></main>;
  if (live.status === "revoked") return <main className="gate"><form><h1>This PC no longer has access</h1><p>The host removed it, or its pairing is no longer valid. Files you already downloaded are still yours.</p><div className="row"><button type="button" className="primary" onClick={leave}>{hasLocalHost() ? "Go back to my Claude" : "Join with a new invitation"}</button></div></form></main>;

  const name = (s: Session) => s.customTitle || s.summary, f = q.trim().toLowerCase(), match = (s: Session) => !f || [s.customTitle, s.summary, s.cwd].some((x) => x?.toLowerCase().includes(f));
  const open = new Set(runs.filter((r) => ["starting", "running", "waiting", "idle"].includes(r.state)).map((r) => r.sessionId));
  const usable = sessions.filter((s) => !open.has(s.sessionId) && match(s)), pinned = usable.filter((s) => s.pinned && !s.archived), old = usable.filter((s) => s.archived), groups = new Map<string, Session[]>();
  for (const s of usable) if (!s.pinned && !s.archived) groups.set(s.cwd ?? "", [...(groups.get(s.cwd ?? "") ?? []), s]);
  const waiting = runs.filter((r) => r.state === "waiting"), k = keyOf(view), liveRuns = runs.filter((r) => !r.archived && (!f || r.title.toLowerCase().includes(f)));
  const label = (v: View) => v.kind === "new" ? "New chat" : v.kind === "friend" ? v.id === "friends" ? "Connect a friend" : friends.find((c) => c.id === v.id)?.title ?? "Friend's chat" : v.kind === "run" ? runs.find((r) => r.id === v.id)?.title || "Chat" : (() => { const s = sessions.find((x) => x.sessionId === v.id); return s ? name(s) : "Chat"; })();
  const item = (s: Session) => <button key={s.sessionId} className={k === s.sessionId ? "item on" : "item"} onClick={() => go({ kind: "chat", id: s.sessionId })}><i className={unread(s) ? "dot new" : "dot"} /><span title={`${name(s)}\n${when(s.lastModified)}`}>{name(s)}</span>{s.excluded && <small>Hidden</small>}{unread(s) && <span className="sr">New activity</span>}</button>;
  const render = (v: View) => v.kind === "friend" ? v.id === "friends" ? <ConnectFriend key="friends" live={live} sharing={false} /> : <FriendView key={v.id} live={live} id={v.id} chats={friends} /> : v.kind === "chat" ? <History key={v.id + (v.at ?? "")} live={live} s={sessions.find((s) => s.sessionId === v.id)} id={v.id} at={v.at} open={(id) => go({ kind: "run", id })} />
    : v.kind === "run" ? <RunView key={v.id} live={live} run={runs.find((r) => r.id === v.id)} id={v.id} /> : <NewChat key="new" live={live} open={(id) => go({ kind: "run", id })} />;
  return <UiCtx.Provider value={ui}><div className={`shell ${pane ? (pane === "files" ? "widepane" : "") : "nopane"}`}>
      <nav aria-label="Chats"><div className="list">
        <div className="brand"><img src="/icon.svg" alt="" width={20} height={20} />Claude Relay</div>
        {isHost && <div className="whose" role="tablist" aria-label="Whose Claude"><button role="tab" aria-selected={!theirs} onClick={() => { setTheirs(false); if (view.kind === "friend") go(tabs.filter((t) => t.kind !== "friend").at(-1) ?? { kind: "new" }); }}>My Claude</button><button role="tab" aria-selected={theirs} onClick={() => { setTheirs(true); if (view.kind !== "friend") go({ kind: "friend", id: friends.find((c) => c.live)?.id ?? "friends" }); }}>Friend's Claude{asked > 0 && <b>{asked}</b>}</button></div>}
        {theirs && isHost ? <FriendList live={live} chats={friends} at={k} open={(id) => go({ kind: "friend", id })} /> : <><button className="item switch" onClick={() => setDlg("where")}><i className={sh.s?.network || !live.conn.host ? "dot running" : "dot"} /><span>Share or join<small>{!live.conn.host ? `You're with ${hostName || "your friend"}` : sh.s?.network ? "Sharing is on" : sh.s ? "Sharing is off" : "On this PC"}</small></span></button>
        <button className={k === "new" ? "item on" : "item"} onClick={() => go({ kind: "new" })}><i className="glyph">+</i><span>New chat</span></button>
        {isHost && <button className="item" onClick={() => setDlg("people")}><i className="glyph">&#9675;</i><span>Invite a friend</span>{pairs > 0 && <PendingDot live={live} mark={pairs + live.policy} />}</button>}
        <input type="search" aria-label="Search chats and messages" placeholder="Search chats and messages" value={q} onChange={(e) => setQ(e.target.value)} />
        {liveRuns.length > 0 && <section><h2>Running in Relay</h2>{liveRuns.slice(0, 30).map((r) => <button key={r.id} className={k === r.id ? "item on" : "item"} onClick={() => go({ kind: "run", id: r.id })}><i className={`dot ${r.state}`} /><span>{r.title || "Untitled"}</span>{r.state === "waiting" && <small>Decide</small>}<span className="sr">{stateText[r.state]}</span></button>)}</section>}
        {pinned.length > 0 && <section><h2>Pinned</h2>{pinned.map(item)}</section>}
        {[...groups].map(([cwd, list]) => <section key={cwd}><h2 title={isHost ? cwd : undefined}>{folder(cwd)}</h2>{(f || all.has(cwd) ? list : list.slice(0, 5)).map(item)}{!f && list.length > 5 && <button className="item more" onClick={() => setAll((s) => { const n = new Set(s); if (!n.delete(cwd)) n.add(cwd); return n; })}>{all.has(cwd) ? "Show less" : `Show ${list.length - 5} more`}</button>}</section>)}
        {f.length > 1 && <section><h2>In messages</h2>{hits?.hits.map((h, i) => <button key={i} className="item hit" onClick={() => go({ kind: "chat", id: h.session, at: h.uuid })}><span>{label({ kind: "chat", id: h.session })}<small>{h.text}</small></span></button>)}<p className="muted cover">{!hits ? "Searching" : `${hits.hits.length ? "" : "No messages match. "}${hits.indexed < hits.total ? `Searched ${hits.indexed} of ${hits.total} chats so far. The rest are still being indexed.` : `Searched all ${hits.total} chats.`}`}</p></section>}
        {old.length > 0 && <section><button className="ghost" aria-expanded={arch} onClick={() => setArch(!arch)}>{arch ? "Hide" : "Show"} archived ({old.length})</button>{arch && old.map(item)}</section>}
        {err && <p className="bad">{err}</p>}{!err && !sessions.length && online && <p className="muted cover">Loading chats</p>}{!f && <p className="muted cover">{cover}</p>}</>}</div>
        <button className="me" onClick={() => setDlg("settings")} aria-label="Settings"><i style={{ background: live.me?.color }} /><span className="grow"><strong>{live.me?.name ?? "Connecting"}</strong><small className={`state ${live.status}`} role="status">{online ? (isHost ? "On this PC" : `With ${hostName || "your friend"}`) : live.status === "offline" ? `Offline since ${when(live.lastSync)}` : "Connecting"}</small></span><b aria-hidden>&#9881;</b></button>
      </nav>
      <div className="center"><Lost live={live} /><UpdateBar busy={runs.some((r) => ["running", "waiting"].includes(r.state))} /><div className="topbar">
        {tabs.length > 1 && <div className="tabs">{tabs.map((t) => <span key={keyOf(t)} className={keyOf(t) === k ? "tab on" : "tab"}><button aria-current={keyOf(t) === k ? "page" : undefined} onClick={() => go(t)}>{label(t)}</button><button aria-label={`Close ${label(t)}`} onClick={() => shut(keyOf(t))}>×</button></span>)}</div>}
        {waiting.length > 0 && <button className="needs" onClick={() => go({ kind: "run", id: waiting[0].id })}>{waiting.length === 1 ? "1 decision needed" : `${waiting.length} decisions needed`}</button>}
        <span className="grow min" /><Peers live={live} />
        <button className="ghost" aria-pressed={pane === "talk"} onClick={() => setPane(pane === "talk" ? null : "talk")}>Discussion</button><button className="ghost" aria-pressed={pane === "files"} onClick={() => setPane(pane === "files" ? null : "files")}>Files</button>
        <Menu label="More">{live.can("dev.build") && <button onClick={() => setPane(pane === "builds" ? null : "builds")}>Builds</button>}<button onClick={() => setPane(pane === "downloads" ? null : "downloads")}>Downloads</button>{k !== "new" && <button className="beside" onClick={() => setSt({ ...st, side: side ? null : tabs.find((t) => keyOf(t) !== k) ?? { kind: "new" } })}>{side ? "Close second chat" : "Show two chats"}</button>}<button onClick={() => setDlg("find")}>Quick open (Ctrl+K)</button></Menu></div>
        {note && <div className="banner" onClick={() => setNote(null)}>{note}</div>}
        <div className="views"><main className="chat">{render(view)}</main>{side && <section className="chat second" aria-label="Second chat">{render(side)}</section>}</div></div>
      {pane && <aside aria-label={pane}>{pane === "talk" ? <Talk live={live} /> : pane === "files" ? <Files live={live} target={target} /> : pane === "builds" ? <Builds live={live} /> : <Downloads live={live} openFolder={hasLocalHost() ? () => void act(() => shell("openDownloads")) : undefined} />}</aside>}
      {dlg === "people" && <People live={live} close={() => setDlg("")} />}
      {dlg === "where" && <Where live={live} sh={sh} close={() => setDlg("")} share={() => setDlg("people")} join={join} swap={swap} />}
      {dlg === "settings" && <Settings live={live} close={() => setDlg("")} setup={setup} join={join} swap={swap} />}
      {dlg === "find" && <Palette close={() => setDlg("")} items={[...tabs.map((t) => ({ t: label(t), h: "Open tab", f: () => go(t) })), ...runs.map((r) => ({ t: r.title, h: stateText[r.state], f: () => go({ kind: "run", id: r.id }) })), ...sessions.map((s) => ({ t: name(s), h: folder(s.cwd), f: () => go({ kind: "chat", id: s.sessionId }) })),
        { t: "Share or join", h: "Command", f: () => setDlg("where") }, { t: "New chat", h: "Command", f: () => go({ kind: "new" }) }, { t: "Settings", h: "Command", f: () => setDlg("settings") }, ...(["talk", "files", "builds", "downloads"] as const).map((p) => ({ t: { talk: "Discussion", files: "Files", builds: "Builds", downloads: "Downloads" }[p], h: "Panel", f: () => setPane(p) }))]} />}
      <Pointers live={live} nav={k} /><Toasts live={live} since={start} />
    </div></UiCtx.Provider>;
}
function Palette({ items, close }: { items: { t: string; h: string; f: () => void }[]; close: () => void }) {
  const [q, set] = useState(""), [i, setI] = useState(0), list = items.filter((x, n) => (x.t + " " + x.h).toLowerCase().includes(q.toLowerCase()) && items.findIndex((y) => y.t === x.t && y.h === x.h) === n).slice(0, 12), run = (x?: (typeof items)[0]) => { if (x) { close(); setTimeout(x.f); } };
  return <Dialog title="Quick open" close={close}><input className="wide" autoFocus role="combobox" aria-expanded aria-controls="palette" aria-activedescendant={"p" + i} aria-label="Find a chat, panel or command" placeholder="Find a chat, panel or command" value={q} onChange={(e) => { set(e.target.value); setI(0); }} onKeyDown={(e) => { if (e.key === "ArrowDown") { e.preventDefault(); setI(Math.min(list.length - 1, i + 1)); } if (e.key === "ArrowUp") { e.preventDefault(); setI(Math.max(0, i - 1)); } if (e.key === "Enter") { e.preventDefault(); run(list[i]); } }} />
    <div id="palette" role="listbox" className="palette">{list.map((x, n) => <button key={n} id={"p" + n} role="option" aria-selected={n === i} className={n === i ? "item on" : "item"} onClick={() => run(x)}><span>{x.t}</span><small>{x.h}</small></button>)}{!list.length && <p className="muted">Nothing matches.</p>}</div></Dialog>;
}

/** The window title counts what's new, so the taskbar shows it. */
function useTitle(n: number) { useEffect(() => { document.title = n ? `(${n}) Claude Relay` : "Claude Relay"; }, [n]); }
function PendingDot({ live, mark }: { live: Live; mark: number }) {
  const [n, set] = useState(0);
  useEffect(() => { live.api<Device[]>("GET", "/api/devices").then((d) => set(d.filter((x) => x.status === "pending").length), () => {}); }, [live, mark]);
  return n ? <small>{n} waiting</small> : null;
}
function Peers({ live }: { live: Live }) {
  const { follow, setFollow, prefs } = useUi(), seen = new Map([...live.peers.values()].filter((p) => p.device !== live.me?.id).map((p) => [p.device, p]));
  if (!seen.size) return null;
  return <span className="peers">{[...seen.values()].map((p) => { const f = follow === p.device; return <button key={p.device} className="ghost peer" style={{ borderColor: p.color }} aria-pressed={f} disabled={!f && !p.state?.nav} title={f ? "Stop following" : p.state?.nav ? `Follow ${p.name}` : `${p.name} isn't sharing where they are`} onClick={() => setFollow(f ? "" : p.device)}>{p.name}<small>{f ? " following" : p.state?.view ? ` in ${p.state.view}` : ""}</small></button>; })}{prefs.waves && <button className="ghost" onClick={() => live.wave()}>Wave</button>}</span>;
}
/** Rename, pin and archive change Relay's own list. The original chat isn't edited. */
function Organize({ live, id, title, pinned, archived, fail }: { live: Live; id: string; title: string; pinned?: boolean; archived?: boolean; fail: (s: string) => void }) {
  if (!live.can("chats.organize")) return null;
  const set = (b: object) => live.api("POST", `/api/organize/${id}`, b).catch((e) => fail(say(e)));
  return <><button className="ghost" title="Changes the name in Relay only" onClick={() => { const t = prompt("Name in Relay. Leave it empty to use the original.", title); if (t !== null) void set({ title: t }); }}>Rename</button><button className="ghost" onClick={() => set({ pinned: !pinned })}>{pinned ? "Unpin" : "Pin"}</button><button className="ghost" onClick={() => set({ archived: !archived })}>{archived ? "Unarchive" : "Archive"}</button></>;
}

// --- conversation ----------------------------------------------------------------------------
function useStick(dep: unknown) {
  const r = useRef<HTMLDivElement>(null), stick = useRef(true);
  useEffect(() => { if (stick.current && r.current) r.current.scrollTop = r.current.scrollHeight; }, [dep]);
  const [away, setAway] = useState(false);
  return { away, down: () => { r.current!.scrollTo({ top: r.current!.scrollHeight }); }, ref: r, onScroll: () => { const e = r.current!; stick.current = e.scrollHeight - e.scrollTop - e.clientHeight < 80; setAway(!stick.current && e.scrollHeight - e.scrollTop - e.clientHeight > 500); } };
}

function Composer({ live, id, send, busy, extra, top }: { top?: { away: boolean; down: () => void }; live: Live; id: string; send: (what: { draft: string } | { text: string }) => Promise<unknown>; busy?: ReactNode; extra?: ReactNode }) {
  const { prefs } = useUi(), { act, busy: wait, note, setNote } = useAct(), host = live.me?.role === "host", shared = live.can("collab"), [own, setOwn] = useState(() => localStorage.getItem("relay.own." + id) === "1" || !shared), [up, setUp] = useState(0);
  const doc = own ? "private-" + id : id, d = live.draft(doc), [, redraw] = useState(0);
  useEffect(() => { const f = () => redraw((n) => n + 1); d.files.observe(f); d.names.observe(f); return () => { d.files.unobserve(f); d.names.unobserve(f); }; }, [d]);
  if (!shared && !host) return null;
  const flip = () => { localStorage.setItem("relay.own." + id, own ? "0" : "1"); setOwn(!own); setNote(null); };
  const share = () => { const s = live.draft(id), t = d.text.toString(); if (!t.trim()) return; s.text.insert(s.text.length, (s.text.length ? "\n" : "") + t); d.text.delete(0, d.text.length); setOwn(false); localStorage.setItem("relay.own." + id, "0"); };
  const go = () => act(async () => { if (own) { const t = d.text.toString(); if (!t.trim()) throw new Error("Write a message first."); await send({ text: t }); d.text.delete(0, d.text.length); } else await send({ draft: id }); });
  const attach = (list: File[]) => act(async () => { for (const f of list) { setUp(0.01); try { const a = await live.upload<Artifact>("/api/attach?name=" + encodeURIComponent(f.name || "pasted.png"), f, setUp); d.names.set(a.id, a.name); d.files.push([a.id]); } finally { setUp(0); } } });
  const can = shared && !own;
  return <div className="composer" onPaste={(e) => { const f = [...e.clipboardData.files]; if (f.length && can) { e.preventDefault(); void attach(f); } }} onDragOver={(e) => { if (can) e.preventDefault(); }} onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); if (can) void attach([...e.dataTransfer.files]); } }}>{top?.away && <button className="latest" onClick={top.down}>Jump to latest</button>}{note}
    <div className="box"><Draft key={doc} live={live} id={doc} place={{ view: live.place.view }} enter={prefs.sendKey === "enter"} label={own ? "Private draft" : "Shared draft"} hint={own ? "Only you can see this draft" : host ? "Write to Claude. Anyone here can type with you" : "Write here together. The host sends it to Claude"} onSend={host ? () => void go() : undefined} />
      {d.files.length > 0 && !own && <div className="row chips">{d.files.toArray().map((a, i) => <span key={a}>{d.names.get(a) ?? "File"}<button aria-label={`Remove ${d.names.get(a) ?? "file"}`} onClick={() => d.files.delete(i)}>×</button></span>)}</div>}{up > 0 && <progress value={up} aria-label="Uploading attachment" />}
      <div className="row tools">{can && <button className="ghost" title="Attach any file" onClick={async () => { const f = await pick("", true); if (f.length) void attach(f); }}>Attach</button>}{shared && <button className="ghost" aria-pressed={own} title={own ? "Go back to the shared draft" : "Write a draft nobody else can see"} onClick={flip}>{own ? "Private" : "Shared"}</button>}{own && shared && <button className="ghost" onClick={share}>Move to shared draft</button>}
        <span className="grow" />{busy}{host && <button className="primary" title={prefs.sendKey === "enter" ? "Enter" : "Ctrl+Enter"} disabled={wait || live.status !== "online"} onClick={go}>Send</button>}</div></div>{extra && <p className="muted under">{extra}</p>}</div>;
}

function RunView({ live, run, id }: { live: Live; run?: Run; id: string }) {
  const evs = live.events.filter((e) => e.run === id), delta = live.deltas[id], stick = useStick(evs.length + (delta?.length ?? 0)), [err, setErr] = useState(""), host = live.me?.role === "host";
  useEffect(() => { if (live.status === "online") live.loadRun(id).catch((e) => setErr(say(e))); }, [live, id, live.status]);
  const state = [...evs].reverse().find((e) => e.kind === "run_state")?.data.state ?? run?.state ?? "starting", active = ["running", "waiting", "idle"].includes(state), working = state === "running" || state === "waiting";
  const who = (n: string) => ({ borderColor: [...live.peers.values()].find((p) => p.name === n)?.color ?? (live.me?.name === n ? live.me.color : "var(--muted)") });
  const stop = () => live.cmd("stop", {}, id), post = (w: object) => live.cmd("send", w, id);
  const entries: Entry[] = evs.map((e) => e.kind === "message" ? { key: "e" + e.seq, m: { role: e.data.role, content: e.data.content, parent: e.data.parent, uuid: e.data.uuid } }
    : { key: "e" + e.seq, turn: e.kind === "prompt", node: ["prompt", "decision", "stop_requested", "failed", "init"].includes(e.kind) || (e.kind === "request" && live.pending.has(e.data.requestId)) ? <Item e={e} live={live} runId={id} who={who} fail={setErr} /> : undefined });
  return <>
    <div className="title"><h1>{run?.title || "Chat"}</h1><p className="muted">{folder(run?.cwd)}, {stateText[state]?.toLowerCase()}. {run?.origin === "copy" ? "This is a copy. The original chat is unchanged." : "Started in Relay."}</p><div className="row"><Organize live={live} id={id} title={run?.title ?? ""} pinned={run?.pinned} archived={run?.archived} fail={setErr} />{host && active && <button className="ghost" onClick={() => { if (!working || confirm("Claude is still working. End this chat anyway?")) live.cmd("close", {}, id).catch((e) => setErr(say(e))); }}>End chat</button>}</div></div>
    <div className="scroll" ref={stick.ref} onScroll={stick.onScroll}>
      <Transcript entries={entries} live={live} sid={run?.sessionId} busy={working} />
      {delta && <div className="msg claude"><Md text={delta} /></div>}
    </div>
    {err && <p className="bad" role="alert">{err}</p>}
    {active ? <Composer top={stick} live={live} id={`run-${id}`} send={post} extra={working && host ? "Sending now adds your message after the current step." : undefined}
      busy={working && live.can("agent.stop") ? <>{host && <button className="ghost" title="Stop Claude, then send this draft" onClick={() => stop().then(() => post({ draft: `run-${id}` })).catch((e) => setErr(say(e)))}>Stop and send</button>}<button onClick={() => stop().catch((e) => setErr(say(e)))}>Stop</button></> : null} />
      : state !== "starting" && <p className="muted ended">This session has ended. Find it under its folder in the chat list to continue it as a copy.</p>}
  </>;
}
const Item = ({ e, live, runId, who, fail }: { e: Ev; live: Live; runId: string; who: (n: string) => { borderColor: string }; fail: (s: string) => void }) => {
  switch (e.kind) {
    case "prompt": return <div className="msg you"><p className="who">{e.data.authors.map((n: string) => <span key={n} style={{ borderColor: who(n).borderColor }}>{n}</span>)}</p><div className="pre bubble">{e.data.text}</div>{e.data.files?.map((f: any) => <button key={f.id} disabled={!live.can("files.download")} onClick={() => live.download(f).catch((x) => fail(say(x)))}>{f.name}, {size(f.size)}</button>)}</div>;
    case "request": return live.pending.has(e.data.requestId) ? <Ask e={e} live={live} runId={runId} fail={fail} /> : null;
    case "decision": return <p className="note" style={who(e.data.by)}>{e.data.by} {e.data.answers ? "answered" : e.data.allowed ? "allowed this" : "denied this"}</p>;
    case "stop_requested": return <p className="note" style={who(e.data.by)}>{e.data.by} pressed Stop</p>;
    case "failed": return <p className="bad">Claude stopped: {e.data.error}</p>;
    case "init": return <p className="note">{e.data.model}, using {e.data.apiKeySource === "none" ? "the host's Claude sign-in" : `an API key (${e.data.apiKeySource})`}</p>;
    default: return null;
  }
};
function Ask({ e, live, runId, fail }: { e: Ev; live: Live; runId: string; fail: (s: string) => void }) {
  const [ans, setAns] = useState<Record<string, string>>({}), [busy, setBusy] = useState(false), host = live.me?.role === "host", d = e.data, qs: any[] = d.question ? d.input.questions ?? [] : [];
  const go = (behavior: string) => { setBusy(true); live.cmd("decide", { requestId: d.requestId, behavior, ...(d.question && behavior === "allow" ? { answers: ans } : {}) }, runId).catch((x) => { fail(say(x)); setBusy(false); }); };
  return <div className="ask" role="group" aria-label="Decision needed"><h2>{d.question ? "Claude has a question" : `Allow ${d.toolName}?`}</h2>
    {d.question ? qs.map((q) => <fieldset key={q.question} disabled={!host}><legend>{q.question}</legend>{q.options.map((o: any) => {
      const cur = (ans[q.question] ?? "").split(", ").filter(Boolean), on = cur.includes(o.label);
      return <label key={o.label} className="opt"><input type={q.multiSelect ? "checkbox" : "radio"} name={d.requestId + q.question} checked={on} onChange={() => setAns({ ...ans, [q.question]: q.multiSelect ? (on ? cur.filter((x) => x !== o.label) : [...cur, o.label]).join(", ") : o.label })} /><span>{o.label}<small>{o.description}</small></span></label>; })}</fieldset>)
      : <><Action name={d.toolName} input={d.input} />{d.reason && <p className="muted">{d.reason}</p>}</>}
    <div className="row">{d.question && !host ? <p className="muted">Only the host can answer.</p> : live.can("agent.approve") && <><button className="primary" disabled={busy || (d.question && qs.some((q) => !ans[q.question]))} onClick={() => go("allow")}>{d.question ? "Answer" : "Allow once"}</button><button disabled={busy} onClick={() => go("deny")}>{d.question ? "Skip" : "Deny"}</button></>}</div></div>;
}



function NewChat({ live, open }: { live: Live; open: (id: string) => void }) {
  const roots = useRoots(live), [pickd, setRoot] = useState(""), [model, setModel] = useState(""), [setup, setSetup] = useState(false), [more, setMore] = useState(false), host = live.me?.role === "host", root = pickd || roots[0]?.id || "";
  return <div className="fresh"><div className="hello"><Pal size={46} /><h1>{host ? `What are we working on${live.me?.name && live.me.name !== "Host" ? `, ${live.me.name}` : ""}?` : "Draft something together"}</h1></div>
    <Composer live={live} id="new" send={async (w) => { if (!root) throw new Error("Share a folder first."); const r = await live.cmd("start", { root, model: model || null, loadSettings: setup, ...w }); open(r.result.runId); }} />
    {host ? <><div className="row picks"><select aria-label="Folder" value={root} onChange={(e) => setRoot(e.target.value)}>{!roots.length && <option value="">No shared folders yet</option>}{roots.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>
      <select aria-label="Model" value={model} onChange={(e) => setModel(e.target.value)}><option value="">Your Claude default</option><option value="claude-opus-5-6">Opus 5.6</option><option value="claude-sonnet-5-6">Sonnet 5.6</option><option value="claude-haiku-5-5">Haiku 5.5</option></select><button className="ghost" aria-expanded={more || !roots.length} onClick={() => setMore(!more)}>Options</button></div>
      {(more || !roots.length) && <div className="opts"><label className="opt"><input type="checkbox" checked={setup} onChange={(e) => setSetup(e.target.checked)} /><span>Use my Claude Code setup<small>Loads your instructions, skills, hooks and connected tools. Hooks can run programs on this PC.</small></span></label><ShareFolders live={live} /></div>}</> : <p className="muted under">The host picks the folder and sends it.</p>}</div>;
}

type Page = { start: number; total: number; messages: any[] };
const pages = new Map<string, Page>(); // recent chats, in memory only, for quick switching and reading while offline
const keep = (id: string, p: Page) => { pages.delete(id); pages.set(id, p); if (pages.size > 20) pages.delete(pages.keys().next().value!); };
/** Says plainly that the connection is gone, what still works and what to do. Short drops stay quiet. */
function Lost({ live }: { live: Live }) {
  const off = live.status === "offline", [show, set] = useState(false);
  useEffect(() => { if (!off) return set(false); const t = setTimeout(() => set(true), 2000); return () => clearTimeout(t); }, [off]);
  if (!show) return null;
  return <div className="lost" role="alert"><span className="grow"><strong>{live.conn.host ? "Relay on this PC stopped responding" : "Your friend's PC is disconnected"}</strong><small>{live.conn.host ? "Close Relay from its tray icon and open it again if this doesn't clear." : "It may be off, asleep or offline, or Tailscale may be off on either PC."} You can still read what's open. Relay reconnects by itself.</small></span><button onClick={() => live.retry()}>Try now</button></div>;
}
/** A chat that is open in the Claude app: its state, its permission requests and Stop. */
function InClaude({ live, id }: { live: Live; id: string }) {
  const c = live.desk[id], { act, busy, note } = useAct(); if (!c) return null;
  return <>{c.asks.map((q) => live.can("agent.approve") && ["AskUserQuestion", "ExitPlanMode"].includes(q.tool) ? <Decide key={q.id} ask={q} answer={(allow, answers) => live.api("POST", "/api/desk/decide", { session: id, id: q.id, allow, answers })} /> : <div key={q.id} className="ask" role="group" aria-label="Permission request from Claude"><h3>Allow {q.tool}?</h3><Action name={q.tool} input={q.input} />{live.can("agent.approve") ? <div className="row"><button className="primary" disabled={busy} onClick={() => act(() => live.api("POST", "/api/desk/decide", { session: id, id: q.id, allow: true }))}>Allow once</button><button disabled={busy} onClick={() => act(() => live.api("POST", "/api/desk/decide", { session: id, id: q.id, allow: false }))}>Deny</button></div> : <p className="muted">Waiting for someone who can approve.</p>}</div>)}
    <div className="row inclaude"><i className={"dot " + (c.state === "busy" ? "running" : c.state === "waiting" ? "waiting" : "")} /><span className="muted">{c.state === "busy" ? "Claude is working in the Claude app" : c.state === "waiting" ? "Waiting for a decision in the Claude app" : "Open in the Claude app"}</span>{c.state !== "idle" && live.can("agent.stop") && <button className="ghost" disabled={busy || c.stopping} onClick={() => act(() => live.api("POST", "/api/desk/stop", { session: id }))}>{c.stopping ? "Stopping" : "Stop"}</button>}</div>{note}</>;
}
function History({ live, s, id, at, open }: { live: Live; s?: Session; id: string; at?: string; open: (id: string) => void }) {
  const [page, setPage] = useState<Page | null>(at ? null : pages.get(id) ?? null), [latest, setLatest] = useState(!at), [err, setErr] = useState(""), [note, setNote] = useState(""), stick = useStick(latest ? page?.total : null), host = live.me?.role === "host", open_ = !!live.desk[id], cur = useRef(page), box = useRef<HTMLDivElement>(null);
  const entries = useMemo<Entry[]>(() => (page?.messages ?? []).map((m, i) => ({ key: "m" + (m.uuid ?? i), m: { role: m.type, content: m.content, parent: m.parent, uuid: m.uuid } })), [page]);
  cur.current = page; const online = live.status === "online";
  useEffect(() => { if (page && latest) keep(id, page); }, [page, latest]);
  useEffect(() => { if (at && page && !latest) document.querySelector(`[data-a="${CSS.escape("m" + at)}"]`)?.scrollIntoView({ block: "center" }); }, [page?.start]);
  useEffect(() => {
    if (!online) return; let on = true;
    if (!latest) { live.api("GET", `/api/sessions/${id}/messages?limit=100&around=${at}`).then((r) => on && setPage(r), (e) => on && setErr(say(e))); return () => { on = false; }; }
    const load = () => live.api<Page>("GET", `/api/sessions/${id}/messages?limit=100`).then((r) => {
      if (!on) return; const c = cur.current; setErr("");
      if (!c || r.total < c.total || r.start > c.start + c.messages.length) setPage(r); // first load, a rewritten chat, or a gap too large to join
      else if (r.total !== c.total) setPage({ start: Math.min(c.start, r.start), total: r.total, messages: [...c.messages.slice(0, Math.max(0, r.start - c.start)), ...r.messages] });
    }, (e) => { if (on) { setErr(say(e)); if (e.status === 404) { pages.delete(id); setPage(null); } } });
    void load(); const t = setInterval(() => { if (!document.hidden) void load(); }, open_ ? 1500 : 5000);
    return () => { on = false; clearInterval(t); };
  }, [live, id, latest, online, live.policy, open_]);
  const older = () => live.api("GET", `/api/sessions/${id}/messages?limit=100&before=${page!.start}`).then((r) => setPage((p) => ({ ...p!, start: r.start, messages: [...r.messages, ...p!.messages] })), (e) => setErr(say(e)));
  const exp = (format: string) => live.api<Artifact>("POST", "/api/export", { sessionId: id, format }).then((a) => live.download(a)).catch((e) => setErr(say(e)));
  return <><div className="title"><h1>{s?.customTitle || s?.summary || "Chat"}</h1><p className="muted">{folder(s?.cwd)}{online ? "" : ". Saved copy, the host is offline."}</p>
      <Menu label="Chat options"><Organize live={live} id={id} title={s?.customTitle ?? ""} pinned={s?.pinned} archived={s?.archived} fail={setErr} />{live.can("files.download") && <><button className="ghost" onClick={() => exp("md")}>Export text</button><button className="ghost" onClick={() => exp("json")}>Export JSON</button></>}
        {host && s && <button className="ghost" onClick={() => live.api("POST", `/api/sessions/${id}/share`, { shared: s.excluded }).then(() => setNote(s.excluded ? "Shared with guests" : "Hidden from guests"), (e) => setErr(say(e)))}>{s.excluded ? "Share with guests" : "Hide from guests"}</button>}</Menu>{note && <span className="muted" role="status">{note}</span>}</div>
    <div className="scroll" ref={stick.ref} onScroll={stick.onScroll}><div ref={box}>{page && page.start > 0 && <button onClick={older}>Show older messages ({page.start} more)</button>}{!page && !err && <p className="muted">Loading chat</p>}<Transcript entries={entries} live={live} sid={id} at={at && "m" + at} busy={live.desk[id]?.state === "busy"} /></div></div>
    {!latest && page && <button className="jump" onClick={() => { setPage(null); setLatest(true); }}>Go to the latest messages</button>}{err && <p className="bad" role="alert">{err}</p>}<div className="inwrap"><InClaude live={live} id={id} /></div>
    {!host && live.desk[id]?.canSend && live.can("collab") ? <SendBox id={id} to="Claude" send={(text) => live.api("POST", "/api/desk/send", { session: id, text })} /> : <Composer top={stick} live={live} id={`chat-${id}`} extra={host ? "Sending continues a copy in Relay. The original isn't changed." : open_ ? "The host sees this draft in the Claude app and can send it there." : undefined} send={async (w) => { const r = await live.cmd("start", { resume: id, ...w }); open(r.result.runId); }} />}</>;
}

// --- side panes ------------------------------------------------------------------------------
function Talk({ live }: { live: Live }) {
  const list = live.events.filter((e) => e.kind === "discussion"), stick = useStick(list.length), [t, set] = useState(""), [err, setErr] = useState(""), [up, setUp] = useState(0);
  const share = async (l: File[]) => { for (const f of l) { setUp(0.01); try { const a = await live.upload<Artifact>("/api/attach?name=" + encodeURIComponent(f.name || "file"), f, setUp); await live.cmd("say", { text: "", file: a.id }); setErr(""); } catch (x) { setErr(say(x)); } finally { setUp(0); } } };
  return <div className="talk" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void share([...e.dataTransfer.files]); }}><h2>Discussion</h2><p className="muted">Between people. Claude doesn't see this. Drop any file here to send it.</p><div className="scroll" ref={stick.ref} onScroll={stick.onScroll}>{list.map((e) => <div key={e.seq} className="line" style={{ borderColor: e.data.color }}><strong>{e.data.by}</strong> <small>{when(e.ts)}</small><div className="pre">{e.data.text}</div>{e.data.file && <button disabled={!live.can("files.download")} onClick={() => live.download(e.data.file).catch((x) => setErr(say(x)))}>{e.data.file.name}, {size(e.data.file.size)}</button>}</div>)}{!list.length && <p className="muted">No messages yet.</p>}</div>
    {err && <p className="bad">{err}</p>}<form className="row" onSubmit={(e) => { e.preventDefault(); if (t.trim()) live.cmd("say", { text: t }).then(() => { set(""); setErr(""); }, (x) => setErr(say(x))); }}><input className="grow" aria-label="Message" value={t} onChange={(e) => set(e.target.value)} placeholder="Message everyone" /><button type="button" className="ghost" onClick={async () => { const f = await pick("", true); void share(f); }}>File</button><button>Post</button></form>{up > 0 && <progress value={up} aria-label="Sending file" />}</div>;
}
