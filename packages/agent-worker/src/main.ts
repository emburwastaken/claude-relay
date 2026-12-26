// Agent worker: the only process that talks to the Agent SDK.
// Speaks newline-delimited JSON over its private stdin/stdout pipe to the Relay host.
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import {
  forkSession, getSessionInfo, getSessionMessages, listSessions, query, renameSession,
  type Options, type PermissionResult, type Query, type SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";

type Json = Record<string, unknown>;
const out = (m: Json) => process.stdout.write(JSON.stringify(m) + "\n");
// stdout is the protocol channel; keep stray library logging off it.
console.log = console.info = console.debug = (...a: unknown[]) => console.error(...a);

/** Session-scoped variables of a parent Claude process must not leak into new sessions. */
function cleanEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || /^(CLAUDECODE$|CLAUDE_CODE_|CLAUDE_AGENT_SDK|ANTHROPIC_)/i.test(k)) continue;
    env[k] = v;
  }
  return env;
}

/** Attachments the host attached to a sent draft, as the content blocks Claude accepts. */
function withFiles(text: string, files: unknown): string | Json[] {
  const list = Array.isArray(files) ? (files as { path: string; name: string; type: string }[]) : [];
  if (!list.length) return text;
  return [...list.map((f): Json => {
    const b = readFileSync(f.path);
    if (f.type.startsWith("image/")) return { type: "image", source: { type: "base64", media_type: f.type, data: b.toString("base64") } };
    if (f.type === "application/pdf") return { type: "document", title: f.name, source: { type: "base64", media_type: f.type, data: b.toString("base64") } };
    return { type: "document", title: f.name, source: { type: "text", media_type: "text/plain", data: b.toString("utf8") } };
  }), { type: "text", text }];
}

class Input implements AsyncIterable<SDKUserMessage> {
  private items: SDKUserMessage[] = [];
  private wake: (() => void) | null = null;
  private closed = false;
  push(text: string, uuid: string, files: unknown = []) {
    this.items.push({
      type: "user", uuid: uuid as SDKUserMessage["uuid"], parent_tool_use_id: null,
      message: { role: "user", content: withFiles(text, files) },
    } as SDKUserMessage);
    this.wake?.();
  }
  close() { this.closed = true; this.wake?.(); }
  async *[Symbol.asyncIterator]() {
    while (true) {
      const next = this.items.shift();
      if (next) { yield next; continue; }
      if (this.closed) return;
      await new Promise<void>((r) => { this.wake = r; });
      this.wake = null;
    }
  }
}

interface Pending { toolName: string; input: Json; settle: (r: PermissionResult) => void }
interface Run { q: Query; input: Input; abort: AbortController; pending: Map<string, Pending> }
const runs = new Map<string, Run>();

function start(m: Json) {
  const runId = String(m.runId);
  if (runs.has(runId)) throw new Error("run already exists");
  const input = new Input();
  const abort = new AbortController();
  const pending = new Map<string, Pending>();
  const emit = (kind: string, data: Json = {}) => out({ t: "event", runId, kind, ...data });

  const options: Options = {
    cwd: String(m.cwd),
    abortController: abort,
    includePartialMessages: true,
    permissionMode: "default",
    env: cleanEnv(),
    // Hooks, MCP servers and skills can run code, so they load only when the host opts in.
    settingSources: m.loadSettings ? ["user", "project", "local"] : [],
    stderr: (line) => process.stderr.write(line),
    canUseTool: (toolName, toolInput, o) => new Promise<PermissionResult>((resolve) => {
      const requestId = randomUUID();
      const settle = (r: PermissionResult) => {
        if (pending.delete(requestId)) resolve(r);
      };
      pending.set(requestId, { toolName, input: toolInput, settle });
      o.signal.addEventListener("abort", () => {
        if (pending.has(requestId)) emit("request_cancelled", { requestId });
        settle({ behavior: "deny", message: "The request was cancelled." });
      }, { once: true });
      emit("request", {
        requestId, toolName, input: toolInput,
        question: toolName === "AskUserQuestion", reason: o.decisionReason ?? null,
      });
    }),
  };
  if (m.model) options.model = String(m.model);
  if (m.resume) options.resume = String(m.resume);
  if (process.env.RELAY_CLAUDE_PATH) options.pathToClaudeCodeExecutable = process.env.RELAY_CLAUDE_PATH;

  const q = query({ prompt: input, options });
  runs.set(runId, { q, input, abort, pending });
  input.push(String(m.prompt), String(m.uuid ?? randomUUID()), m.files);

  void (async () => {
    try {
      for await (const msg of q) {
        switch (msg.type) {
          case "system":
            if (msg.subtype === "init") emit("init", {
              sessionId: msg.session_id, model: msg.model, apiKeySource: msg.apiKeySource,
              engine: msg.claude_code_version, cwd: msg.cwd,
            });
            break;
          case "stream_event": {
            const e = msg.event;
            if (e.type === "content_block_delta" && e.delta.type === "text_delta" && !msg.parent_tool_use_id)
              emit("delta", { text: e.delta.text });
            break;
          }
          case "assistant":
          case "user":
            emit("message", {
              role: msg.type, uuid: msg.uuid ?? randomUUID(),
              parent: msg.parent_tool_use_id, content: visible(msg.message.content),
            });
            break;
          case "result":
            emit("turn_end", { subtype: msg.subtype, isError: msg.is_error, turns: msg.num_turns });
            break;
        }
      }
      emit("closed");
    } catch (e) {
      emit("failed", { error: e instanceof Error ? e.message : String(e) });
    } finally {
      for (const p of [...pending.values()]) p.settle({ behavior: "deny", message: "The session ended." });
      runs.delete(runId);
    }
  })();
}

