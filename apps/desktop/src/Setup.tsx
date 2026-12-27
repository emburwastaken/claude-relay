import { useCallback, useEffect, useRef, useState } from "react";
import { Live, choose, copyText, hasLocalHost, remember, remembered, shell, useLive, type Conn, type Device } from "./net";
import { Pal, mascot } from "./Pal";
import { Pointer } from "./Presence";
import { caps } from "./People";
import { TAILSCALE, invitePage, inviteText, shareLink, showText } from "./invitePage";
import { saveText, useAct } from "./ui";
import { useRoots } from "./Work";
import type { Prefs } from "./prefs";
import { themeNames } from "./themes";

export type Shell = { autostart: boolean; network: boolean; tailscale: "ready" | "missing" | "signed-out"; claude: string | null; claudeFound: boolean; downloads: string; user?: string };
export function useShell() {
  const [s, set] = useState<Shell | null>(null), [off, setOff] = useState(false);
  const load = useCallback(() => hasLocalHost() ? shell<Shell>("status").then(set, () => setOff(true)) : (setOff(true), Promise.resolve()), []);
  useEffect(() => { void load(); }, [load]);
  return { s, off, load };
}

/** The invitation, found anywhere in whatever was pasted. */
const findInvite = (t: string) => { const m = /(?:https?:\/\/)?([\w.-]+(?::\d+)?)\/?#([0-9a-f]{16,})/i.exec(t); return m && { host: m[1], code: m[2] }; };
export function Join({ onJoin, back, name, color }: { onJoin: (c: Conn) => void; back?: () => void; name?: string; color?: string }) {
  const [f, set] = useState({ text: findInvite(location.href) ? location.href : "", name: name ?? "", color: color ?? "#2f7f86" }), { act, busy, note } = useAct(), sh = useShell(), inv = findInvite(f.text);
  const go = () => act(async () => {
    if (!inv) throw new Error("There's no invite in that text. Copy your friend's whole message and paste it here.");
    const u = new URL("http://" + inv.host); if (!u.port) u.port = "47820";
    if (u.origin === location.origin && hasLocalHost()) throw new Error("That invite is for this PC. Send it to your friend instead.");
    if ((await remembered()).some((x) => x.base === u.origin) && !confirm("This PC has already joined that friend. Join again as a new device?")) return;
    const h = await fetch(u.origin + "/api/health", { signal: AbortSignal.timeout(8000) }).then((r) => r.json()).catch(() => null);
    if (h?.app !== "claude-relay") throw new Error("Your friend's PC didn't answer. Check that their Relay is open, that Tailscale is on for both of you, and that you accepted the PC they shared.");
    if (h.protocol !== 1) throw new Error("Your friend's Relay is a different version. Update both and try again.");
    const r = await fetch(u.origin + "/api/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: inv.code, name: f.name, color: f.color }) }), j = await r.json(); if (!r.ok) throw new Error(j.error);
    if (location.hash) history.replaceState(null, "", location.pathname); // the invite is used up
    await remember(u.origin, u.hostname, j.token); choose(u.origin); onJoin({ base: u.origin, token: j.token, host: false });
  });
  if (sh.s && sh.s.tailscale !== "ready") return <div><h1>Join a friend</h1><TailscaleCard sh={sh} /><HowItWorks joining />{back && <button type="button" className="ghost" onClick={back}>Back</button>}</div>;
  return <form onSubmit={(e) => { e.preventDefault(); void go(); }}><h1>Join a friend</h1>
    {f.text === location.href && inv ? <p className="good" role="status">Your invite is ready.</p> : <><label>Paste the message they sent you<textarea required autoFocus rows={4} value={f.text} onChange={(e) => set({ ...f, text: e.target.value })} /></label>{f.text && <p className={inv ? "good" : "muted"} role="status">{inv ? "Invite found" : "No invite found in that yet"}</p>}</>}
    {name === undefined && <label>Your name<input required maxLength={40} value={f.name} onChange={(e) => set({ ...f, name: e.target.value })} /></label>}{note}
    <div className="row"><button className="primary big" disabled={busy || !inv}>{busy ? "Joining" : "Join"}</button>{back && <button type="button" className="ghost" onClick={back}>Back</button>}</div><HowItWorks joining /></form>;
}
export function ShareFolders({ live }: { live: Live }) {
  const roots = useRoots(live), [p, set] = useState(""), { act, busy, note } = useAct();
  return <>{roots.map((r) => <div key={r.id} className="row"><span className="grow path">{r.path ?? r.name}</span><button onClick={() => { if (confirm(`Stop sharing ${r.name}? The folder itself isn't changed. Its builds are removed from Relay.`)) void act(() => live.api("POST", `/api/roots/${r.id}/remove`)); }}>Stop sharing</button></div>)}
    <form className="addroot" onSubmit={(e) => { e.preventDefault(); void act(() => live.api("POST", "/api/roots", { path: p })).then((ok) => ok && set("")); }}><label className="grow">Share a project folder<input value={p} onChange={(e) => set(e.target.value)} placeholder="Paste a full folder path" /></label>{hasLocalHost() && <button type="button" disabled={busy} onClick={() => void act(async () => { const { path } = await shell("pickFolder"); if (path) await live.api("POST", "/api/roots", { path }); })}>Browse</button>}<button disabled={busy || !p.trim()}>Share folder</button></form>{note}</>;
}
/** The whole thing in plain words, for whoever wants it. */
export function HowItWorks({ joining, watch }: { joining?: boolean; watch?: boolean }) {
  return <details className="how"><summary>How this works, and why it needs Tailscale</summary>
    <h3>Why Tailscale?</h3><p>Home internet blocks other PCs from reaching yours. That keeps strangers out, but it blocks your friend too. Tailscale is a free app that makes a private, encrypted link between just the PCs you choose. You both need it, and it has to stay on while you use Relay.</p>
    <p><a href={TAILSCALE} target="_blank" rel="noreferrer">Download Tailscale for Windows</a> or <a href="https://tailscale.com/download" target="_blank" rel="noreferrer">get it for another device</a>.</p>
    {watch ? <><h3>To use a friend's Claude</h3><ol><li>Both of you install Tailscale and sign in.</li><li>The first time, share this PC with them in Tailscale, so the add-on in their Claude can reach it.</li><li>Copy the steps and send them. They paste two things into Claude and click Allow everything.</li><li>Check that their number matches, then connect.</li><li>Their PC has to be on and awake, with the Claude app open and at least one Code chat open. You need Relay open here.</li></ol></>
      : joining ? <><h3>To join</h3><ol><li>Install Tailscale and sign in with any account it offers.</li><li>The first time, open the Tailscale link your friend sent and accept their PC. This lets your Tailscale see it.</li><li>Open their invite link, or paste their message here. Then click Join.</li><li>Tell your friend the number you see. It proves it's really you. They let you in.</li></ol></>
      : <><h3>To share your Claude</h3><ol><li>Install Tailscale and sign in with any account it offers.</li><li>The first time you invite someone, share this PC with them in Tailscale. This lets their Tailscale see it. They still can't get into Relay until you say yes.</li><li>Send them the invite. It works once, for one hour.</li><li>When they join, check that their number matches yours, then let them in.</li><li>Keep this PC awake and Relay open while they're using it. Stop sharing any time.</li></ol></>}</details>;
}
/** Gets Tailscale from "not installed" to connected with one button, and says why it's needed. */
export function TailscaleCard({ sh }: { sh: ReturnType<typeof useShell> }) {
  const { act, busy, note } = useAct(), s = sh.s, ready = s?.tailscale === "ready", opened = useRef(false), [step, setStep] = useState("");
  useEffect(() => { if (!s || ready) return; const t = setInterval(sh.load, 3000); return () => clearInterval(t); }, [!s, ready]);
  useEffect(() => { if (s?.tailscale === "signed-out" && !opened.current) { opened.current = true; void shell("openTailscale").catch(() => {}); } }, [s?.tailscale]);
  if (!s || ready) return null;
  const run = (label: string, action: string, done: string) => { setStep(label); void act(() => shell(action), done).finally(() => setStep("")); }, missing = s.tailscale === "missing";
  return <div className="ask"><h3>{missing ? "First, install Tailscale" : "First, sign in to Tailscale"}</h3>
    <p>It's a separate app, free for personal use, that makes a private, encrypted link between your PC and your friend's.</p>
    <p>Without it, home routers block the two PCs from reaching each other. Opening your router up instead would let strangers try to get in too.</p>
    {missing ? <button type="button" className="primary big" disabled={busy} onClick={() => run("Downloading", "installTailscale", "The installer is open. Follow it, then come back. This page moves on by itself.")}>{step || "Install Tailscale"}</button> : <button type="button" className="primary big" disabled={busy} onClick={() => run("Opening", "signInTailscale", "Finish in your browser. This page moves on by itself.")}>{step || "Sign in to Tailscale"}</button>}{note}{missing && <p className="muted">Button not working? <a href={TAILSCALE} target="_blank" rel="noreferrer">Download it yourself</a>.</p>}</div>;
}
export function NetworkToggle({ sh }: { sh: ReturnType<typeof useShell> }) {
  const { act, busy, note } = useAct(), s = sh.s, ready = s?.tailscale === "ready"; if (!s) return null;
  return <><TailscaleCard sh={sh} /><label className="opt"><input type="checkbox" disabled={busy || (!s.network && !ready)} checked={s.network} onChange={() => { if (!s.network || confirm("Friends will be disconnected. They can come back when you share again.")) void act(async () => { await shell("network", { on: !s.network }); await sh.load(); }); }} /><span>Let friends connect<small>People on your Tailscale network can ask to join. Each still needs your invite and your OK.</small></span></label>{note}</>;
}
/** Everything it takes to invite someone, one step at a time. */
export function Invite({ live, auto, watch }: { live: Live; auto?: boolean; watch?: boolean }) {
  useLive(live);
  const sh = useShell(), { act, busy, note } = useAct(), [addrs, setAddrs] = useState<string[]>([]), [people, setPeople] = useState<Device[]>([]), [sent, setSent] = useState(""), [share, setShare] = useState(""), asked = useRef(false);
  const remote = addrs.find((a) => !a.startsWith("127.")), pending = people.filter((d) => d.status === "pending"), friends = people.filter((d) => d.status === "active" && d.role !== "host" && d.caps.includes("chats.show") === !!watch);
  useEffect(() => { const f = () => { void live.api("GET", "/api/me").then((m) => setAddrs(m.addrs), () => {}); void live.api<Device[]>("GET", "/api/devices").then(setPeople, () => {}); }; f(); const t = setInterval(f, 3000); return () => clearInterval(t); }, [live, live.policy, live.events.length]);
  useEffect(() => { if (auto && sh.s?.tailscale === "ready" && !sh.s.network && !asked.current) { asked.current = true; void shell("network", { on: true }).then(sh.load, () => {}); } }, [sh.s]);
  const make = async () => { if (share.trim() && !shareLink(share)) throw new Error("That isn't a Tailscale share link. Copy it again from Tailscale, or clear the box."); const r = await live.api("POST", "/api/invites"), code = `http://${remote ?? addrs[0]}/#${r.code}`; setSent(code); return code; };
  const save = () => act(async () => { saveText("Join me in Relay.html", invitePage(live.me?.name === "Host" ? "" : live.me?.name ?? "", await make(), shareLink(share)), "text/html"); }, "Saved as Join me in Relay.html in your Downloads. Send that file to your friend.");
  const copy = () => act(async () => {
    const code = await make();
    await copyText(watch ? showText(code, shareLink(share)) : inviteText(code, shareLink(share))).catch(() => { throw new Error("Copying was blocked. Select the invite below and copy it yourself."); });
  }, watch ? "Copied. Send it to your friend." : "Copied. Send it to your friend. They can join from their browser, or in the Relay app.");
  const set = (d: Device, action: string) => act(() => live.api("POST", `/api/devices/${d.id}`, { action, caps: action === "approve" ? caps.map(([k]) => k) : undefined }));
  if (pending.length) return <>{pending.map((d) => d.caps.includes("chats.show") ? <div key={d.id} className="ask" role="alert"><h3>{d.name} wants to connect their Claude</h3><p>Ask them for the number on their screen. Is it this?</p><p className="verify">{d.verify}</p><p className="muted">You'll see their chats here. They get no access to your chats or this PC.</p><div className="row"><button type="button" className="primary big" disabled={busy} onClick={() => set(d, "approve")}>Yes, connect</button><button type="button" disabled={busy} onClick={() => set(d, "revoke")}>No</button></div></div> : <div key={d.id} className="ask" role="alert"><h3>{d.name} wants to join</h3><p>Ask them for the number on their screen. Is it this?</p><p className="verify">{d.verify}</p><p className="muted">They'll be able to read your Claude chats, edit folders you share, run builds and approve Claude's actions, which can run commands on this PC. You can limit or remove them any time.</p><div className="row"><button type="button" className="primary big" disabled={busy} onClick={() => set(d, "approve")}>Yes, let them in</button><button type="button" disabled={busy} onClick={() => set(d, "revoke")}>No</button></div></div>)}{note}</>;
  if (sh.s && sh.s.tailscale !== "ready") return <TailscaleCard sh={sh} />;
  if (sh.s && !sh.s.network && !auto) return <><p>Sharing is off, so nobody can connect.</p><button type="button" className="primary big" disabled={busy} onClick={() => act(async () => { await shell("network", { on: true }); await sh.load(); })}>Start sharing</button>{note}</>;
  return <>{friends.length > 0 && <p className="good" role="status">{watch ? "Connected: " : "Friends you let in: "}{friends.map((d) => d.name).join(", ")}</p>}
    {sh.s && !remote ? <p className="muted" role="status">Getting ready for your friend</p> : <>{sh.s && <details className="how" open={!friends.length}><summary>First time with this friend? Share your PC in Tailscale</summary><p>Their Tailscale can't see this PC until you share it. You only do this once for each friend.</p><ol><li><button type="button" onClick={() => void act(() => shell("shareTailscale"))}>Open Tailscale's website</button></li><li>Find this PC in the list. Open the menu at the end of its row and choose Share.</li><li>Choose Copy invite link, then Copy share link.</li><li><label>Paste it here, and Relay adds it to your invite<input value={share} onChange={(e) => setShare(e.target.value)} placeholder="Tailscale share link" /></label>{share && <p className={shareLink(share) ? "good" : "muted"} role="status">{shareLink(share) ? "Got it" : "That isn't a Tailscale link yet"}</p>}</li></ol></details>}
      <div className="row"><button type="button" className={friends.length ? "" : "primary big"} disabled={busy || !addrs.length} onClick={copy}>{watch ? sent ? "Copy new steps" : "Copy the steps for them" : sent ? "Copy a new invite" : friends.length ? "Invite someone else" : "Copy invite"}</button>{!watch && <button type="button" className="big" disabled={busy || !addrs.length} onClick={save}>Save as a page</button>}</div>{!watch && <p className="muted">Copy invite gives you a message to paste. Save as a page gives you a file with buttons and instructions, which opens before they have Tailscale.</p>}</>}{note}
    {sent && <><p role="status">Waiting for your friend. They'll show up here.</p><label className="muted">Invite<input readOnly value={sent} onFocus={(e) => e.target.select()} /></label></>}</>;
}
export function Looks({ prefs, setPrefs }: { prefs: Prefs; setPrefs: (p: Partial<Prefs>) => void }) {
  return <><label>Theme<select value={prefs.theme} onChange={(e) => setPrefs({ theme: e.target.value, custom: {} })}>{themeNames.map((t) => <option key={t}>{t}</option>)}</select></label><label>Text size<input type="range" min={80} max={160} step={5} value={prefs.scale} onChange={(e) => setPrefs({ scale: +e.target.value })} /></label>
    <label className="opt"><input type="checkbox" checked={prefs.motion === "reduced"} onChange={(e) => setPrefs({ motion: e.target.checked ? "reduced" : "system" })} /><span>Reduce motion</span></label>{mascot && <label className="opt"><input type="checkbox" checked={prefs.mascot} onChange={(e) => setPrefs({ mascot: e.target.checked })} /><span>Show the {mascot.name}</span></label>}</>;
}
export function PointerPick({ prefs, setPrefs, color, name }: { prefs: Prefs; setPrefs: (p: Partial<Prefs>) => void; color: string; name: string }) {
  return <fieldset><legend>Your cursor, as others see it</legend><div className="row shapes">{[["arrow", "Arrow"], ["caret", "Caret"], ["dot", "Dot"], ["ring", "Ring"], ...(mascot ? [[mascot.id, mascot.name]] : [])].map(([k, t]) => <label key={k} className="shape"><input type="radio" name="shape" checked={prefs.shape === k} onChange={() => setPrefs({ shape: k })} /><Pointer shape={k} color={color} size={prefs.pointerSize} outline={prefs.pointerOutline} />{t}</label>)}</div><p className="muted">Labelled {name || "with your name"}.</p></fieldset>;
}

type Saved = { step: number; role: "" | "host" | "join"; done: boolean; name?: string };
export const setupState = (): Saved => { try { return { step: 0, role: "", done: false, ...JSON.parse(localStorage.getItem("relay.setup") ?? "{}") }; } catch { return { step: 0, role: "", done: false }; } };
export const saveSetup = (s: Partial<Saved>) => localStorage.setItem("relay.setup", JSON.stringify({ ...setupState(), ...s }));

/** The mod installs itself. This says what is left to do, and nothing when there is nothing. */
export function InClaudeApp({ live, on, set }: { live: Live; on: boolean; set: (on: boolean) => void }) {
  const [s, load] = useState<{ available: boolean; installed: boolean; chats: number; restart: boolean } | null>(null);
  useEffect(() => { const f = () => live.api("GET", "/api/desk/setup").then(load, () => {}); void f(); const t = setInterval(f, 3000); return () => clearInterval(t); }, [live, on]);
  if (!s?.available) return null;
  return <><label className="opt"><input type="checkbox" checked={on} onChange={(e) => set(e.target.checked)} /><span>Show Relay in the Claude app<small>Relay installs its mod for you. In the Code tab you'll see who's here, their pointers, the shared draft and the discussion. Claude's own files aren't changed.</small></span></label>
    {on && (!s.installed ? <p className="bad">The mod couldn't be installed. Turn this off and on to try again.</p> : s.restart ? <div className="ask"><p><strong>Restart Claude to finish.</strong> Quit Claude from its tray icon and open it again. New chats already have Relay; chats that were open need the restart.</p></div> : <p className="muted" role="status">Working in {s.chats === 1 ? "1 open chat" : `${s.chats} open chats`}. Chats opened before Relay was installed need Claude restarted.</p>)}</>;
}
/** One line, only when Claude needs restarting. */
export function RestartHint({ live }: { live: Live }) {
  const [on, set] = useState(false);
  useEffect(() => { const f = () => live.api("GET", "/api/desk/setup").then((s) => set(s.on && s.restart), () => {}); void f(); const t = setInterval(f, 5000); return () => clearInterval(t); }, [live]);
  return on ? <p className="note"><strong>Restart Claude</strong> to see Relay in it: quit it from its tray icon, then open it again.</p> : null;
}
/** First run: one question, then one thing at a time. */
export function Setup({ live, prefs, finish }: { live: Live; prefs: Prefs; finish: (c?: Conn) => void }) {
  useLive(live);
  const [s, setS] = useState(setupState), sh = useShell(), [name, setName] = useState<string | null>(null), { act, busy, note } = useAct(), roots = useRoots(live);
  const shown = name ?? (live.me && live.me.name !== "Host" ? live.me.name : sh.s?.user ?? ""), color = live.me?.color ?? "#c2613f";
  const pickRole = (role: "" | "host" | "join") => { saveSetup({ role }); setS({ ...s, role }); };
  const start = (role: "host" | "join") => act(async () => { if (!shown.trim()) throw new Error("Enter your name first."); await live.api("POST", "/api/me", { name: shown.trim(), color }); pickRole(role); });
  const done = (c?: Conn) => { saveSetup({ role: "", done: true }); finish(c); };
  return <main className="gate"><div className="setup">
    {s.role === "" ? <><div className="hello"><img src="/icon.svg" alt="" width={64} height={64} /><Pal size={48} on={prefs.mascot} /></div><h1>Use Claude with a friend</h1>
      <label>Your name<input autoFocus maxLength={40} value={shown} onChange={(e) => setName(e.target.value)} /></label>{note}
      <button type="button" className="choice" disabled={busy || live.status !== "online"} onClick={() => start("host")}><strong>Share my Claude</strong><small>Your friend joins you. Pick this if Claude is on this PC.</small></button>
      <button type="button" className="choice" disabled={busy || live.status !== "online"} onClick={() => start("join")}><strong>Join a friend</strong><small>They sent you an invite. You don't need Claude.</small></button>
      <button type="button" className="choice" disabled={busy || live.status !== "online"} onClick={() => act(async () => { await live.api("POST", "/api/me", { name: shown.trim() || "Host", color }); sessionStorage.setItem("relay.friend", "1"); done(); })}><strong>Use a friend's Claude</strong><small>See their Claude Code chats and write in them from here.</small></button>
      <button type="button" className="ghost" onClick={() => done()}>Skip for now</button></>
      : s.role === "join" ? <><Join name={shown || "Friend"} color={color === "#c2613f" ? "#2f7f86" : color} back={() => pickRole("")} onJoin={done} /></>
      : <><h1>Share my Claude</h1><Invite live={live} auto /><HowItWorks />
        <details className="later"><summary>Share a project folder too{roots.length ? ` (${roots.length} shared)` : ""}</summary><ShareFolders live={live} /></details><RestartHint live={live} />
        <div className="row foot"><button type="button" className="ghost" onClick={() => { if (!s.done) void shell("network", { on: false }).catch(() => {}); pickRole(""); }}>Back</button><span className="grow" /><button type="button" onClick={() => done()}>Open Relay</button></div></>}
  </div></main>;
}
