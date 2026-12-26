import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { choose, hasLocalHost, remember, remembered, shell, type Conn, type Live, type Remembered } from "./net";
import { cleanPrefs, defaults, useUi, type Prefs } from "./prefs";
import { cleanCustom, contrast, resolveTheme, themeNames, tokens } from "./themes";
import { CheckUpdates } from "./Extras";
import { Creature } from "./Presence";
import { InClaudeApp, NetworkToggle, PointerPick, ShareFolders, useShell } from "./Setup";
import { Dialog, pick, saveText, size, useAct, when } from "./ui";

const Find = createContext("");
function Row({ k = "", children }: { k?: string; children: ReactNode }) { const f = useContext(Find); return !f || k.toLowerCase().includes(f) ? <>{children}</> : null; }
type BoolKey = { [K in keyof Prefs]: Prefs[K] extends boolean ? K : never }[keyof Prefs];
function Tick({ p, label, hint, needs = true }: { p: BoolKey; label: string; hint?: string; needs?: boolean }) {
  const { prefs, setPrefs } = useUi();
  return <Row k={label + (hint ?? "")}><label className="opt"><input type="checkbox" disabled={!needs} checked={prefs[p]} onChange={(e) => setPrefs({ [p]: e.target.checked })} /><span>{label}{hint && <small>{hint}</small>}</span></label></Row>;
}
const names: Record<string, string> = { bg: "Background", panel: "Side panels", raised: "Boxes and buttons", ink: "Text", muted: "Quiet text", line: "Borders", accent: "Accent", "on-accent": "Text on accent", ok: "Success", bad: "Errors" };
const reset = (keys: (keyof Prefs)[]) => Object.fromEntries(keys.map((k) => [k, defaults[k]])) as Partial<Prefs>;
const looks: (keyof Prefs)[] = ["theme", "scale", "custom", "density", "uiFont", "codeFont", "motion"], people: (keyof Prefs)[] = ["shape", "pointerSize", "pointerOutline", "sharePointer", "shareView", "showPointers", "pointerLabels", "plainPointers", "creature", "celebrate", "touch", "waves"], notes: (keyof Prefs)[] = ["nDecision", "nDone", "nMessage", "nBuild", "nJoin", "quiet", "quietFrom", "quietTo"];