/** Keep provider-exposed conversation only; thinking blocks are never forwarded, and attachment bytes stay behind until asked for. */
function visible(content: unknown, at = ""): unknown {
  if (!Array.isArray(content)) return content;
  return content.flatMap((b, i) => {
    const index = at + i;
    if (b?.type === "thinking" || b?.type === "redacted_thinking") return [];
    if (b?.type === "image" || b?.type === "document") {
      const d = b.source?.data;
      return [{ type: b.type, title: b.title, media: b.source?.media_type, index, size: typeof d === "string" ? (b.source.type === "base64" ? Math.floor(d.length * 3 / 4) : Buffer.byteLength(d)) : null }];
    }
    if (b?.type === "tool_result") return [{ ...b, content: visible(b.content, index + ".") }];
    return [b];
  });
}
const content = (x: { message: unknown }) => (x.message as { content?: unknown } | undefined)?.content;

/** Write one original attachment to the path the host chose. */
async function attachment(m: Json) {
  const msg = (await getSessionMessages(String(m.sessionId), { includeSystemMessages: true })).find((x) => x.uuid === m.uuid);
  let b: any = msg && content(msg);
  for (const i of String(m.index).split(".")) b = (Array.isArray(b) ? b : b?.content)?.[Number(i)];
  const data = b?.source?.data;
  if (typeof data !== "string") throw new Error("The original attachment isn't stored in this chat.");
  writeFileSync(String(m.to), Buffer.from(data, b.source.type === "base64" ? "base64" : "utf8"), { flag: "wx" });
  const ext: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "application/pdf": "pdf", "text/plain": "txt" };
  return { name: b.title || `attachment.${ext[b.source.media_type] ?? "bin"}` };
}
/** Plain text for the search index: messages, tool names and file paths. */
async function texts(sessionId: string) {
  return (await getSessionMessages(sessionId, {})).flatMap((x) => {
    const c = content(x), list = typeof c === "string" ? [{ type: "text", text: c }] : Array.isArray(c) ? c : [];
    const text = list.map((b: any) => b?.type === "text" ? b.text : b?.type === "tool_use" ? `${b.name} ${b.input?.file_path ?? b.input?.command ?? b.input?.pattern ?? ""}` : b?.title ?? "").filter(Boolean).join("\n").slice(0, 20000);
    return text.trim() ? [{ uuid: x.uuid, role: x.type, text }] : [];
  });
}

function decide(m: Json) {
  const run = need(m);
  const p = run.pending.get(String(m.requestId));
  if (!p) throw new Error("request is no longer pending");
  if (m.behavior === "allow") {
    const updatedInput = m.answers ? { ...p.input, answers: m.answers } : p.input;
    p.settle({ behavior: "allow", updatedInput });
  } else {
    p.settle({ behavior: "deny", message: String(m.message || "Denied by a participant.") });
  }
}

function need(m: Json): Run {
  const run = runs.get(String(m.runId));
  if (!run) throw new Error("run is not active");
  return run;
}

const shape = (x: Awaited<ReturnType<typeof getSessionMessages>>[number]) => ({
  type: x.type, uuid: x.uuid, parent: x.parent_tool_use_id,
  content: visible(content(x)),
});

async function handle(m: Json): Promise<unknown> {
  switch (m.op) {
    case "list": return listSessions({});
    case "info": return (await getSessionInfo(String(m.sessionId))) ?? null;
    case "history": {
      const all = await getSessionMessages(String(m.sessionId), {
        offset: Number(m.offset ?? 0), limit: Number(m.limit ?? 100), includeSystemMessages: true,
      });
      return all.map(shape);
    }
    case "page": { // newest first paging: the slice that ends at `before`
      const all = await getSessionMessages(String(m.sessionId), { includeSystemMessages: true });
      const hit = m.around ? all.findIndex((x) => x.uuid === m.around) : -1;
      const end = Math.min(hit >= 0 ? hit + 40 : Number(m.before ?? all.length), all.length);
      const start = Math.max(0, end - Number(m.limit ?? 100));
      return { start, total: all.length, messages: all.slice(start, end).map(shape) };
    }
    case "attachment": return attachment(m);
    case "texts": return texts(String(m.sessionId));
    case "fork": return forkSession(String(m.sessionId), m.title ? { title: String(m.title) } : {});
    case "rename": await renameSession(String(m.sessionId), String(m.title)); return null;
    case "start": start(m); return null;
    case "send": need(m).input.push(String(m.text), String(m.uuid ?? randomUUID()), m.files); return null;
    case "decide": decide(m); return null;
    case "interrupt": await need(m).q.interrupt(); return null;
    case "close": need(m).input.close(); return null;
    case "kill": need(m).abort.abort(); return null;
    default: throw new Error(`unknown operation ${String(m.op)}`);
  }
}

const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let m: Json;
  try { m = JSON.parse(line) as Json; } catch { return; }
  handle(m).then(
    (data) => out({ t: "reply", id: m.id, ok: true, data: data ?? null }),
    (e) => out({ t: "reply", id: m.id, ok: false, error: e instanceof Error ? e.message : String(e) }),
  );
});
// The host owns this process. When its pipe closes, stop every run it owned.
rl.on("close", () => {
  for (const r of runs.values()) r.abort.abort();
  setTimeout(() => process.exit(0), 1500).unref();
});
out({ t: "ready", pid: process.pid });
