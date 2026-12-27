// Host policy and protocol tests. The host, storage and transport are real; the agent worker is a mock.
import { test, before, after } from "node:test"; import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process"; import net from "node:net"; import { createHash, randomUUID, randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os"; import path from "node:path"; import WebSocket from "ws"; import * as Y from "yjs";
const dir = mkdtempSync(path.join(tmpdir(), "relay-it-")), proj = path.join(dir, "project"), data = path.join(dir, "data");
mkdirSync(path.join(proj, ".claude"), { recursive: true });
const S1 = "11111111-1111-4111-8111-111111111111", S2 = "22222222-2222-4222-8222-222222222222";
let child, base, host, guest, guestId, root;
function boot() {
  return new Promise((res, rej) => {
    child = spawn("target/debug/relay-host.exe", ["--data", data, "--port", "0", "--ui", dir, "--worker", "tests/integration/mock-worker.mjs", "--token-out", path.join(dir, "token")], { stdio: ["ignore", "pipe", "pipe"] });
    child.stderr.on("data", (d) => rej(new Error(String(d))));
    child.stdout.once("data", (d) => { const j = JSON.parse(d); base = "http://" + j.addrs[0]; host = readFileSync(j.hostTokenFile, "utf8"); res(); });
  });
}
async function api(tok, method, p, body) {
  const r = await fetch(base + p, { method, headers: { authorization: "Bearer " + tok, "content-type": "application/json" }, body: body && JSON.stringify(body) });
  return { s: r.status, b: await r.json().catch(() => null) };
}
const cmd = (tok, type, args = {}, runId = "", id = randomUUID()) => api(tok, "POST", "/api/cmd", { id, type, runId, args });
function sock(token, since = 0) {
  const w = new WebSocket(base.replace("http", "ws") + "/ws"), msgs = [], waits = [];
  w.on("open", () => w.send(JSON.stringify({ t: "hello", token, since })));
  w.on("message", (d) => { const m = JSON.parse(d); msgs.push(m); for (const x of [...waits]) if (x.p(m)) { waits.splice(waits.indexOf(x), 1); x.r(m); } });
  return { w, msgs, tx: (m) => w.send(JSON.stringify(m)), closed: new Promise((r) => w.on("close", r)),
    until: (p, label = "message") => new Promise((r, j) => { const h = msgs.find(p); if (h) return r(h); const t = setTimeout(() => j(new Error("timeout: " + label)), 5000); waits.push({ p, r: (m) => { clearTimeout(t); r(m); } }); }) };
}
async function pairGuest(name = "Guest") {
  const { b: inv } = await api(host, "POST", "/api/invites");
  const r = await fetch(base + "/api/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: inv.code, name, color: "#336699" }) });
  return { inv, s: r.status, ...(await r.json()) };
}
before(async () => { await boot(); await api(host, "POST", "/api/settings", { maxRuns: 10 }); root = (await api(host, "POST", "/api/roots", { path: proj })).b.id; });
after(() => child.kill());

test("T01 pairing: pending until approved, single-use invite, same name is a different identity", async () => {
  const p = await pairGuest(); guest = p.token; guestId = p.device.id;
  assert.equal((await api(guest, "GET", "/api/sessions")).s, 403);
  const replay = await fetch(base + "/api/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: p.inv.code, name: "Host", color: "#336699" }) });
  assert.equal(replay.status, 403);
  assert.equal((await api(guest, "POST", `/api/devices/${guestId}`, { action: "approve" })).s, 403);
  assert.equal((await api(host, "POST", `/api/devices/${guestId}`, { action: "approve", caps: undefined })).s, 200);
  assert.equal((await api(guest, "GET", "/api/sessions")).b.sessions.length, 2);
  const impostor = await pairGuest("Guest");
  assert.equal((await api(impostor.token, "GET", "/api/sessions")).s, 403);
  assert.equal((await api("bogus", "GET", "/api/sessions")).s, 401);
});
test("guest can't submit input to Claude, and that capability can't be granted", async () => {
  await api(host, "POST", `/api/devices/${guestId}`, { action: "approve", caps: ["agent.submit", "admin", "chats.read", "collab", "discuss", "files.read", "files.write", "files.manage", "files.download", "agent.approve", "agent.stop", "chats.organize", "dev.build", "dev.git"] });
  assert.equal((await cmd(guest, "start", { root, text: "hi" })).s, 403);
  assert.equal((await cmd(guest, "send", { text: "hi" }, "x")).s, 403);
  assert.equal((await api(guest, "POST", "/api/invites")).s, 403);
});
test("T03 excluded chats are hidden from the guest everywhere", async () => {
  await api(host, "POST", `/api/sessions/${S2}/share`, { shared: false });
  assert.deepEqual((await api(guest, "GET", "/api/sessions")).b.sessions.map((s) => s.sessionId), [S1]);
  assert.equal((await api(guest, "GET", `/api/sessions/${S2}/messages`)).s, 404);
  assert.equal((await api(guest, "POST", "/api/export", { sessionId: S2, format: "md" })).s, 404);
  assert.equal((await api(guest, "GET", `/api/sessions/${S1}/messages`)).b.messages.length, 2);
});
test("T05 duplicate command returns its receipt instead of running twice", async () => {
  const id = randomUUID(); const a = await cmd(host, "say", { text: "once" }, "", id), b = await cmd(host, "say", { text: "once" }, "", id);
  assert.equal(b.b.duplicate, true); assert.equal(b.b.result, a.b.result);
  const s = sock(guest); await s.until((m) => m.t === "ready");
  assert.equal(s.msgs.filter((m) => m.kind === "discussion" && m.data.text === "once").length, 1); s.w.close();
});
test("T06 concurrent approvals resolve once; guest text never reaches Claude", async () => {
  const s = sock(guest); await s.until((m) => m.t === "ready");
  const run = (await cmd(host, "start", { root, text: "go" })).b.result.runId;
  const rq = await s.until((m) => m.kind === "request" && m.run === run); const args = { requestId: rq.data.requestId, behavior: "deny", message: "INJECTED", answers: { a: "INJECTED" } };
  const rs = await Promise.all([cmd(guest, "decide", args, run), cmd(guest, "decide", args, run), cmd(guest, "decide", { ...args, behavior: "allow" }, run)]);
  assert.deepEqual(rs.map((r) => r.s).sort(), [200, 409, 409]);
  const echo = await s.until((m) => m.kind === "message" && m.run === run); assert.ok(!JSON.stringify(echo).includes("INJECTED"));
  const q = (await cmd(host, "start", { root, text: "ask" })).b.result.runId; const ask = await s.until((m) => m.kind === "request" && m.run === q);
  assert.equal((await cmd(guest, "decide", { requestId: ask.data.requestId, behavior: "allow", answers: { x: "y" } }, q)).s, 409);
  assert.equal((await cmd(host, "decide", { requestId: ask.data.requestId, behavior: "allow", answers: { x: "y" } }, q)).s, 200); s.w.close();
});
test("T08 shared draft merges concurrent edits and concurrent Send submits once", async () => {
  const mk = async (tok) => { const s = sock(tok), d = new Y.Doc(); await s.until((m) => m.t === "ready"); s.tx({ t: "doc_open", doc: "d1" }); await s.until((m) => m.t === "doc");
    s.w.on("message", (x) => { const m = JSON.parse(x); if (m.t === "doc") Y.applyUpdate(d, Buffer.from(m.update, "base64"), "net"); });
    d.on("update", (u, o) => { if (o !== "net") s.tx({ t: "doc", doc: "d1", update: Buffer.from(u).toString("base64") }); }); return { s, d, t: d.getText("t") }; };
  const a = await mk(host), b = await mk(guest);
  a.t.insert(0, "héllo 👋🏽 "); b.t.insert(0, "日本語 "); await new Promise((r) => setTimeout(r, 400));
  assert.equal(a.t.toString(), b.t.toString()); assert.ok(a.t.toString().includes("👋🏽") && a.t.toString().includes("日本語"));
  const rs = await Promise.all([cmd(host, "start", { root, draft: "d1" }), cmd(host, "start", { root, draft: "d1" })]);
  assert.deepEqual(rs.map((r) => r.s).sort(), [200, 409]);
  const run = rs.find((r) => r.s === 200).b.result.runId, p = await a.s.until((m) => m.kind === "prompt" && m.run === run);
  assert.deepEqual([...p.data.authors].sort(), ["Guest", "Host"]); await new Promise((r) => setTimeout(r, 200)); assert.equal(b.t.toString(), "");
  a.s.w.close(); b.s.w.close();
});
test("T09 presence identity comes from the host, not the client", async () => {
  const a = sock(host), b = sock(guest); await a.until((m) => m.t === "ready"); await b.until((m) => m.t === "ready");
  b.tx({ t: "presence", name: "Host", device: "fake", state: { view: "x" } });
  const p = await a.until((m) => m.t === "presence"); assert.equal(p.name, "Guest"); assert.equal(p.device, guestId);
  b.w.close(); await a.until((m) => m.t === "presence" && m.state === null, "departure"); a.w.close();
});
test("T10/T12 file conflicts, containment and protected files", async () => {
  writeFileSync(path.join(proj, "a.txt"), "one"); writeFileSync(path.join(proj, ".env"), "SECRET=1"); writeFileSync(path.join(dir, "outside.txt"), "no");
  const f = (await api(guest, "GET", `/api/file?root=${root}&path=a.txt`)).b; writeFileSync(path.join(proj, "a.txt"), "external");
  assert.equal((await api(guest, "PUT", "/api/file", { root, path: "a.txt", text: "mine", base: f.hash })).s, 409);
  assert.equal(readFileSync(path.join(proj, "a.txt"), "utf8"), "external");
  for (const p of ["../outside.txt", "..%5Coutside.txt", "a.txt:ads"]) assert.equal((await api(guest, "GET", `/api/file?root=${root}&path=${p}`)).s, 400);
  assert.equal((await api(guest, "GET", `/api/file?root=${root}&path=.env`)).s, 404);
  assert.ok(!(await api(guest, "GET", `/api/files?root=${root}`)).b.entries.some((e) => e.name === ".env"));
  for (const p of ["CLAUDE.md", ".claude/settings.json", ".mcp.json"]) assert.equal((await api(guest, "PUT", "/api/file", { root, path: p, text: "x" })).s, 403);
  assert.ok(!existsSync(path.join(proj, "CLAUDE.md")));
});
test("T11 published download is immutable, resumable and hash-verified", async () => {
  const v1 = randomBytes(3_000_000); writeFileSync(path.join(proj, "möd 1.jar"), v1);
  const art = (await api(guest, "POST", "/api/publish", { root, path: "möd 1.jar" })).b; writeFileSync(path.join(proj, "möd 1.jar"), "newer build");
  const t = (await api(guest, "POST", `/api/artifacts/${art.id}/ticket`)).b;
  const first = await fetch(base + t.url, { headers: { range: "bytes=0-999999" } }); assert.equal(first.status, 206);
  const rest = await fetch(base + t.url, { headers: { range: "bytes=1000000-", "if-range": first.headers.get("etag") } });
  const got = Buffer.concat([Buffer.from(await first.arrayBuffer()), Buffer.from(await rest.arrayBuffer())]);
  assert.equal(createHash("sha256").update(got).digest("hex"), art.sha256); assert.ok(got.equals(v1));
  const changed = await fetch(base + t.url, { headers: { range: "bytes=5-", "if-range": '"other"' } }); assert.equal(changed.status, 200); await changed.arrayBuffer();
  assert.equal((await fetch(base + t.url, { headers: { range: "bytes=9999999-" } })).status, 416);
});
test("chat export downloads with its content", async () => {
  const x = (await api(guest, "POST", "/api/export", { sessionId: S1, format: "md" })).b, t = (await api(guest, "POST", `/api/artifacts/${x.id}/ticket`)).b;
  assert.match(await (await fetch(base + t.url)).text(), /## Claude\n\nhi/);
});
// --- version 1.0 features ---
async function openDoc(tok, body) {
  const s = sock(tok), d = new Y.Doc(), r = (await api(tok, "POST", "/api/filedoc", body)).b; await s.until((m) => m.t === "ready");
  s.w.on("message", (x) => { const m = JSON.parse(x); if (m.t === "doc" && m.doc === r.doc) Y.applyUpdate(d, Buffer.from(m.update, "base64"), "net"); });
  d.on("update", (u, o) => { if (o !== "net") s.tx({ t: "doc", doc: r.doc, update: Buffer.from(u).toString("base64") }); });
  s.tx({ t: "doc_open", doc: r.doc }); await s.until((m) => m.t === "doc" && m.doc === r.doc, "file document"); return { s, d, t: d.getText("t"), r };
}
const nap = (n) => new Promise((r) => setTimeout(r, n));
test("T10 two people coedit a file; line endings survive; disk changes never lose edits", async () => {
  const f = path.join(proj, "co.txt"); writeFileSync(f, "alpha\r\nbeta\r\n");
  const [a, b] = await Promise.all([openDoc(host, { root, path: "co.txt" }), openDoc(guest, { root, path: "co.txt" })]);
  assert.equal(a.r.doc, b.r.doc); await nap(200); assert.equal(a.t.toString(), "alpha\nbeta\n");
  a.t.insert(0, "H "); b.t.insert(b.t.length, "guest 👋\n"); await nap(400); assert.equal(a.t.toString(), b.t.toString());
  assert.equal((await api(guest, "POST", "/api/filedoc/save", { doc: a.r.doc })).s, 200); assert.equal(readFileSync(f, "utf8"), "H alpha\r\nbeta\r\nguest 👋\r\n");
  writeFileSync(f, "H alpha\r\nBETA\r\nguest 👋\r\n"); const st = (await api(host, "GET", "/api/filedoc?doc=" + a.r.doc)).b; assert.equal(st.conflict, false); await nap(300); assert.match(b.t.toString(), /BETA/);
  a.t.insert(0, "unsaved "); await nap(200); writeFileSync(f, "outside"); const c = (await api(host, "GET", "/api/filedoc?doc=" + a.r.doc)).b; assert.equal(c.conflict, true); assert.match(a.t.toString(), /^unsaved/);
  assert.equal((await api(host, "POST", "/api/filedoc/save", { doc: a.r.doc })).s, 409); assert.equal(readFileSync(f, "utf8"), "outside");
  writeFileSync(f, "outside again"); assert.equal((await api(host, "POST", "/api/filedoc/save", { doc: a.r.doc, resolve: "ours", disk: c.disk })).s, 409, "keeping ours replaces only the version that was shown");
  assert.equal((await api(host, "POST", "/api/filedoc/save", { doc: a.r.doc, resolve: "disk" })).s, 200); await nap(300); assert.equal(b.t.toString(), "outside again"); a.s.w.close(); b.s.w.close();
});
test("T02/T12 a viewer can't change files or read documents outside its role through any route", async () => {
  const p = await pairGuest("Viewer"); await api(host, "POST", `/api/devices/${p.device.id}`, { action: "approve", caps: ["chats.read", "files.read", "files.download", "discuss"] });
  const v = await openDoc(p.token, { root, path: "co.txt" }), before = (await openDoc(host, { root, path: "co.txt" })); assert.equal(v.r.canWrite, false);
  v.t.insert(0, "ATTACK"); await nap(300); assert.ok(!before.t.toString().includes("ATTACK"));
  for (const [m, u, b] of [["POST", "/api/filedoc/save", { doc: v.r.doc }], ["POST", "/api/fileop", { op: "delete", root, path: "co.txt" }], ["POST", `/api/upload?root=${root}&path=x.txt`, {}], ["POST", "/api/builds/x/start"], ["POST", "/api/git/commit", { root, paths: ["co.txt"], message: "x" }], ["POST", `/api/organize/${S1}`, { pinned: true }], ["GET", "/api/builds"], ["GET", "/api/audit"], ["GET", "/api/joined"], ["POST", "/api/backups"], ["POST", "/api/shell", { action: "status" }], ["POST", "/api/settings", { maxRuns: 1 }], ["POST", "/api/builds", { root, name: "x", command: "calc", outputs: "*" }]])
    assert.equal((await api(p.token, m, u, b)).s, 403, u);
  writeFileSync(path.join(proj, ".env"), "SECRET=1"); const e = (await api(host, "POST", "/api/filedoc", { root, path: ".env" })).b; assert.equal(e.private, true);
  assert.equal((await api(guest, "GET", "/api/filedoc?doc=" + e.doc)).s, 404); const g = sock(guest); await g.until((m) => m.t === "ready"); g.tx({ t: "doc_open", doc: e.doc }); await nap(300); assert.ok(!g.msgs.some((m) => m.t === "doc")); g.w.close();
  const art = (await api(host, "POST", "/api/publish", { root, path: ".env" })).b; assert.ok(!(await api(guest, "GET", "/api/artifacts")).b.some((x) => x.id === art.id)); assert.equal((await api(guest, "POST", `/api/artifacts/${art.id}/ticket`)).s, 404);
  v.s.w.close(); before.s.w.close();
});
const put = (tok, u, body) => fetch(base + u, { method: "POST", headers: { authorization: "Bearer " + tok }, body });
test("T11 uploads, conflicts, renames and recoverable deletion", async () => {
  const bytes = randomBytes(6_000_000), u = `/api/upload?root=${root}&path=${encodeURIComponent("up 日本.bin")}`;
  assert.equal((await put(guest, u, bytes)).status, 200); assert.ok(readFileSync(path.join(proj, "up 日本.bin")).equals(bytes));
  assert.equal((await put(guest, u, "x")).status, 409); assert.equal((await put(guest, u + "&replace=true", "new")).status, 200); assert.equal(readFileSync(path.join(proj, "up 日本.bin"), "utf8"), "new");
  assert.equal((await put(guest, `/api/upload?root=${root}&path=CLAUDE.md`, "x")).status, 403); assert.equal((await put(guest, `/api/upload?root=${root}&path=..%2Fx`, "x")).status, 400);
  const op = (op, path, to) => api(guest, "POST", "/api/fileop", { op, root, path, to }); assert.equal((await op("mkdir", "sub")).s, 200);
  assert.equal((await op("rename", "up 日本.bin", "sub/moved.bin")).s, 200); assert.equal((await op("rename", "sub/moved.bin", "co.txt")).s, 409); assert.equal((await op("rename", "co.txt", ".claude/settings.json")).s, 403);
  writeFileSync(path.join(proj, "sub", "id_rsa"), "k"); assert.equal((await op("delete", "sub")).s, 403); assert.equal((await op("delete", "")).s, 400);
  assert.equal((await op("delete", "sub/moved.bin")).s, 200); assert.ok(!existsSync(path.join(proj, "sub", "moved.bin")));
});
test("folder archives leave out secrets and dependency folders", async () => {
  mkdirSync(path.join(proj, "node_modules")); writeFileSync(path.join(proj, "node_modules", "big.js"), "x");
  const z = (await api(host, "POST", "/api/archive", { root, path: "" })).b, t = (await api(host, "POST", `/api/artifacts/${z.id}/ticket`)).b, b = Buffer.from(await (await fetch(base + t.url)).arrayBuffer()).toString("latin1");
  assert.ok(b.startsWith("PK") && b.includes("co.txt")); for (const n of [".env", "id_rsa", "big.js"]) assert.ok(!b.includes(n), n);
});
test("T15 builds publish only fresh output, fail honestly and stop only themselves", async () => {
  const mk = async (name, command, outputs) => (await api(host, "POST", "/api/builds", { root, name, command, outputs })).b.id, s = sock(guest); await s.until((m) => m.t === "ready");
  const go = async (id) => { const r = await api(guest, "POST", `/api/builds/${id}/start`); assert.equal(r.s, 200); return r.b.id; }, end = (id) => s.until((m) => m.kind === "build" && m.data.id === id && m.data.state !== "running", "build end");
  const get = async (id) => (await api(guest, "GET", "/api/builds")).b.builds.find((x) => x.id === id);
  writeFileSync(path.join(proj, "old.jar"), "old"); await nap(50);
  const good = await go(await mk("good", "echo hello& echo made> made.jar", "*.jar")); await end(good); const g = await get(good); assert.equal(g.state, "succeeded"); assert.deepEqual(g.outputs.map((o) => o.name), ["made.jar"]);
  assert.match((await api(guest, "GET", `/api/builds/${good}/log`)).b.text, /hello/);
  const none = await go(await mk("stale", "echo nothing", "*.jar")); await end(none); assert.equal((await get(none)).state, "no output");
  const bad = await go(await mk("bad", "echo x> made.jar& exit /b 3", "*.jar")); await end(bad); assert.equal((await get(bad)).state, "failed"); assert.deepEqual((await get(bad)).outputs, []);
  const slow = await mk("slow", "ping -n 60 127.0.0.1", "*.jar"), id = await go(slow); await nap(600); assert.equal((await api(guest, "POST", `/api/builds/${slow}/start`)).s, 409);
  await api(guest, "POST", `/api/builds/${id}/cancel`); await end(id); assert.equal((await get(id)).state, "cancelled");
  assert.equal((await api(host, "POST", "/api/builds", { root, name: "x", command: "x", outputs: "../*.jar" })).s, 400); s.w.close();
});
test("Git status, diff and a commit that leaves other staged work alone", async () => {
  const g = (...a) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.invalid", ...a], { cwd: proj, stdio: "pipe" }).toString();
  g("init"); g("config", "user.name", "T"); g("config", "user.email", "t@example.invalid"); g("add", "co.txt"); g("commit", "-m", "one"); writeFileSync(path.join(proj, "co.txt"), "changed\n"); g("add", "a.txt");
  const st = (await api(guest, "GET", "/api/git?root=" + root)).b; assert.equal(st.repo, true); assert.ok(st.changes.some((c) => c.path === "co.txt")); assert.ok(!st.changes.some((c) => /env|id_rsa/.test(c.path)));
  assert.match((await api(guest, "GET", `/api/git/diff?root=${root}&path=co.txt`)).b.diff, /\+changed/); assert.equal((await api(guest, "GET", `/api/git/diff?root=${root}&path=.env`)).s, 404);
  assert.equal((await api(guest, "POST", "/api/git/commit", { root, paths: ["co.txt"], message: "two" })).s, 200); assert.equal(g("show", "--name-only", "--format=").trim(), "co.txt"); assert.match(g("status", "--porcelain"), /A  a\.txt/);
});
test("message search covers text, reports coverage and hides hidden chats", async () => {
  let r; for (let i = 0; i < 40; i++) { r = (await api(host, "GET", "/api/search?q=antenna")).b; if (r.indexed === 2) break; await nap(250); }
  assert.equal(r.hits.length, 2); const g = (await api(guest, "GET", "/api/search?q=wobb")).b; assert.equal(g.hits.length, 1);
  const h = (await api(guest, "GET", "/api/search?q=antenna")).b; assert.deepEqual(h.hits.map((x) => x.session), [S1]); assert.equal(h.total, 1); assert.equal((await api(guest, "GET", "/api/search?q=" + encodeURIComponent('" OR (*'))).s, 200);
});
test("original attachments, organising and draft attachments", async () => {
  const a = (await api(guest, "POST", `/api/sessions/${S1}/attachment`, { uuid: "u1", index: "0" })).b; assert.ok(!/[\\/:]/.test(a.name)); assert.equal((await api(guest, "POST", `/api/sessions/${S2}/attachment`, { uuid: "u1", index: "0" })).s, 404); assert.equal((await api(guest, "POST", `/api/sessions/${S1}/attachment`, { uuid: "u1", index: "9" })).s, 400);
  assert.equal((await api(guest, "POST", `/api/organize/${S1}`, { pinned: true, title: "Antenna work" })).s, 200); const s0 = (await api(host, "GET", "/api/sessions")).b.sessions.find((x) => x.sessionId === S1); assert.equal(s0.customTitle, "Antenna work"); assert.equal(s0.pinned, true); assert.equal((await api(guest, "POST", `/api/organize/${S2}`, { pinned: true })).s, 404);
  const bin = await (await put(guest, "/api/attach?name=mod.jar", Buffer.from([0, 1, 2]))).json(); assert.equal((await put(guest, "/api/attach?name=e.txt", "")).status, 400); const f = await (await put(guest, "/api/attach?name=notes.txt", "hello file")).json();
  const w = sock(guest), d = new Y.Doc(); await w.until((m) => m.t === "ready"); d.on("update", (u) => w.tx({ t: "doc", doc: "att", update: Buffer.from(u).toString("base64") })); d.getText("t").insert(0, "see file"); d.getArray("files").push([f.id, bin.id, "made-up-id"]); await nap(300);
  const run = (await cmd(host, "start", { root, draft: "att" })).b.result.runId, m = await w.until((x) => x.kind === "message" && x.run === run); assert.equal(m.data.content[0].text, "notes.txt|text/plain|10");
  assert.equal((await cmd(guest, "say", { text: "", file: bin.id })).s, 200); const said = await w.until((x) => x.kind === "discussion" && x.data.file); assert.equal(said.data.file.name, "mod.jar"); w.w.close();
});
test("T14/T23 backups hold no credentials and restoring can't bring access back", async () => {
  const p = await pairGuest("Removed later"); await api(host, "POST", `/api/devices/${p.device.id}`, { action: "approve" });
  await api(host, "POST", "/api/joined", { base: "http://100.64.0.1:47820", name: "Pal", token: "TOPSECRETTOKEN" }); assert.equal((await api(host, "GET", "/api/joined")).b[0].token, "TOPSECRETTOKEN");
  const r = (await api(host, "POST", "/api/backups")).b.path; assert.ok(existsSync(r)); for (const f of [readFileSync(path.join(data, "relay.db")), readFileSync(path.join(data, "host.token"))]) { assert.ok(!f.includes("TOPSECRETTOKEN")); assert.ok(!f.includes(host)); }
  await cmd(host, "say", { text: "after backup" }); await api(host, "POST", `/api/devices/${p.device.id}`, { action: "revoke" });
  const broken = path.join(dir, "broken.zip"), b = readFileSync(r); b[Math.floor(b.length / 2)] ^= 0xff; writeFileSync(broken, b); assert.equal((await api(host, "POST", "/api/restore", { path: broken })).s, 400);
  assert.equal((await api(host, "POST", "/api/restore", { path: r })).s, 200); child.kill(); await new Promise((x) => child.once("exit", x)); await boot();
  assert.equal((await api(p.token, "GET", "/api/sessions")).s, 403); assert.equal((await api(guest, "GET", "/api/sessions")).s, 200); const s = sock(host); await s.until((m) => m.t === "ready"); assert.ok(!s.msgs.some((m) => m.data?.text === "after backup")); assert.ok(s.msgs.some((m) => m.data?.text === "once")); s.w.close();
  assert.ok((await api(guest, "GET", "/api/sessions")).b.sessions.every((x) => x.sessionId !== S2));
});
test("T20 slow, lossy link: edits and commands still arrive once", async (t) => {
  // A local proxy adds 60 to 180 ms each way and cuts every connection twice.
  const u = new URL(base), socks = new Set(); let cuts = 0;
  const px = net.createServer((c) => { const o = net.connect(u.port, u.hostname); socks.add(c); const pipe = (x, y) => { let at = 0; x.on("data", (d) => { at = Math.max(at, Date.now() + 60 + Math.random() * 120); setTimeout(() => y.writable && y.write(d), at - Date.now()); }); x.on("close", () => setTimeout(() => y.destroy(), 200)); x.on("error", () => {}); }; pipe(c, o); pipe(o, c); });
  await new Promise((r) => px.listen(0, "127.0.0.1", r)); const via = "http://127.0.0.1:" + px.address().port, seen = []; let since = 0, stop = false; t.after(() => { stop = true; for (const c of socks) c.destroy(); px.close(); });
  const live = () => { const w = new WebSocket(via.replace("http", "ws") + "/ws"); w.on("open", () => w.send(JSON.stringify({ t: "hello", token: guest, since }))); w.on("error", () => {}); w.on("message", (x) => { const m = JSON.parse(x); if (m.t === "event" && m.seq > since) { since = m.seq; seen.push(m); } }); w.on("close", () => !stop && setTimeout(live, 100)); return w; }; live();
  for (let i = 0; i < 20; i++) { await cmd(host, "say", { text: "n" + i }); await nap(60); if (i === 6 || i === 13) { cuts++; for (const c of socks) c.destroy(); socks.clear(); } } await nap(1500);
  const got = seen.filter((m) => /^n\d+$/.test(m.data?.text ?? "")).map((m) => m.data.text); assert.equal(cuts, 2); assert.deepEqual(got, Array.from({ length: 20 }, (_, i) => "n" + i));
});
test("T13 worker crash marks sessions interrupted and later work still runs", async () => {
  const s = sock(host); await s.until((m) => m.t === "ready"); const r = await cmd(host, "start", { root, text: "crash" });
  await s.until((m) => m.kind === "run_state" && m.data.state === "interrupted"); assert.ok([200, 409].includes(r.s));
  assert.equal((await cmd(host, "start", { root, text: "after" })).s, 200); s.w.close();
});
test("T02 revocation closes the live socket, tickets and API access", async () => {
  const s = sock(guest); await s.until((m) => m.t === "ready");
  const art = (await api(guest, "GET", "/api/artifacts")).b[0], t = (await api(guest, "POST", `/api/artifacts/${art.id}/ticket`)).b;
  await api(host, "POST", `/api/devices/${guestId}`, { action: "revoke" });
  await s.until((m) => m.t === "revoked"); await s.closed;
  assert.equal((await api(guest, "GET", "/api/sessions")).s, 403); assert.equal((await fetch(base + t.url)).status, 410);
  assert.equal((await api(host, "POST", `/api/devices/${guestId}`, { action: "approve" })).s, 400);
});
test("T07 host restart keeps history, replays from a position without duplicates", async () => {
  const s = sock(host), r = await s.until((m) => m.t === "ready"); s.w.close(); const seen = s.msgs.filter((m) => m.t === "event").map((m) => m.seq);
  assert.equal(new Set(seen).size, seen.length); const old = host; child.kill(); await new Promise((x) => child.once("exit", x)); await boot(); assert.equal(host, old);
  assert.ok((await api(host, "GET", "/api/runs")).b.every((x) => !["running", "waiting", "idle", "starting"].includes(x.state)));
  const s2 = sock(host, r.seq); await s2.until((m) => m.t === "ready"); assert.equal(s2.msgs.filter((m) => m.t === "event").length, 0); s2.w.close();
});
test("listening on an unencrypted LAN address is refused", async () => {
  const c = spawn("target/debug/relay-host.exe", ["--data", path.join(dir, "d2"), "--port", "0", "--listen", "192.168.1.10"], { stdio: "ignore" });
  assert.equal(await new Promise((r) => c.once("exit", r)), 1);
});