function Appearance() {
  const { prefs, setPrefs } = useUi(), [adv, setAdv] = useState(Object.keys(prefs.custom).length > 0), { act, note } = useAct(), t = resolveTheme(prefs.theme, prefs.custom), c = { ...resolveTheme(prefs.theme).colors, ...prefs.custom };
  return <><Row k="theme colour dark light"><label>Theme<select value={prefs.theme} onChange={(e) => setPrefs({ theme: e.target.value, custom: {} })}>{themeNames.map((x) => <option key={x}>{x}</option>)}</select></label></Row>
    <Row k="text size zoom scale"><label>Text size, {prefs.scale}%<input type="range" min={80} max={160} step={5} value={prefs.scale} onChange={(e) => setPrefs({ scale: +e.target.value })} /></label></Row>
    <Row k="spacing density compact"><label>Spacing<select value={prefs.density} onChange={(e) => setPrefs({ density: e.target.value })}><option value="comfortable">Comfortable</option><option value="compact">Compact</option></select></label></Row>
    <Row k="motion animation"><label>Motion<select value={prefs.motion} onChange={(e) => setPrefs({ motion: e.target.value })}><option value="system">Follow Windows</option><option value="reduced">Reduced</option></select></label></Row>
    <Row k="font typeface code"><div className="row"><label className="grow">Interface font<input value={prefs.uiFont} placeholder="Hanken Grotesk" onChange={(e) => setPrefs({ uiFont: e.target.value })} /></label><label className="grow">Code font<input value={prefs.codeFont} placeholder="JetBrains Mono" onChange={(e) => setPrefs({ codeFont: e.target.value })} /></label></div></Row>
    <Row k="custom colours theme import export"><button aria-expanded={adv} onClick={() => setAdv(!adv)}>{adv ? "Hide custom colours" : "Customise colours"}</button>{adv && <><div className="swatches">{tokens.map((k) => <label key={k}>{names[k]}<input type="color" value={c[k]} onChange={(e) => setPrefs({ custom: { ...prefs.custom, [k]: e.target.value } })} /></label>)}</div>
      {t.readable ? <p className="muted">Text contrast is {contrast(c.ink, c.bg).toFixed(1)} to 1.</p> : <p className="bad" role="alert">These colours are too hard to read, so the original theme is showing. Raise the contrast between text and background.</p>}
      <div className="row"><button onClick={() => setPrefs({ custom: {} })}>Undo custom colours</button><button onClick={() => saveText("relay-theme.json", JSON.stringify({ relayTheme: 1, colors: c }, null, 2))}>Export theme</button><button onClick={() => act(async () => { const [f] = await pick(".json"); if (!f) return; const v = f.size < 20000 ? cleanCustom(JSON.parse(await f.text()).colors) : null; if (!v) throw new Error("That file isn't a Relay theme."); setPrefs({ custom: v }); })}>Import theme</button></div>{note}</>}</Row>
    <Row><button className="ghost" onClick={() => setPrefs(reset(looks))}>Reset appearance</button></Row></>;
}
function Together({ live }: { live: Live }) {
  const { prefs, setPrefs } = useUi();
  return <><Row k="cursor pointer shape"><PointerPick prefs={prefs} setPrefs={setPrefs} color={live.me?.color ?? "#c2613f"} name={live.me?.name ?? ""} /><label>Cursor size, {prefs.pointerSize}%<input type="range" min={70} max={160} step={10} value={prefs.pointerSize} onChange={(e) => setPrefs({ pointerSize: +e.target.value })} /></label></Row>
    <Tick p="pointerOutline" label="Outline my cursor" /><Tick p="sharePointer" label="Show others my cursor" /><Tick p="shareView" label="Show others which chat or file I'm in" hint="Hidden chats are never shown. Following needs this." />
    <h3>What I see</h3><Tick p="showPointers" label="Other people's cursors" /><Tick p="pointerLabels" label="Name labels on cursors" needs={prefs.showPointers} /><Tick p="plainPointers" label="Draw every cursor as a plain arrow" needs={prefs.showPointers} />
    <h3>Playful details</h3><Tick p="creature" label="Show the Creature" /><Tick p="celebrate" label="Celebrate successful builds" /><Tick p="touch" label="React when cursors touch" /><Tick p="waves" label="Show waves" /><Row><button className="ghost" onClick={() => setPrefs(reset(people))}>Reset presence</button></Row></>;
}
function Notify() {
  const { prefs, setPrefs } = useUi();
  return <><p className="muted">Shown by Windows while Relay isn't in front. They never include message text.</p><Tick p="nDecision" label="Claude needs a decision" /><Tick p="nDone" label="Claude finished a turn" /><Tick p="nMessage" label="New discussion messages" /><Tick p="nBuild" label="Builds finishing" /><Tick p="nJoin" label="Someone asks to join" /><Tick p="quiet" label="Quiet hours" />
    <Row k="quiet hours"><div className="row"><label>From<input type="time" disabled={!prefs.quiet} value={prefs.quietFrom} onChange={(e) => setPrefs({ quietFrom: e.target.value })} /></label><label>Until<input type="time" disabled={!prefs.quiet} value={prefs.quietTo} onChange={(e) => setPrefs({ quietTo: e.target.value })} /></label></div></Row><Row><button className="ghost" onClick={() => setPrefs(reset(notes))}>Reset notifications</button></Row></>;
}
function Connect({ live, setup, join, swap }: { live: Live; setup: () => void; join: () => void; swap: (c: Conn | null) => void }) {
  const sh = useShell(), [list, setList] = useState<Remembered[]>([]), { act, note } = useAct(), [dir, setDir] = useState<string | null>(null), load = () => remembered().then(setList, () => {});
  useEffect(() => { void load(); }, []);
  return <>{sh.s && <><Row k="start with windows startup tray"><label className="opt"><input type="checkbox" checked={sh.s.autostart} onChange={(e) => act(async () => { await shell("autostart", { on: e.target.checked }); await sh.load(); })} /><span>Start with Windows<small>Opens in the tray after you sign in.</small></span></label></Row><Row k="tailscale network friends hosting"><NetworkToggle sh={sh} /></Row></>}
    <Tick p="autoConnect" label="Reconnect to joined hosts automatically" /><Tick p="restore" label="Reopen my last tabs" />
    {sh.s && <Row k="download folder destination"><form className="addroot" onSubmit={(e) => { e.preventDefault(); void act(async () => { await shell("downloads", { path: dir }); setDir(null); await sh.load(); }, "Download folder changed"); }}><label className="grow">Download folder on this PC<input value={dir ?? sh.s.downloads} onChange={(e) => setDir(e.target.value)} /></label><button type="button" onClick={() => void act(async () => { const { path } = await shell("pickFolder", { for: "downloads" }); if (path) { await shell("downloads", { path }); setDir(null); await sh.load(); } })}>Browse</button><button disabled={dir === null}>Change</button></form></Row>}
    <Row k="workspace join friend host switch forget"><h3>Workspaces</h3>{hasLocalHost() && <div className="row"><span className="grow">This PC{live.conn.host ? ", open now" : ""}</span>{!live.conn.host && <button onClick={() => { choose(""); swap(null); }}>Open</button>}</div>}
      {list.map((r) => <div key={r.base} className="row"><span className="grow">{r.name}{live.conn.base === r.base ? ", open now" : ""}</span>{live.conn.base !== r.base && <button onClick={() => { choose(r.base); swap({ base: r.base, token: r.token, host: false }); }}>Open</button>}<button onClick={() => { if (confirm(`Forget ${r.name}? You'd need a new invitation to return.`)) void act(async () => { await remember(r.base, "", ""); await load(); if (live.conn.base === r.base) { choose(""); swap(null); } }); }}>Forget</button></div>)}<div className="row"><button onClick={join}>Join a friend's workspace</button><button onClick={setup}>Run setup again</button></div></Row>{note}</>;
}
type HostSet = { claudeApp: boolean; maxRuns: number; dailyBackup: boolean; keepBackups: number; keepLogsDays: number };
function Hosting({ live }: { live: Live }) {
  const [s, set] = useState<HostSet | null>(null), { act, note } = useAct();
  useEffect(() => { live.api("GET", "/api/settings").then(set, () => {}); }, [live]);
  const put = (p: Partial<HostSet>) => act(async () => set(await live.api("POST", "/api/settings", p)));
  return <><Row k="shared folders projects"><h3>Shared folders</h3><ShareFolders live={live} /></Row>{s && <><Row k="limit chats concurrency sessions"><label>Chats open in Relay at once<input type="number" min={1} max={10} value={s.maxRuns} onChange={(e) => +e.target.value && put({ maxRuns: +e.target.value })} /></label></Row>
    <Row k="claude app mod inside install restart"><InClaudeApp live={live} on={s.claudeApp} set={(claudeApp) => put({ claudeApp })} /></Row>
    <Row k="backup daily keep"><label className="opt"><input type="checkbox" checked={s.dailyBackup} onChange={(e) => put({ dailyBackup: e.target.checked })} /><span>Back up Relay's records daily</span></label></Row><Row k="backups keep logs days"><div className="row"><label>Daily backups to keep<input type="number" min={1} max={30} value={s.keepBackups} onChange={(e) => +e.target.value && put({ keepBackups: +e.target.value })} /></label><label>Days to keep build logs<input type="number" min={1} max={365} value={s.keepLogsDays} onChange={(e) => +e.target.value && put({ keepLogsDays: +e.target.value })} /></label></div></Row></>}{note}</>;
}
function Storage({ live }: { live: Live }) {
  const [s, set] = useState<any>(null), [list, setList] = useState<any[]>([]), [path, setPath] = useState(""), [staged, setStaged] = useState(false), { act, busy, note } = useAct();
  const load = () => Promise.all([live.api("GET", "/api/storage").then(set), live.api("GET", "/api/backups").then(setList)]);
  useEffect(() => { void load().catch(() => {}); }, [live]);
  const restore = (p: string) => { if (confirm("Restore this backup? Relay's records go back to that point: runs, discussion, drafts, folders and builds. Your current records are kept beside them. Claude's own chats, project files and who has access don't change.")) void act(async () => { await live.api("POST", "/api/restore", { path: p }); setStaged(true); }); };
  return <><Row k="storage space disk"><p>{s ? <>Downloads {size(s.downloads)}, build logs {size(s.logs)}, backups {size(s.backups)}, records {size(s.database)}. {size(s.free ?? 0)} free on this disk.</> : "Measuring"}</p><p className="muted path">{s?.folder}</p></Row>
    <Row k="backup restore transfer"><h3>Backups</h3><p className="muted">A backup holds Relay's records and stored downloads. It leaves out sign-ins, Claude's own chats and your project files.</p><button className="primary" disabled={busy} onClick={() => act(async () => { await live.api("POST", "/api/backups"); await load(); }, "Backed up and checked")}>Back up now</button>
      {list.map((b) => <div key={b.name} className="row"><span className="grow">{when(b.created)}{b.name.startsWith("daily") ? ", records only" : ""}, {size(b.size)}</span><button disabled={busy} onClick={() => restore(b.path)}>Restore</button></div>)}
      <form className="addroot" onSubmit={(e) => { e.preventDefault(); restore(path); }}><label className="grow">Restore from a file, such as one from another PC<input value={path} onChange={(e) => setPath(e.target.value)} placeholder="Full path to a backup .zip" /></label><button disabled={busy || !path.trim()}>Restore</button></form>
      {staged && <div className="ask"><p>The backup is checked and ready. It takes effect when Relay restarts, which stops any running chats.</p><button className="primary" onClick={() => act(() => shell("restart"), "Restarting")}>Restart now</button></div>}</Row>
    <Row k="search index rebuild"><h3>Search</h3><button disabled={busy} onClick={() => act(() => live.api("POST", "/api/search/rebuild"), "Rebuilding in the background")}>Rebuild message search</button></Row>{note}</>;
}
function Activity({ live }: { live: Live }) {
  const [l, set] = useState<any[]>([]); useEffect(() => { live.api("GET", "/api/audit").then(set, () => {}); }, [live]);
  return <><p className="muted">The last 300 actions that changed something or used access.</p><table><thead><tr><th>When</th><th>Who</th><th>Action</th><th>Result</th></tr></thead><tbody>{l.map((a, i) => <tr key={i}><td>{when(a.ts)}</td><td>{a.by}</td><td title={a.target}>{a.action}</td><td>{a.result}</td></tr>)}</tbody></table></>;
}
function Licenses() {
  const [t, set] = useState("");
  return <details onToggle={(e) => { if (e.currentTarget.open && !t) fetch("/notices.txt").then((r) => r.text()).then(set, () => set("The list couldn't be loaded.")); }}><summary>Open source licenses</summary><pre className="log">{t || "Loading"}</pre></details>;
}
function About() {
  const { prefs, setPrefs } = useUi(), [n, set] = useState(0), { act, note } = useAct();
  return <><Row k="about version"><p className="about" onClick={() => set(n + 1)}><img src="/icon.svg" alt="" width={44} height={44} />{n >= 5 && prefs.creature && <span title="Oogh"><Creature size={44} label="The Creature says Oogh" /></span>}</p><p>Claude Relay {__VERSION__}. An independent project, not made or endorsed by Anthropic.</p><CheckUpdates /><p className="muted">Relay sends no usage data. Fonts: Hanken Grotesk and JetBrains Mono, under the SIL Open Font License.</p><Licenses /></Row>
    <Row k="export import reset preferences settings"><h3>My preferences</h3><div className="row"><button onClick={() => saveText("relay-preferences.json", JSON.stringify({ relayPreferences: 1, ...prefs }, null, 2))}>Export</button><button onClick={() => act(async () => { const [f] = await pick(".json"); if (!f) return; const v = f.size < 50000 ? JSON.parse(await f.text()) : null; if (v?.relayPreferences !== 1) throw new Error("That file isn't a Relay preferences file."); setPrefs(cleanPrefs(v)); }, "Imported")}>Import</button><button onClick={() => { if (confirm("Reset your preferences? Drafts, chats, people and connections aren't touched.")) setPrefs(defaults); }}>Reset all preferences</button></div>{note}</Row></>;
}
function Profile({ live }: { live: Live }) {
  const [f, set] = useState({ name: live.me!.name, color: live.me!.color }), { act, busy, note } = useAct();
  return <Row k="profile name colour"><form onSubmit={(e) => { e.preventDefault(); void act(() => live.api("POST", "/api/me", f), "Profile saved"); }}><div className="row"><label className="grow">Name<input required maxLength={40} value={f.name} onChange={(e) => set({ ...f, name: e.target.value })} /></label><label>Colour<input type="color" value={f.color} onChange={(e) => set({ ...f, color: e.target.value })} /></label></div><button disabled={busy}>Save profile</button>{note}</form></Row>;
}
export function Settings({ live, close, setup, join, swap }: { live: Live; close: () => void; setup: () => void; join: () => void; swap: (c: Conn | null) => void }) {
  const { prefs, setPrefs } = useUi(), host = live.me?.role === "host", [tab, setTab] = useState("Appearance"), [find, setFind] = useState("");
  const tabs: [string, ReactNode][] = [["Appearance", <Appearance />], ...(live.me ? [["Profile", <Profile live={live} />] as [string, ReactNode]] : []), ["Presence", <Together live={live} />], ["Writing", <Row k="send key enter"><label>Send with<select value={prefs.sendKey} onChange={(e) => setPrefs({ sendKey: e.target.value })}><option value="mod">Ctrl+Enter</option><option value="enter">Enter, with Shift+Enter for a new line</option></select></label></Row>], ["Notifications", <Notify />], ["Startup and connections", <Connect live={live} setup={setup} join={join} swap={swap} />],
    ...(host ? [["Hosting", <Hosting live={live} />], ["Storage and backups", <Storage live={live} />], ["Activity", <Activity live={live} />]] as [string, ReactNode][] : []), ["About", <About />]];
  const f = find.trim().toLowerCase(), [adv, setAdv] = useState(false), basic = new Set(["Appearance", "Profile", "Startup and connections", "Hosting", "About"]);
  return <Dialog title="Settings" close={close} wide><div className="settings"><div className="side"><input type="search" aria-label="Search settings" placeholder="Search settings" value={find} onChange={(e) => setFind(e.target.value)} />{tabs.filter(([t]) => adv || basic.has(t) || t === tab).map(([t]) => <button key={t} className={!f && t === tab ? "item on" : "item"} aria-current={!f && t === tab ? "page" : undefined} onClick={() => { setFind(""); setTab(t); }}>{t}</button>)}<button className="ghost" onClick={() => setAdv(!adv)}>{adv ? "Show less" : "Show all settings"}</button></div>
    <div className="body"><Find.Provider value={f}>{f ? tabs.filter(([t]) => t !== "Activity").map(([t, x]) => <section key={t}>{x}</section>) : tabs.find(([t]) => t === tab)?.[1]}</Find.Provider></div></div></Dialog>;
}
declare const __VERSION__: string;
