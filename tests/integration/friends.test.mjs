// A friend's Claude shown on this PC: what their add-on may do, and that nothing else opens to it.
import { test, before, after } from "node:test"; import assert from "node:assert/strict"; import { spawn } from "node:child_process"; import { mkdtempSync, readFileSync } from "node:fs"; import { tmpdir } from "node:os"; import path from "node:path"; import WebSocket from "ws";
const dir = mkdtempSync(path.join(tmpdir(), "relay-friends-")), S = "22222222-2222-4222-8222-222222222222"; let child, base, host, friend, fid, guest, open;
const api = async (t, m, p, b) => { const r = await fetch(base + p, { method: m, headers: { authorization: "Bearer " + t, "content-type": "application/json" }, body: b && JSON.stringify(b) }); return { s: r.status, b: await r.json().catch(() => null) }; };
const pair = async (extra) => { const inv = (await api(host, "POST", "/api/invites")).b; return (await api("", "POST", "/api/pair", { code: inv.code, name: "Sky", color: "#336699", ...extra })).b; };
const push = (o = {}) => api(friend, "POST", "/api/friends/push", { session: S, title: "Lantern", state: "idle", canSend: true, canApprove: true, messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }], ...o }), id = () => encodeURIComponent(fid + "~" + S), chat = async () => (await api(host, "GET", "/api/friends")).b[0], pull = (o = {}) => api(friend, "POST", "/api/friends/pull", { session: S, done: [], ...o });
before(async () => {
  child = spawn("target/debug/relay-host.exe", ["--data", path.join(dir, "d"), "--port", "0", "--ui", dir, "--worker", "tests/integration/mock-worker.mjs", "--token-out", path.join(dir, "tok"), "--link", path.join(dir, "link")], { stdio: ["ignore", "pipe", "inherit"] });
  base = "http://" + JSON.parse(await new Promise((r) => child.stdout.once("data", r))).addrs[0]; host = readFileSync(path.join(dir, "tok"), "utf8"); const p = await pair({ shows: true }); friend = p.token; fid = p.device.id;
});
after(() => child.kill());
test("nothing arrives until the numbers are checked, and then only the friend's own chats", async () => {
  assert.equal((await push()).s, 403); await api(host, "POST", "/api/devices/" + fid, { action: "approve", caps: ["chats.read", "agent.approve", "files.write"] });
  assert.deepEqual((await api(host, "GET", "/api/devices")).b.find((d) => d.id === fid).caps, ["chats.show"]); assert.equal((await push()).s, 200); assert.equal((await chat()).title, "Lantern"); assert.equal((await api(host, "GET", "/api/friends/chat/" + id())).b.messages.length, 1);
});
test("the friend's add-on opens nothing on this PC", async () => {
  for (const [m, p] of [["GET", "/api/sessions"], ["GET", "/api/roots"], ["GET", "/api/desk"], ["GET", "/api/runs"], ["GET", "/api/artifacts"], ["GET", "/api/joined"], ["GET", "/api/settings"], ["GET", "/api/friends"], ["GET", "/api/search?q=a"], ["POST", "/api/desk/send"], ["GET", "/api/friends/chat/" + id()]]) assert.ok([401, 403].includes((await api(friend, m, p, m === "POST" ? { session: S, text: "x" } : undefined)).s), p);
  const w = new WebSocket(base.replace("http", "ws") + "/ws"); await new Promise((r) => w.on("open", r)); w.send(JSON.stringify({ t: "hello", token: friend, since: 0 })); assert.equal(JSON.parse(await new Promise((r) => w.once("message", r))).t, "denied"); w.close();
});
test("other guests can't see or use the friend's Claude", async () => {
  const p = await pair({}); guest = p.token; await api(host, "POST", "/api/devices/" + p.device.id, { action: "approve" });
  for (const [m, x, b] of [["GET", "/api/friends"], ["GET", "/api/friends/chat/" + id()], ["POST", "/api/friends/chat/" + id(), { text: "x" }], ["POST", "/api/friends/push", { session: S }], ["GET", "/api/friends/past/" + fid]]) assert.equal((await api(guest, m, x, b)).s, 403, x);
});
test("a message arrives once and at once, and only while the friend allows it", async () => {
  await push(); const wait = pull(), t = Date.now(); await new Promise((r) => setTimeout(r, 200)); assert.equal((await api(host, "POST", "/api/friends/chat/" + id(), { text: "try blue" })).s, 200); const got = (await wait).b.send; assert.equal(got[0].text, "try blue"); assert.ok(Date.now() - t < 2000);
  assert.equal((await pull()).b.send[0].id, got[0].id); open = pull({ done: [got[0].id] }); await new Promise((r) => setTimeout(r, 150)); assert.equal((await chat()).queued, 0);
  await push({ canSend: false }); assert.equal((await api(host, "POST", "/api/friends/chat/" + id(), { text: "no" })).s, 400); await push();
});
test("requests, questions and Stop reach the friend's Claude, first answer wins", async () => {
  const ask = (o) => api(friend, "POST", "/api/friends/ask", { session: S, ...o }), decide = (b) => api(host, "POST", "/api/friends/chat/" + id() + "/decide", b); const wait = ask({ tool: "AskUserQuestion", input: { questions: [] } }); await new Promise((r) => setTimeout(r, 200)); const a = (await chat()).asks[0];
  const r = await Promise.all([1, 2].map(() => decide({ ask: a.id, allow: true, answers: { "Which?": "Blue" } }))); assert.deepEqual(r.map((x) => x.s).sort(), [200, 400]); const w = (await wait).b; assert.equal(w.allow, true); assert.deepEqual(w.answers, { "Which?": "Blue" });
  await push({ canApprove: false }); assert.equal((await ask({ tool: "Bash", input: {} })).b.off, true); await push({ state: "busy" }); await api(host, "POST", "/api/friends/chat/" + id() + "/stop"); assert.equal((await open).b.stop, true);
});
test("saved chats are asked for and answered by the friend's own add-on", async () => {
  await push(); const wait = api(host, "GET", "/api/friends/past/" + fid); const w = (await pull()).b.wants[0]; await api(guest, "POST", "/api/friends/give", { id: w.id, data: "fake" }); await api(friend, "POST", "/api/friends/give", { id: w.id, data: { chats: [{ id: S, title: "Old" }] } }); assert.equal((await wait).b.chats[0].title, "Old");
});
test("the shared space reaches both sides, and only them", async () => {
  const mine = (b) => api(host, "POST", "/api/friends/room/" + fid, b), theirs = (b) => api(friend, "POST", "/api/friends/room", b); await push();
  const wait = pull({ room: 0 }); await new Promise((r) => setTimeout(r, 150)); await mine({ op: { do: "add", kind: "todo", text: "Fix the bell" }, here: { status: "eating" } }); const got = (await wait).b.room; assert.equal(got.items[0].text, "Fix the bell"); assert.equal(got.items[0].host, true); assert.equal(got.them.status, "eating");
  await theirs({ op: { do: "set", id: got.items[0].id, done: true }, here: { away: true } }); const seen = (await mine({ rev: 0 })).b; assert.equal(seen.items[0].done, true); assert.equal(seen.them.away, true); assert.equal((await mine({ rev: seen.rev })).b.items, undefined);
  assert.equal((await mine({ op: { do: "add", kind: "nope", text: "x" } })).s, 400); assert.equal((await api(guest, "POST", "/api/friends/room/" + fid, {})).s, 403); assert.equal((await api(guest, "POST", "/api/friends/room", {})).s, 403); assert.ok([401, 403].includes((await api(friend, "POST", "/api/friends/room/" + fid, {})).s));
  await theirs({ op: { do: "add", kind: "log", text: "allowed Bash" } }); const log = (await mine({ rev: 0 })).b.items.at(-1); await mine({ op: { do: "del", id: log.id } }); assert.ok((await mine({ rev: 0 })).b.items.some((x) => x.id === log.id), "history can't be removed");
});
test("a note, an edit and what an answer covers reach the friend, and questions go to the named chat", async () => {
  await push({ info: { model: "opus" } }); assert.equal((await chat()).info.model, "opus"); const wait = api(friend, "POST", "/api/friends/ask", { session: S, tool: "Bash", input: { command: "ls" }, more: { keep: true } }); await new Promise((r) => setTimeout(r, 200)); const a = (await chat()).asks[0]; assert.equal(a.more.keep, true);
  await api(host, "POST", "/api/friends/chat/" + id() + "/decide", { ask: a.id, allow: false, extra: { note: "use dir" } }); assert.equal((await wait).b.extra.note, "use dir");
  const w = api(host, "POST", "/api/friends/do/" + fid, { session: S, want: { kind: "tree", path: "src" } }), q = (await pull()).b.wants[0]; assert.equal(q.want.path, "src"); await api(friend, "POST", "/api/friends/give", { id: q.id, data: { list: [] } }); assert.deepEqual((await w).b, { list: [] }); assert.equal((await api(guest, "POST", "/api/friends/do/" + fid, { want: {} })).s, 403);
});
test("removing the friend cuts them off and their chats are gone", async () => {
  await api(host, "POST", "/api/devices/" + fid, { action: "revoke" }); assert.deepEqual((await api(host, "GET", "/api/friends")).b, []); assert.ok([401, 403].includes((await push()).s));
});
