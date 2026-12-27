// Relay inside the Claude app: the host's side of the mod. Everything real except the agent worker.
import { test, before, after } from "node:test"; import assert from "node:assert/strict"; import { spawn } from "node:child_process"; import { mkdtempSync, readFileSync, existsSync, writeFileSync, mkdirSync } from "node:fs"; import { tmpdir } from "node:os"; import path from "node:path"; import WebSocket from "ws"; import * as Y from "yjs";
const dir = mkdtempSync(path.join(tmpdir(), "relay-desk-")), S = "11111111-1111-4111-8111-111111111111", mod = path.join(dir, "link", "skills", "relay-link"); let child, base, host, link, guest, gid;
const boot = () => new Promise((res, rej) => { child = spawn("target/debug/relay-host.exe", ["--data", path.join(dir, "d"), "--port", "0", "--ui", dir, "--worker", "tests/integration/mock-worker.mjs", "--token-out", path.join(dir, "tok"), "--link", path.join(dir, "link")], { stdio: ["ignore", "pipe", "pipe"] }); child.stderr.on("data", (d) => rej(new Error(String(d)))); child.stdout.once("data", (d) => { base = "http://" + JSON.parse(d).addrs[0]; host = readFileSync(path.join(dir, "tok"), "utf8"); link = JSON.parse(readFileSync(path.join(dir, "link", "link.json"), "utf8")); res(); }); });
const call = async (h, method, p, body) => { const r = await fetch(base + p, { method, headers: { ...h, "content-type": "application/json" }, body: body && JSON.stringify(body) }); return { s: r.status, b: await r.json().catch(() => null) }; };
const api = (t, m, p, b) => call({ authorization: "Bearer " + t }, m, p, b), desk = (p, b, key = link.key) => call({ "x-relay-key": key }, "POST", "/api/desk/" + p, { session: S, ...b });
const poll = (o = {}) => desk("poll", { title: "T", state: "idle", version: "1.0.0", approvals: true, ...o });
before(async () => { await boot(); const inv = (await api(host, "POST", "/api/invites")).b, p = (await call({}, "POST", "/api/pair", { code: inv.code, name: "Sky", color: "#336699" })).b; guest = p.token; gid = p.device.id; await api(host, "POST", `/api/devices/${gid}`, { action: "approve" }); });
after(() => child.kill());

