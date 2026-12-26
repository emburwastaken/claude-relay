// Live proof against the real Agent SDK, using the host's own sign-in and a disposable folder.
// Consumes a small amount of plan usage, so it is not part of `npm test`. Run: node tests/live/sdk-proof.mjs
import { spawn } from "node:child_process";
import { mkdtempSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os"; import path from "node:path"; import { createInterface } from "node:readline";
const model = process.env.RELAY_PROOF_MODEL ?? "claude-haiku-5-5";
const cwd = mkdtempSync(path.join(tmpdir(), "relay-proof-"));
let n = 0; const waits = new Map(); let events = []; let onEvent = () => {};
function boot() {
  const w = spawn(process.env.RELAY_PROOF_NODE ?? process.execPath, [process.env.RELAY_PROOF_WORKER ?? "packages/agent-worker/dist/main.js"], { stdio: ["pipe", "pipe", "pipe"] });
  let err = ""; w.stderr.on("data", (d) => { err = (err + d).slice(-1500); }); w.errText = () => err;
  createInterface({ input: w.stdout }).on("line", (l) => { const m = JSON.parse(l);
    if (m.t === "reply") { const p = waits.get(m.id); waits.delete(m.id); m.ok ? p.res(m.data) : p.rej(new Error(m.error)); }
    else if (m.t === "event") { events.push(m); onEvent(m); } });
  return w;
}
let w = boot();
const call = (op, a = {}) => new Promise((res, rej) => { const id = ++n; waits.set(id, { res, rej }); w.stdin.write(JSON.stringify({ id, op, ...a }) + "\n"); });
const until = (pred, label, ms = 90000) => new Promise((res, rej) => {
  const hit = events.find(pred); if (hit) return res(hit);
  const t = setTimeout(() => rej(new Error("timeout: " + label + " | seen " + events.map((e) => e.kind).join(",") + " | " + w.errText())), ms);
  onEvent = (m) => { if (m.kind === "failed") { clearTimeout(t); rej(new Error(m.error + " | " + w.errText())); } if (pred(m)) { clearTimeout(t); res(m); } };
});
const pass = (name, extra = "") => console.log("PASS", name, extra);
const text = () => events.filter((e) => e.kind === "message" && e.role === "assistant").flatMap((e) => e.content).filter((b) => b.type === "text").map((b) => b.text).join("\n");
const runId = "proof-1";
try {
  await call("start", { runId, cwd, model, prompt: "The code word is PELICAN. Use the Write tool to create note.txt in the current directory containing exactly: relay ok. Then reply with one short sentence." });
  const req = await until((e) => e.kind === "request", "approval");
  if (existsSync(path.join(cwd, "note.txt"))) throw new Error("file written before approval");
  pass("approval requested before write", req.toolName);
  await call("decide", { runId, requestId: req.requestId, behavior: "allow" });
  await until((e) => e.kind === "turn_end", "turn 1");
  if (readFileSync(path.join(cwd, "note.txt"), "utf8").trim() !== "relay ok") throw new Error("unexpected file");
  const init = events.find((e) => e.kind === "init");
  pass("file edit after approval"); pass("streaming", events.filter((e) => e.kind === "delta").length + " text deltas");
  console.log("INFO engine", init.engine, "model", init.model, "auth", init.apiKeySource);
  let stale = false; try { await call("decide", { runId, requestId: req.requestId, behavior: "deny" }); } catch { stale = true; }
  if (!stale) throw new Error("stale decision accepted"); pass("stale decision rejected");

  events = []; await call("send", { runId, text: "What was the code word? Reply with only that word." });
  await until((e) => e.kind === "turn_end", "turn 2"); if (!/PELICAN/i.test(text())) throw new Error("context lost: " + text()); pass("follow-up keeps context");

  events = []; await call("send", { runId, text: "Use the AskUserQuestion tool to ask me to choose between Red and Blue. Then reply with only the colour I chose." });
  const ask = await until((e) => e.kind === "request" && e.question, "question");
  const qs = ask.input.questions[0]; await call("decide", { runId, requestId: ask.requestId, behavior: "allow", answers: { [qs.question]: "Blue" } });
  await until((e) => e.kind === "turn_end", "turn 3"); if (!/blue/i.test(text())) throw new Error("answer not seen: " + text()); pass("question answered");

  events = []; await call("send", { runId, text: "Write the integers from 1 to 600, one per line, with no tools." });
  await until((e) => e.kind === "delta", "long output"); await call("interrupt", { runId });
  const end = await until((e) => e.kind === "turn_end", "interrupt"); pass("interrupt", end.subtype);
  const sid = init.sessionId; const h = await call("history", { sessionId: sid, limit: 50 }); pass("history read", h.length + " messages");
  w.kill(); w = boot(); events = [];
  await call("start", { runId: "proof-2", cwd, model, resume: sid, prompt: "What was the code word? Reply with only that word. Use no tools." });
  await until((e) => e.kind === "turn_end", "resume"); if (!/PELICAN/i.test(text())) throw new Error("resume lost context: " + text());
  pass("resume after worker restart", events.find((e) => e.kind === "init").sessionId === sid ? "same session" : "NEW session id");
} catch (e) { console.log("FAIL", e.message); process.exitCode = 1; } finally { w.stdin.end(); setTimeout(() => process.exit(), 2500); }
