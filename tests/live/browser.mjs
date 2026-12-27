// Drives the Windows default browser, invisibly and with a throwaway profile, over WebDriver BiDi (Firefox family).
import { spawn, execFileSync } from "node:child_process"; import { mkdtempSync, writeFileSync, rmSync } from "node:fs"; import { tmpdir } from "node:os"; import path from "node:path"; import WebSocket from "ws";
const reg = (k, v) => execFileSync("reg", ["query", k, ...(v ? ["/v", v] : ["/ve"])], { encoding: "utf8" }).match(/REG_SZ\s+(.*)/)[1].trim();
export function defaultBrowser() { const id = reg("HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice", "ProgId"); return reg(`HKCR\\${id}\\shell\\open\\command`).match(/^"([^"]+)"|^(\S+)/).slice(1).find(Boolean); }
export async function launch() {
  const exe = defaultBrowser(), prof = mkdtempSync(path.join(tmpdir(), "relay-ui-"));
  if (!/fox|librewolf|zen|floorp/i.test(exe)) throw new Error("These tests need a Firefox-family default browser. Yours is " + exe);
  writeFileSync(path.join(prof, "user.js"), 'user_pref("network.dns.localDomains", "friend.test");\n'); // leads here, but counts as another PC
  const c = spawn(exe, ["--headless", "--no-remote", "--profile", prof, "--remote-debugging-port", "0"], { stdio: ["ignore", "ignore", "pipe"] });
  const url = await new Promise((r, j) => { let s = ""; c.stderr.on("data", (d) => { s += d; const m = s.match(/BiDi listening on (ws:\/\/\S+)/); if (m) r(m[1]); }); setTimeout(() => j(new Error("The browser didn't start: " + s.slice(0, 400))), 40000); });
  const ws = new WebSocket(url + "/session"); await new Promise((r, j) => { ws.on("open", r); ws.on("error", j); });
  let n = 0; const wait = new Map(), errors = [];
  ws.on("message", (d) => { const m = JSON.parse(d); if (m.id) { const w = wait.get(m.id); wait.delete(m.id); m.type === "error" ? w.j(new Error(m.error + ": " + m.message)) : w.r(m.result); } else if (m.method === "log.entryAdded" && m.params.level === "error") errors.push(m.params.text?.slice(0, 300)); });
  const cmd = (method, params = {}) => new Promise((r, j) => { wait.set(++n, { r, j }); ws.send(JSON.stringify({ id: n, method, params })); });
  await cmd("session.new", { capabilities: {} }); await cmd("session.subscribe", { events: ["log.entryAdded"] });
  const page = async (w = 1280, h = 820) => {
    const { userContext } = await cmd("browser.createUserContext"), { context } = await cmd("browsingContext.create", { type: "tab", userContext });
    const size = (width, height) => cmd("browsingContext.setViewport", { context, viewport: { width, height } }); await size(w, h);
    const front = () => cmd("browsingContext.activate", { context }); // a background tab ignores keys and doesn't paint
    const js = async (e) => { const r = await cmd("script.evaluate", { expression: `(async()=>{${e}})().then(x=>JSON.stringify(x??null))`, target: { context }, awaitPromise: true }); if (r.type === "exception") throw new Error(r.exceptionDetails.text); return JSON.parse(r.result.value); };
    const until = async (e, label = e, ms = 12000) => { const t = Date.now(); for (;;) { const v = await js(`return (${e})`).catch(() => null); if (v) return v; if (Date.now() - t > ms) throw new Error("timeout: " + label); await new Promise((r) => setTimeout(r, 120)); } };
    const click = async (text, scope = "body") => { const e = `[...document.querySelector(${JSON.stringify(scope)})?.querySelectorAll('button,[role=option],label,summary')??[]].filter(b=>b.offsetParent||b.closest('dialog')).find(b=>(b.textContent.trim()===T||b.getAttribute('aria-label')===T||b.textContent.trim().startsWith(T))&&!b.disabled)`.replaceAll("T)", JSON.stringify(text) + ")").replaceAll("===T", "===" + JSON.stringify(text)); await until(`!!${e}`, "button " + text); await js(`${e}.click()`); };
    const type = async (sel, text) => { await front(); await until(`!!document.querySelector(${JSON.stringify(sel)})`, sel); await js(`document.querySelector(${JSON.stringify(sel)}).focus()`); const a = []; for (const ch of text) a.push({ type: "keyDown", value: ch }, { type: "keyUp", value: ch }); await cmd("input.performActions", { context, actions: [{ type: "key", id: "k", actions: a }] }); };
    const key = async (...keys) => { await front(); return cmd("input.performActions", { context, actions: [{ type: "key", id: "k", actions: [...keys.map((value) => ({ type: "keyDown", value })), ...keys.reverse().map((value) => ({ type: "keyUp", value }))] }] }); };
    const move = async (x, y) => { await front(); return cmd("input.performActions", { context, actions: [{ type: "pointer", id: "m", actions: [{ type: "pointerMove", x: Math.round(x), y: Math.round(y), duration: 150 }] }] }); };
    const shot = async (f) => { await front(); await new Promise((r) => setTimeout(r, 250)); writeFileSync(f, Buffer.from((await cmd("browsingContext.captureScreenshot", { context })).data, "base64")); };
    return { front, goto: (u) => cmd("browsingContext.navigate", { context, url: u, wait: "complete" }), js, until, click, type, key, move, shot, size };
  };
  return { page, errors, close: async () => { await cmd("browser.close").catch(() => {}); ws.close(); c.kill(); await new Promise((r) => setTimeout(r, 800)); try { rmSync(prof, { recursive: true, force: true }); } catch { /* still closing */ } } };
}