test("the mod installs itself, and Relay knows a restart is needed until Claude loads it", async () => {
  assert.ok(existsSync(path.join(mod, "hooks", "register.tsx"))); assert.deepEqual((await api(host, "GET", "/api/desk/setup")).b, { available: true, on: true, installed: true, chats: 0, restart: true });
  await poll(); assert.equal((await api(host, "GET", "/api/desk/setup")).b.restart, false);
  await poll({ version: "0.9.0" }); assert.equal((await api(host, "GET", "/api/desk/setup")).b.restart, true); await poll();
  assert.equal((await api(guest, "GET", "/api/desk/setup")).s, 403);
});
test("the mod's key opens only its own routes, and nobody else's token opens those", async () => {
  assert.equal((await desk("poll", {}, "nope")).s, 403); assert.equal((await call({ authorization: "Bearer " + host }, "POST", "/api/desk/poll", { session: S })).s, 403); assert.equal((await api(link.key, "GET", "/api/devices")).s, 401); assert.equal((await api(link.key, "GET", "/api/sessions")).s, 401);
});
test("a friend's draft reaches the chat while it waits, and taking it clears it once", async () => {
  const first = (await poll()).b; const w = new WebSocket(base.replace("http", "ws") + "/ws"); await new Promise((r) => w.on("open", r)); w.send(JSON.stringify({ t: "hello", token: guest, since: 0 })); await new Promise((r) => w.once("message", r));
  const d = new Y.Doc(); d.getText("t").insert(0, "try ten ticks"); const t0 = Date.now(), wait = poll({ mark: first.mark }); setTimeout(() => { w.send(JSON.stringify({ t: "presence", state: { view: "Lantern", nav: { kind: "chat", id: S } } })); w.send(JSON.stringify({ t: "doc", doc: "chat-" + S, update: Buffer.from(Y.encodeStateAsUpdate(d)).toString("base64") })); }, 300);
  let got = (await wait).b; if (!got.draft.text) got = (await poll({ mark: got.mark })).b; assert.equal(got.draft.text, "try ten ticks"); assert.deepEqual(got.draft.by, ["Sky"]); assert.equal(got.people[0].here, true); assert.ok(Date.now() - t0 < 2500);
  const [a, b] = await Promise.all([desk("do", { action: "take" }), desk("do", { action: "take" })]); assert.deepEqual([a.s, b.s].sort(), [200, 400]); assert.equal((await poll()).b.draft.text, ""); w.close(); await new Promise((r) => setTimeout(r, 200)); assert.equal((await poll()).b.people.length, 0);
});
test("friends answer permission requests only where the host allows it, first answer wins", async () => {
  await poll({ approvals: false }); assert.equal((await desk("ask", { tool: "Bash", input: { command: "ls" } })).b.off, true);
  await poll(); const wait = desk("ask", { tool: "Bash", input: { command: "ls" } }); await new Promise((r) => setTimeout(r, 200)); const chat = (await api(guest, "GET", "/api/desk")).b[0], id = chat.asks[0].id; assert.equal(chat.asks[0].input.command, "ls");
  await api(host, "POST", `/api/devices/${gid}`, { action: "approve", caps: ["chats.read"] }); assert.equal((await api(guest, "POST", "/api/desk/decide", { session: S, id, allow: true })).s, 403); await api(host, "POST", `/api/devices/${gid}`, { action: "approve" });
  const r = await Promise.all([1, 2].map(() => api(guest, "POST", "/api/desk/decide", { session: S, id, allow: true }))); assert.deepEqual(r.map((x) => x.s).sort(), [200, 400]); assert.deepEqual((await wait).b, { id, allow: true, by: "Sky", answers: null });
});
test("a request the host answered in Claude disappears for friends", async () => {
  const wait = desk("ask", { tool: "Write", input: {} }); await new Promise((r) => setTimeout(r, 150)); const id = (await api(guest, "GET", "/api/desk")).b[0].asks[0].id; await desk("ask", { id, cancel: true }); assert.equal((await wait).b.off, true); assert.equal((await api(guest, "POST", "/api/desk/decide", { session: S, id, allow: true })).s, 400);
});
test("a hidden chat shows friends nothing", async () => {
  await desk("do", { action: "share", on: false }); assert.deepEqual((await api(guest, "GET", "/api/desk")).b, []); assert.equal((await desk("ask", { tool: "Bash", input: {} })).b.off, true); assert.equal((await api(guest, "POST", "/api/desk/stop", { session: S })).s, 404); await desk("do", { action: "share", on: true });
});
test("stop reaches the chat once", async () => {
  assert.equal((await api(guest, "POST", "/api/desk/stop", { session: S })).s, 400); await poll({ state: "busy" }); assert.equal((await api(guest, "POST", "/api/desk/stop", { session: S })).s, 200); assert.equal((await poll({ state: "busy" })).b.stop, "Sky"); assert.equal((await poll({ state: "busy" })).b.stop, null);
});
test("a friend's message reaches this Claude once, and only while the host allows it", async () => {
  const say = (t = guest) => api(t, "POST", "/api/desk/send", { session: S, text: "try blue" }); const first = (await poll()).b; assert.equal((await say()).s, 400);
  const on = (await poll({ sends: true, mark: first.mark })).b, wait = poll({ sends: true, mark: on.mark }), t = Date.now(); await new Promise((r) => setTimeout(r, 200)); assert.equal((await api(guest, "GET", "/api/desk")).b[0].canSend, true); assert.equal((await say()).s, 200);
  const got = (await wait).b; assert.ok(Date.now() - t < 2000); assert.equal(got.send[0].text, "try blue"); assert.equal(got.send[0].by, "Sky"); assert.deepEqual((await poll({ sends: true, done: [got.send[0].id] })).b.send, []);
  await api(host, "POST", `/api/devices/${gid}`, { action: "approve", caps: ["chats.read"] }); assert.equal((await say()).s, 403); await api(host, "POST", `/api/devices/${gid}`, { action: "approve" }); await say(); assert.deepEqual((await poll({ sends: false })).b.send, []); assert.equal((await say()).s, 400);
});
test("turning it off removes only what Relay installed", async () => {
  writeFileSync(path.join(mod, "mine.txt"), "keep"); const other = path.join(dir, "link", "skills", "other"); mkdirSync(other); await api(host, "POST", "/api/settings", { claudeApp: false });
  assert.ok(!existsSync(path.join(mod, "hooks"))); assert.ok(existsSync(path.join(mod, "mine.txt"))); assert.ok(existsSync(other)); assert.ok(!existsSync(path.join(dir, "link", "link.json"))); assert.equal((await poll()).s, 403);
});
