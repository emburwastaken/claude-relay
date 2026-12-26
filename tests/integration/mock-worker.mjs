// MOCK agent worker for host policy tests. Never contacts Claude.
import { createInterface } from "node:readline"; import { writeFileSync, readFileSync } from "node:fs";
const out = (m) => process.stdout.write(JSON.stringify(m) + "\n");
const S1 = "11111111-1111-4111-8111-111111111111", S2 = "22222222-2222-4222-8222-222222222222";
let n = 0; const decided = [];
createInterface({ input: process.stdin }).on("line", (l) => {
  const m = JSON.parse(l); let data = null, ok = true, error;
  const ev = (kind, d = {}) => out({ t: "event", runId: m.runId, kind, ...d });
  if (m.op === "list") data = [{ sessionId: S1, summary: "Shared chat", cwd: process.cwd() }, { sessionId: S2, summary: "Private chat", cwd: process.cwd() }];
  else if (m.op === "history") data = m.offset ? [] : [{ type: "user", uuid: "u1", content: "hello" }, { type: "assistant", uuid: "a1", content: [{ type: "text", text: "hi" }] }];
  else if (m.op === "page") data = { start: 0, total: 2, messages: [{ type: "user", uuid: "u1", content: "hello" }, { type: "assistant", uuid: "a1", content: [{ type: "text", text: "hi" }] }] };
  else if (m.op === "texts") data = [{ uuid: "u1", role: "user", text: m.sessionId === S1 ? "please repair the wobbly antenna" : "secret antenna plans" }];
  else if (m.op === "attachment") { if (m.index !== "0") { ok = false; error = "not stored"; } else { writeFileSync(m.to, "original bytes"); data = { name: "../dia:gram.txt" }; } }
  else if (m.op === "decide") { decided.push(m); ev("message", { role: "assistant", uuid: "d" + decided.length, content: [{ type: "text", text: JSON.stringify(m) }] }); }
  out({ t: "reply", id: m.id, ok, data, error });
  if (m.op === "start") {
    if (m.prompt === "crash") process.exit(3);
    if (m.files?.length) ev("message", { role: "assistant", uuid: "f" + n, content: [{ type: "text", text: m.files.map((f) => `${f.name}|${f.type}|${readFileSync(f.path).length}`).join() }] });
    ev("init", { sessionId: S1, model: "mock" });
    ev("request", { requestId: "req-" + ++n, toolName: m.prompt === "ask" ? "AskUserQuestion" : "Bash", input: { command: "echo hi" }, question: m.prompt === "ask" });
  }
});
process.stdin.on("end", () => process.exit(0));
