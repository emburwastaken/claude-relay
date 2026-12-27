// Live proof: two real Claude chats with the add-on, one using the other over this PC's own Tailscale address. No Relay app.
// Uses a little plan usage in disposable folders. Needs addon's program: node tools/share-zip.mjs. Run: RELAY_CLAUDE_PATH=<claude.exe> node tests/live/share-proof.mjs
import { query } from "@anthropic-ai/claude-agent-sdk"; import { execFileSync } from "node:child_process"; import { mkdtempSync, readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs"; import { tmpdir } from "node:os"; import path from "node:path";
const dir = mkdtempSync(path.join(tmpdir(), "relay-share-")), nap = (n) => new Promise((r) => setTimeout(r, n)), base = "http://127.0.0.1:47821";
const until = async (f, label, ms = 60000) => { for (const t = Date.now(); Date.now() - t < ms; await nap(250)) { const v = await f(); if (v) return v; } throw new Error("timeout: " + label); }, say = (n, v = true) => { console.log((v ? "PASS " : "FAIL ") + n); if (!v) process.exitCode = 1; };
// Unpacked from the very zip people download. No one can click in an SDK session, so this disposable copy turns the clicks into commands. The real add-on has no such commands.
execFileSync("C:/Windows/System32/tar.exe", ["-xf", path.resolve("addon/relay-share.zip"), "-C", dir]); const mod = path.join(dir, "relay-share"), swap = (f, a, b) => { const p = path.join(mod, "hooks", f), s = readFileSync(p, "utf8"), c = s.replace(a, () => b); if (c === s) throw new Error("moved: " + a); writeFileSync(p, c); };
swap("share.ts", "live.invite = text\n  await show($, { status: 'ask', number: '', host: 'Your friend', isShown: false, isFull: false })", "live.invite = text\n  await connect($, true)");
swap("register.tsx", "    if (args) return", "    if (args.startsWith('test ')) return { text: await proof($, args.slice(5)) }\n    if (args) return"); swap("register.tsx", "friend, look, openPane", "friend, look, openPane, proof");
swap("friend.tsx", "export async function openPane", `export async function proof($: $, what: string): Promise<string> {
  const now = await read($, state), chat = now.chats.find(c => c.id === now.at)
  if (what === 'connect') { live.isOpen = true; await connect($) }
  else if (what === 'steps') { const got = await host<{ code: string }>($, 'POST', '/api/invites'); return 'STEPS ' + steps(\`http://\${await address($)}:\${PORT}/#\${got.data.code}\`, '') }
  else if (what === 'yes') await act($, () => host($, 'POST', \`/api/devices/\${now.waiting[0]!.id}\`, { action: 'approve' }))
  else if (what === 'allow') await answer($, chat!, chat!.asks[0]!, true)
  else if (what.startsWith('at ')) { live.readKey = ''; await set($, { at: now.chats.find(c => c.id.endsWith(what.slice(3)))?.id ?? '', lines: null }) }
  else if (what.startsWith('say ')) await send($, chat!, what.slice(4))
  live.isOpen = true
  return 'STATE ' + JSON.stringify(await read($, state))
}
export async function openPane`);
function chat(name) {
  const cwd = path.join(dir, name); mkdirSync(cwd); const log = [], q = []; let push; const send = (t) => { const m = { type: "user", message: { role: "user", content: t }, parent_tool_use_id: null, session_id: "" }; push ? (push(m), push = null) : q.push(m); };
  const s = query({ prompt: (async function* () { for (;;) yield await new Promise((r) => { q.length ? r(q.shift()) : (push = r); }); })(), options: { cwd, model: "claude-haiku-5-5", settingSources: [], plugins: [{ type: "local", path: mod }], permissionMode: "default", pathToClaudeCodeExecutable: process.env.RELAY_CLAUDE_PATH, stderr: () => {}, canUseTool: (n, i, o) => new Promise((r) => o.signal.addEventListener("abort", () => r({ behavior: "deny", message: "closed" }))) } });
  (async () => { try { for await (const m of s) log.push(m); } catch { /* closed */ } })();
  const run = async (t) => { const n = log.length; send("/friend " + t); return until(() => { const m = log.slice(n).find((x) => x.type === "assistant" && /relay-share: /.test(JSON.stringify(x.message.content))); return m && m.message.content.map((c) => c.text).join("").replace(/^[\s\S]*?relay-share: /, ""); }, name + " /friend " + t.slice(0, 20), 40000); };
  return { cwd, log, run, s };
}
const me = chat("me"), sky = chat("sky"), look = async () => JSON.parse((await me.run("test state")).replace(/^STATE /, ""));
try {
  const first = JSON.parse((await me.run("test connect")).replace(/^STATE /, "")); say("the add-on starts its own program: " + (first.note || "ready"), first.step === "invite" && !first.note);
  const text = await me.run("test steps"), link = /^\/friend (http\S+)$/m.exec(text)[1]; console.log(text.replace(/#\w+/, "#...")); say("the steps hold a working Tailscale link", /^http:\/\/100\./.test(link));
  await sky.run(link); const w = await until(async () => (await look()).waiting[0], "friend waiting"); say("the friend's number shows in the panel: " + /\d/.test(w.number)); await me.run("test yes");
  let c = await until(async () => { const s = await look(); return s.step === "chat" && s.chats.find((x) => x.live && s.at === x.id); }, "chat"); say("the friend's chat opens in the panel by itself");
  // Both people are this one PC here, so this chat is shared too. Pick the friend's.
  const his = sky.log.find((m) => m.session_id).session_id; await until(async () => (await look()).chats.some((x) => x.id.endsWith(his)), "his chat"); await me.run("test at " + his);
  await me.run("test say Reply with exactly the word lantern."); await until(async () => { const s = await look(); return s.lines?.some((l) => l.who === "claude" && /lantern/i.test(l.text)); }, "reply", 90000); say("a message starts the friend's Claude, and the reply shows in the panel");
  await me.run("test say Use the Write tool to create note.txt in the current directory containing exactly: relay ok. Then say done."); const a = await until(async () => { const s = await look(); return s.chats.find((x) => x.id === s.at)?.asks[0]; }, "request", 90000); say("the request shows in full: " + a.tool, /relay ok/.test(a.detail) && !existsSync(path.join(sky.cwd, "note.txt")));
  await me.run("test allow"); await until(() => existsSync(path.join(sky.cwd, "note.txt")), "file"); say("Allow runs it on the friend's side"); say("earlier chats are listed", (await look()).past.length > 0);
  me.s.close?.();
  const again = chat("me2"); const s = await until(async () => { const x = JSON.parse((await again.run("test state")).replace(/^STATE /, "")); return x.chats.some((y) => y.live) && x; }, "back by itself", 60000); say("a new chat connects again by itself", s.step === "chat"); await sky.run("stop"); again.s.close?.(); sky.s.close?.(); await nap(3000); say("with every chat closed, the program stops", !(await fetch(base + "/api/me").catch(() => null)));
} catch (e) { console.log("FAIL", e.message); for (const x of [me, sky]) console.log(JSON.stringify(x.log.filter((m) => m.type === "assistant").slice(-1)).slice(0, 700)); process.exitCode = 1; await sky.run("stop").catch(() => {}); } finally { me.s.close?.(); sky.s.close?.(); await nap(1500); process.exit(); }
