import { useSyncExternalStore } from "react";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";

export interface Conn { base: string; token: string; host: boolean }
export interface Device { id: string; name: string; color: string; role: "host" | "guest"; status: string; caps: string[]; verify: string }
export interface Session { sessionId: string; summary: string; customTitle?: string; cwd?: string; lastModified: number; excluded: boolean; pinned?: boolean; archived?: boolean }
export interface Run { id: string; sessionId: string | null; cwd: string; title: string; state: string; origin: string; created: number; pinned?: boolean; archived?: boolean }
export interface Artifact { id: string; name: string; size: number; sha256: string; source: string; creator: string; created: number }
export interface Ev { seq: number; run: string | null; kind: string; data: any; ts: number }
export interface Peer { conn: string; device: string; name: string; color: string; state: any }
export interface Block { type: string; text?: string; name?: string; input?: any; content?: unknown; id?: string; tool_use_id?: string; is_error?: boolean; index?: string; title?: string; media?: string; size?: number | null }

/** crypto.randomUUID and the clipboard are missing when a friend opens Relay in a browser at a Tailscale address, so neither is relied on. */
const newId = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
export async function copyText(t: string) {
  if (navigator.clipboard) return navigator.clipboard.writeText(t);
  const e = document.createElement("textarea"), top = document.querySelector("dialog[open]") ?? document.body; e.value = t; e.style.position = "fixed"; e.style.opacity = "0"; top.append(e); e.select();
  const ok = document.execCommand("copy"); e.remove(); if (!ok) throw new Error("Copying was blocked.");
}
const KEY = "relay.connection", USE = "relay.use";
export interface Remembered { base: string; name: string; token: string }
/** This PC's own host. Its credential arrives in the address once and is removed from view. */
const localToken = () => {
  const h = new URLSearchParams(location.hash.slice(1)).get("host");
  if (h) { sessionStorage.setItem("relay.host", h); history.replaceState(null, "", location.pathname); }
  return sessionStorage.getItem("relay.host");
};
export const hasLocalHost = () => !!localToken();
export async function local<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, { method, headers: { authorization: `Bearer ${localToken()}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new ApiError(j?.error ?? "Relay on this PC didn't respond.", r.status, j);
  return j;
}
export const shell = <T = any,>(action: string, args: object = {}) => local<T>("POST", "/api/shell", { action, args });
/** Joined hosts are kept by this PC's own host, encrypted for the Windows user. A plain browser falls back to its own storage. */
export async function remembered(): Promise<Remembered[]> {
  const old = JSON.parse(localStorage.getItem(KEY) ?? "null") as Conn | null;
  if (!hasLocalHost()) return old ? [{ ...old, name: "Host" }] : [];
  if (old) { await local("POST", "/api/joined", { base: old.base, name: "Friend", token: old.token }); localStorage.removeItem(KEY); }
  return local("GET", "/api/joined");
}
export async function remember(base: string, name: string, token: string) {
  if (hasLocalHost()) await local("POST", "/api/joined", { base, name, token });
  else if (token) localStorage.setItem(KEY, JSON.stringify({ base, token, host: false })); else localStorage.removeItem(KEY);
}
export const choose = (base: string) => localStorage.setItem(USE, base);
export async function initialConn(auto: boolean): Promise<Conn | null> {
  const t = localToken(), list = await remembered().catch(() => []), want = localStorage.getItem(USE);
  const j = list.find((x) => x.base === want) ?? (t ? undefined : list[0]);
  if (j && auto) return { base: j.base, token: j.token, host: false };
  return t ? { base: location.origin, token: t, host: true } : null;
}

export class ApiError extends Error { constructor(m: string, public status: number, public body: any) { super(m); } }

const b64 = (u: Uint8Array) => { let s = ""; for (const x of u) s += String.fromCharCode(x); return btoa(s); };
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export interface DraftDoc { doc: Y.Doc; text: Y.Text; files: Y.Array<string>; names: Y.Map<string>; aware: Awareness; ready: boolean }
export interface Spot { a: string; x: number; y: number }
export interface Place { view?: string; doc?: string; nav?: { kind: string; id: string } | null }
const PRIVATE = "private-";
export type Status = "connecting" | "online" | "offline" | "revoked" | "pending";

/** One live connection: durable events, presence and shared drafts. */
export type DeskChat = { session: string; title: string; state: "busy" | "waiting" | "idle"; stopping: boolean; canSend?: boolean; asks: { id: string; tool: string; input: any; at: number }[] };
export class Live {
  status: Status = "connecting"; me: Device | null = null; events: Ev[] = []; deltas: Record<string, string> = {};
  peers = new Map<string, Peer>(); pending = new Set<string>(); policy = 0; version = 0; lastSync = 0; filesRev = 0; saved: Record<string, { by: string; at: number }> = {}; logs: Record<string, string> = {};
  spot: Spot | null = null; style: object | null = null; private waved = 0; private runsLoaded = new Set<string>();
  private drafts = new Map<string, DraftDoc>(); private subs = new Set<() => void>(); private ws: WebSocket | null = null;
  private seq = 0; private tries = 0; private connId = ""; private dead = false; private raf = 0; private local: Place = {}; private beat: number;
  constructor(public conn: Conn) { this.open(); this.beat = window.setInterval(() => this.announce(), 15000); }
  stop() { this.dead = true; clearInterval(this.beat); this.ws?.close(); }
  subscribe = (f: () => void) => { this.subs.add(f); return () => { this.subs.delete(f); }; };
  snapshot = () => this.version;
  private bump() { if (!this.raf) this.raf = window.setTimeout(() => { this.raf = 0; this.version++; this.subs.forEach((f) => f()); }, 33); }

  async api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
    let r: Response;
    try {
      r = await fetch(this.conn.base + path, { method, headers: { authorization: `Bearer ${this.conn.token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch { throw new ApiError("The host can't be reached right now.", 0, null); }
    const j = await r.json().catch(() => null);
    if (!r.ok) throw new ApiError(j?.error ?? `The host returned an error (${r.status}).`, r.status, j);
    return j;
  }
  /** Same id on retry, so a lost reply can't run a command twice. */
  async cmd(type: string, args: object = {}, runId = "") {
    const body = { id: newId(), type, runId, args };
    try { return await this.api("POST", "/api/cmd", body); }
    catch (e) { if (e instanceof ApiError && e.status === 0) return this.api("POST", "/api/cmd", body); throw e; }
  }
  async download(a: Artifact) {
    const t = await this.api<{ url: string }>("POST", `/api/artifacts/${a.id}/ticket`);
    const l = document.createElement("a"); l.href = this.conn.base + t.url; l.download = a.name; document.body.append(l); l.click(); l.remove();
  }
  /** Bytes go up as one stream. Progress is what has actually been sent. */
  upload<T = any>(path: string, file: Blob, progress?: (f: number) => void, signal?: AbortSignal): Promise<T> {
    return new Promise((res, rej) => {
      const x = new XMLHttpRequest(); x.open("POST", this.conn.base + path); x.setRequestHeader("authorization", `Bearer ${this.conn.token}`);
      x.upload.onprogress = (e) => progress?.(e.loaded / Math.max(1, e.total)); signal?.addEventListener("abort", () => x.abort());
      x.onabort = () => rej(new ApiError("Upload cancelled. Nothing was saved.", 0, null)); x.onerror = () => rej(new ApiError("The upload was interrupted. Nothing was saved.", 0, null));
      x.onload = () => { let j: any = null; try { j = JSON.parse(x.responseText); } catch { /* reported by status */ } x.status < 300 ? res(j) : rej(new ApiError(j?.error ?? "The upload failed.", x.status, j)); };
      x.send(file);
    });
  }
  /** Fetch a session's stored events once, for sessions older than the live replay. */
  async loadRun(id: string) {
    if (this.runsLoaded.has(id) || this.events.some((e) => e.run === id && e.kind === "run_created")) return;
    this.runsLoaded.add(id);
    try {
      const old = await this.api<Ev[]>("GET", `/api/runs/${id}/events`), have = new Set(this.events.map((e) => e.seq));
      this.events = [...this.events, ...old.filter((e) => !have.has(e.seq))].sort((a, b) => a.seq - b.seq); this.bump();
    } catch (e) { this.runsLoaded.delete(id); throw e; }
  }
  /** Chats open in the Claude app on the host's PC, by session. */
  desk: Record<string, DeskChat> = {}; nudge: { kind: string; by: string; at: number } | null = null;
  private loadDesk() { if (this.can("chats.read")) this.api<DeskChat[]>("GET", "/api/desk").then((l) => { this.desk = Object.fromEntries(l.map((c) => [c.session, c])); this.bump(); }, () => {}); }
  get place() { return this.local; }
  wave() { this.waved = Date.now(); this.announce(); }
  can(cap: string) { return !!this.me && (this.me.role === "host" || this.me.caps.includes(cap)); }

  /** Try the connection again now instead of waiting for the next attempt. */
  retry() { if (this.status === "online") return; this.tries = 0; clearTimeout(this.again); this.open(); }
  private again = 0;
  private open() {
    if (this.dead || (this.ws && this.ws.readyState < 2)) return;
    const ws = this.ws = new WebSocket(this.conn.base.replace(/^http/, "ws") + "/ws");
    ws.onopen = () => ws.send(JSON.stringify({ t: "hello", token: this.conn.token, since: this.seq }));
    ws.onmessage = (m) => { try { this.on(JSON.parse(m.data)); } catch (e) { console.error(e); } };
    ws.onclose = () => {
      this.peers.clear();
      if (this.status === "revoked" || this.dead) return;
      if (this.status !== "pending") this.status = this.lastSync ? "offline" : "connecting";
      this.bump();
      const wait = Math.min(30000, 500 * 2 ** this.tries++) * (0.6 + Math.random() * 0.4);
      this.again = window.setTimeout(() => this.open(), this.status === "pending" ? 2000 : wait);
    };
  }
  private on(m: any) {
    this.lastSync = Date.now();
    switch (m.t) {
      case "denied": void this.whoami(); break;
      case "hello":
        this.me = m.device; this.connId = m.conn;
        if (m.newest < this.seq) { this.seq = 0; this.events = []; this.runsLoaded.clear(); } // the host was restored to an earlier point
        break;
      case "ready":
        this.status = "online"; this.tries = 0; this.seq = Math.max(this.seq, m.seq); this.pending = new Set(m.pending);
        for (const id of this.drafts.keys()) this.tx({ t: "doc_open", doc: id });
        this.loadDesk(); this.announce(); break;
      case "desk": { const d = { ...this.desk }; if (m.chat) d[m.session] = m.chat; else delete d[m.session]; this.desk = d; break; }
      case "nudge": if (m.to ? m.to === this.me?.id : this.me?.role !== "host") this.nudge = { kind: m.kind, by: String(m.by), at: Date.now() }; break;
      case "event": {
        if (m.seq <= this.seq) break;
        this.seq = m.seq; this.events = [...this.events, m];
        if (m.kind === "request") this.pending.add(m.data.requestId);
        if (m.kind === "decision" || m.kind === "request_cancelled") this.pending.delete(m.data.requestId);
        if (m.run && (m.kind === "message" || m.kind === "turn_end" || m.kind === "failed")) delete this.deltas[m.run];
        break;
      }
      case "delta": this.deltas = { ...this.deltas, [m.run]: (this.deltas[m.run] ?? "") + m.text }; break;
      case "presence": this.presence(m); break;
      case "doc": {
        const d = this.drafts.get(m.doc);
        if (!d) break;
        const u = unb64(m.update); Y.applyUpdate(d.doc, u, "net");
        if (m.initial) { // answer with only what the host lacks, such as typing done while offline
          const mine = Y.encodeStateAsUpdate(d.doc, Y.encodeStateVectorFromUpdate(u));
          if (mine.length > 2) this.tx({ t: "doc", doc: m.doc, update: b64(mine) });
          d.ready = true;
        }
        break;
      }
      case "files": this.filesRev++; break;
      case "saved": this.saved = { ...this.saved, [m.doc]: { by: m.by, at: Date.now() } }; break;
      case "buildlog": this.logs = { ...this.logs, [m.id]: ((this.logs[m.id] ?? "") + m.text).slice(-200000) }; break;
      case "policy": this.me = m.device; this.policy++; this.loadDesk(); break;
      case "revoked": this.status = "revoked"; break;
    }
    this.bump();
  }
  private async whoami() {
    try { const r = await this.api("GET", "/api/me"); this.me = r.device; this.status = r.device.status === "pending" ? "pending" : r.device.status === "revoked" ? "revoked" : this.status; }
    catch (e) { if (e instanceof ApiError && e.status === 401) this.status = "revoked"; }
    this.bump();
  }
  private tx(m: object) { if (this.ws?.readyState === 1 && this.status === "online") this.ws.send(JSON.stringify(m)); }
  private presence(m: Peer) {
    const prev = this.peers.get(m.conn);
    if (m.state === null) this.peers.delete(m.conn);
    else { this.peers.set(m.conn, m); if (!prev && m.conn !== this.connId) this.announce(); } // introduce ourselves to newcomers
    for (const [id, d] of this.drafts) {
      const cid = (m.state ?? prev?.state)?.client as number | undefined;
      if (!cid || cid === d.doc.clientID) continue;
      const show = m.state && m.state.doc === id && m.state.cursor;
      const had = d.aware.states.has(cid);
      if (show) { // the name and colour are the host's stamp, never the sender's claim
        d.aware.states.set(cid, { user: { name: m.name, color: m.color, colorLight: m.color + "40" }, cursor: m.state.cursor });
        d.aware.meta.set(cid, { clock: 0, lastUpdated: Date.now() });
      } else d.aware.states.delete(cid);
      if (show || had) d.aware.emit("change", [{ added: show && !had ? [cid] : [], updated: show && had ? [cid] : [], removed: show ? [] : [cid] }, "net"]);
    }
  }
  announce(p?: Place) {
    if (p) this.local = { nav: this.local.nav, ...p };
    const d = this.local.doc ? this.drafts.get(this.local.doc) : undefined;
    this.tx({ t: "presence", state: { ...this.local, doc: this.local.doc?.startsWith(PRIVATE) ? undefined : this.local.doc, spot: this.spot, style: this.style, wave: this.waved || undefined, client: d?.doc.clientID, cursor: d?.aware.getLocalState()?.cursor ?? null } });
  }
  draft(id: string): DraftDoc {
    let d = this.drafts.get(id);
    if (!d) {
      const doc = new Y.Doc(), aware = new Awareness(doc);
      d = { doc, text: doc.getText("t"), files: doc.getArray("files"), names: doc.getMap("names"), aware, ready: false }; this.drafts.set(id, d);
      if (id.startsWith(PRIVATE)) { // stays on this PC: never sent to the host or shown to anyone
        const k = "relay." + id, old = localStorage.getItem(k);
        if (old) d.text.insert(0, old);
        d.ready = true; doc.on("update", () => { const t = doc.getText("t").toString(); if (t) localStorage.setItem(k, t); else localStorage.removeItem(k); });
        this.drafts.set(id, d); return d;
      }
      doc.on("update", (u: Uint8Array, o: unknown) => { if (o !== "net") this.tx({ t: "doc", doc: id, update: b64(u) }); });
      aware.on("change", (_: unknown, o: unknown) => { if (o === "local") this.announce(); });
      this.tx({ t: "doc_open", doc: id });
    }
    return d;
  }
}
export function useLive(l: Live) { useSyncExternalStore(l.subscribe, l.snapshot); return l; }
