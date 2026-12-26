// DEMO agent worker for interface tests. Invented chats only; never contacts Claude.
import { createInterface } from "node:readline"; import { writeFileSync } from "node:fs";
const out = (m) => process.stdout.write(JSON.stringify(m) + "\n"), id = (n) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`, now = Date.now(), T = (text) => ({ type: "text", text });
const chats = [[1, "Fix the lantern flicker", "C:\\Work\\lantern-mod"], [2, "Add drifting fog to the cave", "C:\\Work\\lantern-mod"], [3, "Why does the furnace recipe fail?", "C:\\Work\\lantern-mod"], [4, "Tidy the release notes", "C:\\Work\\website"], [5, "Compare two map formats", "C:\\Work\\website"]];
const body = [["user", [{ type: "image", media: "image/png", index: "0", size: 48213 }, T("The lantern flickers every time I walk past it. Can you find out why?")]], ["assistant", [T("I'll look at how the lantern updates its light first."), { type: "tool_use", id: "t1", name: "Read", input: { file_path: "C:\\Work\\lantern-mod\\src\\Lantern.java" } }]], ["user", [{ type: "tool_result", tool_use_id: "t1", content: "public void tick() {\n  level.setLight(pos, random.nextInt(4) + 11);\n}" }]],
  ["assistant", [T("The lantern picks a **new random brightness on every tick**, so the light engine redraws twenty times a second.\n\nTwo ways to fix it:\n\n1. Change the brightness only every 10 ticks\n2. Ease towards a target value\n\n```java\nif (level.getGameTime() % 10 == 0) {\n    target = 11 + random.nextInt(4);\n}\n```\n\n| Option | Updates per second |\n| --- | --- |\n| Now | 20 |\n| Every 10 ticks | 2 |")]], ["user", "Use the first one, and keep the glow warm."], ["assistant", [{ type: "tool_use", id: "t2", name: "Edit", input: { file_path: "C:\\Work\\lantern-mod\\src\\Lantern.java", old_string: "random.nextInt(4) + 11", new_string: "target" } }, T("Done. The lantern now changes twice a second and stays between 11 and 14, which keeps the warm look.")]]].map(([type, content], i) => ({ type, uuid: "m" + i, content }));
let n = 0;
createInterface({ input: process.stdin }).on("line", (l) => {
  const m = JSON.parse(l), ev = (kind, d = {}) => out({ t: "event", runId: m.runId, kind, ...d }); let data = null;
  if (m.op === "list") data = chats.map(([k, summary, cwd]) => ({ sessionId: id(k), summary, cwd, lastModified: now - k * 5e6 }));
  if (m.op === "info") data = { cwd: process.cwd() }; if (m.op === "fork") data = { sessionId: id(9) };
  if (m.op === "page") data = { start: 0, total: body.length, messages: body }; if (m.op === "history") data = m.offset ? [] : body;
  if (m.op === "texts") data = [{ uuid: "m3", role: "assistant", text: chats.find((c) => id(c[0]) === m.sessionId)[1] + ". The light engine redraws twenty times a second." }];
  if (m.op === "attachment") { writeFileSync(m.to, "demo image"); data = { name: "lantern.png" }; }
  out({ t: "reply", id: m.id, ok: true, data });
  if (m.op === "start") { ev("init", { sessionId: id(9), model: "demo", apiKeySource: "none" }); ev("message", { role: "assistant", uuid: "a" + ++n, content: [T("I'll write that file now.")] }); ev("request", { requestId: "r" + n, toolName: "Write", input: { file_path: "C:\\Work\\lantern-mod\\notes.md", content: "# Lantern\n\nChanges brightness twice a second.\n" }, question: false }); }
  if (m.op === "decide") { ev("message", { role: "assistant", uuid: "b" + n, content: [T(m.behavior === "allow" ? "The notes are written." : "I left the notes alone.")] }); ev("turn_end", { subtype: "success" }); }
  if (m.op === "send") { ev("message", { role: "assistant", uuid: "c" + ++n, content: [T("Noted.")] }); ev("turn_end", { subtype: "success" }); }
  if (m.op === "close") ev("closed");
}); process.stdin.on("end", () => process.exit(0));
