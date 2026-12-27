import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Here, Point, Room, Rules, View } from '../types'
import { hide, hideAll, lookUp, status } from './answers'
import { ROOM, RULES, VERSION } from './common'
import { call } from './net'

// Two halves of one add-on. friend.tsx is for using a friend's Claude. This file shows this person's own Claude Code
// chats to one friend. Nothing leaves this PC until they paste the friend's link and click what the friend may do: everything, or only watch. The friend's messages are marked as the friend's.
export const view = atom({ plugin: 'relay-share', key: 'view' } as const, null, { shape: 'share-1' })
const room = atom({ plugin: 'relay-share', key: 'room' } as const, ROOM, { shape: 'room-1' })
const rules = atom({ plugin: 'relay-share', key: 'rules' } as const, RULES, { shape: 'rules-1' })


type $ = EngineInterface
export type Conn = { url: string; token: string; number: string; host: string; isAll: boolean; shown: string[]; hidden: string[]; isFull: boolean }
type Block = { type: string; [field: string]: unknown }

// Commands a friend may run by typing them. Anything else that starts with a slash goes to Claude as plain words.
const COMMANDS = new Set(['compact', 'clear', 'model', 'effort', 'context'])
const INVITE = /http:\/\/(\d{1,3}(?:\.\d{1,3}){3}):(\d{2,5})\/?#([0-9a-f]{16,})/i
export const live = { status: 'idle' as string, isPaused: false, turn: '', id: '', invite: '', isTicking: false, isPulling: false, room: 0, folder: '', since: 0, typing: 0, busyAt: 0, point: null as Point, isAwake: false, infoAt: 0, info: {} as Record<string, unknown>, rows: new Map<string, string>(), marked: new Set<string>(), said: new Set<string>(), isRoomLoaded: false, isOn: false, wasShown: false, checkAt: 0, readAt: 0, beatAt: 0, sent: '', done: [] as string[], had: new Set<string>(), incoming: '', draft: '' }

// Tailscale's own addresses, or this PC. Never the open internet.
function isPrivate(ip: string): boolean {
  const [a = 0, b = 0] = ip.split('.').map(Number)
  return ip === '127.0.0.1' || (a === 100 && b >= 64 && b <= 127)
}

export async function load($: $): Promise<Conn | undefined> {
  return ((await $.store.get('conn')) ?? undefined) as Conn | undefined
}
export const isShown = (c: Conn, id: string): boolean => !c.hidden.includes(id) && (c.isAll || c.shown.includes(id)) && !live.isPaused

// What is said and done, without pictures, Claude's private thinking or the notes the app adds (they can hold personal settings).
const tidy = (t: string): string => t.replace(/<(system-reminder|local-command-caveat|command-message)>[\s\S]*?(?:<\/\1>|$)/g, '')
  .replace(/<command-name>([\s\S]*?)<\/command-name>\s*(?:<command-args>([\s\S]*?)<\/command-args>)?/g, (_, name: string, args = '') => `${name} ${args}`.trim())
  .replace(/<\/?local-command-std(?:out|err)>/g, '').trim()
const cut = (t: string, n: number): string => (t.length > n ? `${t.slice(0, n)}\n[shortened]` : t)
function flat(content: unknown): string {
  if (typeof content === 'string') return tidy(content)
  return Array.isArray(content) ? content.map(b => (b?.type === 'text' ? tidy(String(b.text ?? '')) : b?.type === 'image' ? '[image]' : '')).filter(Boolean).join('\n') : ''
}
function clean(blocks: readonly Block[]): Block[] {
  return blocks.flatMap((b): Block[] => {
    if (b.type === 'text') {
      const text = tidy(String(b.text ?? ''))
      return text ? [{ type: 'text', text: cut(text, 100_000) }] : []
    }
    if (b.type === 'tool_use') {
      const input = JSON.stringify(b.input ?? {})
      return [{ type: 'tool_use', id: b.id, name: b.name, input: input.length > 30_000 ? { shortened: input.slice(0, 30_000) } : b.input }]
    }
    if (b.type === 'tool_result') return [{ type: 'tool_result', tool_use_id: b.tool_use_id, is_error: b.is_error, content: cut(flat(b.content), 6000) }]
    // Keep a small PNG so a friend can see a picture that was shared; the engine has already downscaled it. Larger or other formats stay as a label, to keep the sync light.
    if (b.type === 'image') {
      const src = (b as { source?: { type?: string; media_type?: string; data?: string } }).source
      const data = src?.type === 'base64' && src.media_type === 'image/png' ? String(src.data ?? '') : ''
      return data && data.length < 260_000 ? [b] : [{ type: 'text', text: '[image]' }]
    }
    return b.type === 'document' ? [{ type: 'text', text: '[document]' }] : []
  })
}
export async function getRules($: $): Promise<Rules> {
  return { ...RULES, ...((await $.store.get('rules')) as Partial<Rules> | null | undefined) }
}
export async function setRules($: $, next: Partial<Rules>): Promise<void> {
  const now = { ...(await getRules($)), ...next }
  await $.store.set('rules', now)
  await update($, rules, () => now)
  live.beatAt = 0
  await tick($)
}

/** The shared space: lists, side chat, history and who is doing what. */
export async function roomDo($: $, op?: object): Promise<string> {
  const c = await load($)
  if (!c || !live.isOn) return "You're not connected right now."
  try {
    const r = await getRules($)
    const here: Here = { isAway: r.isAway, status: r.status, typing: live.typing, point: live.point, chat: live.id, tz: -new Date().getTimezoneOffset(), ...(live.draft ? { draft: live.draft } : {}) }
    const got = await call<Partial<Room>>($, c, 'POST', '/api/friends/room', { rev: live.room, here, ...(op ? { op } : {}) })
    if (got.status !== 200) return got.data.error ?? "That didn't work. Try again."
    if (got.data.items) await setRoom($, got.data as Room)
    return ''
  } catch {
    return "Can't reach your friend right now."
  }
}
async function setRoom($: $, next: Room): Promise<void> {
  live.room = next.rev
  const c = await load($)
  for (const x of next.items) {
    if (live.said.has(x.id)) continue
    live.said.add(x.id)
    if (live.isRoomLoaded && x.host && (x.kind === 'talk' || x.kind === 'wave')) $.ui.toast(x.kind === 'talk' ? `${x.by}: ${x.text.slice(0, 120)}` : `${x.by} ${x.text}`)
  }
  live.isRoomLoaded = true
  await update($, room, () => next)
  await drawMarks($, next, c?.host || 'Friend')
}
/** Puts the friend's pointer and reactions on the messages here. Only the rows that change are drawn again. */
async function drawMarks($: $, now: Room, name: string): Promise<void> {
  const want = new Map<string, { name: string; color: string; x: number; y: number; faces: string }>()
  const at = now.them?.point
  const has = (await getRules($)).hasCursors
  for (const [row, k] of live.rows) {
    const faces = now.items.filter(x => x.kind === 'react' && x.data?.k === k).map(x => x.text).join('')
    const isHere = has && at?.k === k
    if (faces || isHere) want.set(row, { name: isHere ? name : '', color: '#c2613f', x: at?.x ?? 0, y: at?.y ?? 0, faces })
  }
  for (const id of new Set([...live.marked, ...want.keys()])) {
    const m = want.get(id)
    await $.state.set({ plugin: 'relay-share', key: 'points', id }, m ? [m] : [])
    if (m) live.marked.add(id)
    else live.marked.delete(id)
  }
}

async function getInfo($: $): Promise<Record<string, unknown>> {
  const now = await $.clock.now()
  if (now > live.infoAt) {
    live.infoAt = now + ((await getRules($)).isLight ? 45_000 : 15_000)
    const [use, model, git] = await Promise.all([$.session.usage().catch(() => null), $.session.model().catch(() => ''), status($).catch(() => ({ branch: '', changed: 0 }))])
    live.info = { model, context: Math.round(use?.context.percent ?? 0), limits: (use?.rateLimits ?? []).map(l => ({ kind: l.kind, used: Math.round(l.percentUsed) })), ...git }
  }
  return { ...live.info, folder: live.folder.split(/[\\/]/).pop(), since: live.since, isLight: (await getRules($)).isLight, version: VERSION }
}

/** Keeps the PC from falling asleep while its owner is away. One open chat does it for all of them. */
async function stayAwake($: $): Promise<void> {
  const now = await $.clock.now()
  const had = (await $.store.get('awake')) as { id: string; at: number } | undefined
  if (had && had.id !== live.id && now - had.at < 20_000) return
  await $.store.set('awake', { id: live.id, at: now })
  if (live.isAwake) return
  live.isAwake = true
  void (async () => {
    try {
      const code = "$t=Add-Type -PassThru -Name P -Namespace W -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint s);'; while($true){[void]$t::SetThreadExecutionState([uint32]1); Start-Sleep 30}"
      for await (const _ of $.process.spawn({ argv: ['powershell.exe', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', code] })) if (!(await getRules($)).isAway) break
    } catch {
      // it only means the PC may sleep
    } finally {
      live.isAwake = false
    }
  })()
}

async function chat($: $): Promise<{ title: string; messages: { role: string; content: Block[] }[] }> {
  const r = await getRules($)
  const all = await $.session.messages({ as: 'api', last: r.isLight ? 50 : 100 })
  const messages = (Array.isArray(all) ? all : []).map(m => ({ role: m.role, content: clean(m.content as readonly Block[]) })).filter(m => m.content.length)
  while (messages.length > 1 && JSON.stringify(messages).length > 2_000_000) messages.splice(0, Math.ceil(messages.length / 4))
  const first = messages.find(m => m.role === 'user')?.content.find(b => b.type === 'text')?.text
  const safe: { role: string; content: Block[] }[] = []
  for (const m of messages) { let c = await hideAll($, m.content); if (r.noImages) c = c.map((b: Block) => b.type === 'image' ? { type: 'text', text: '[picture hidden]' } : b); safe.push({ role: m.role, content: c }) }
  return { title: (await hide($, String(first ?? '').split('\n')[0]!.slice(0, 80))) || 'New chat', messages: safe }
}

// --- saved chats, for a friend with full control. Only what was said and done is read out of the files, never the rest.
type Saved = { id: string; title: string; folder: string; at: number }
const titles = new Map<string, { at: number; title: string; folder: string }>()
async function projects($: $): Promise<string> {
  const own = await $.env.get('CLAUDE_CONFIG_DIR')
  return `${own ?? `${(await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'))}/.claude`}/projects`
}
function lines(text: string): any[] {
  return text.split('\n').flatMap(l => { try { return l ? [JSON.parse(l)] : [] } catch { return [] } })
}
async function saved($: $): Promise<{ path: string; id: string; at: number; size: number }[]> {
  const root = await projects($)
  const found: { path: string; id: string; at: number; size: number }[] = []
  for (const d of await $.fs.list(root)) {
    if (d.kind !== 'dir') continue
    for (const f of await $.fs.list(`${root}/${d.name}`)) if (f.kind === 'file' && /^[0-9a-f-]{36}\.jsonl$/.test(f.name)) found.push({ path: `${root}/${d.name}/${f.name}`, id: f.name.slice(0, 36), at: f.mtimeMs, size: f.size })
  }
  return found.sort((a, b) => b.at - a.at)
}
async function past($: $, c: Conn, chatId: string): Promise<unknown> {
  const all = (await saved($)).filter(f => !c.hidden.includes(f.id))
  const closed = (await getRules($)).folders
  if (!chatId) {
    const list: Saved[] = []
    for (const f of all.slice(0, 150)) {
      let t = titles.get(f.id)
      if (!t) {
        const rows = lines(await $.fs.read(f.path, { length: 100_000 }))
        const said = rows.filter(r => r.type === 'user' && !r.isMeta && !r.isSidechain).map(r => flat(r.message?.content)).find(Boolean) ?? ''
        t = { at: f.at, title: said.split('\n')[0]!.slice(0, 80), folder: String(rows.find(r => r.cwd)?.cwd ?? '') }
        titles.set(f.id, t)
      }
      if (t.title && !closed.includes(t.folder)) list.push({ id: f.id, title: await hide($, t.title), folder: t.folder.split(/[\\/]/).pop() ?? '', at: f.at })
    }
    return { chats: list }
  }
  const f = all.find(x => x.id === chatId)
  if (!f) return { messages: [] }
  const from = Math.max(0, f.size - 3_000_000) // the newest part of a long chat
  const rows = lines(await $.fs.read(f.path, { offset: from, length: 3_000_000 }))
  const messages = rows.filter(r => (r.type === 'user' || r.type === 'assistant') && !r.isMeta && !r.isSidechain && r.message).map(r => ({ role: r.type as string, content: clean(typeof r.message.content === 'string' ? [{ type: 'text', text: r.message.content }] : r.message.content) })).filter(m => m.content.length)
  if (rows.some(r => closed.includes(String(r.cwd ?? '')))) return { messages: [] }
  while (messages.length > 1 && JSON.stringify(messages).length > 2_000_000) messages.splice(0, Math.ceil(messages.length / 4))
  return { messages: await hideAll($, messages), isCut: from > 0 }
}

export async function show($: $, next: View | null): Promise<void> {
  if (JSON.stringify(await read($, view)) !== JSON.stringify(next)) await update($, view, () => next)
}
async function drop($: $, why: string): Promise<void> {
  await $.store.set('conn', null)
  live.isOn = false
  await show($, null)
  if (why) $.ui.toast(why)
}
export async function change($: $, how: (c: Conn, id: string) => Partial<Conn>): Promise<void> {
  const c = await load($)
  if (!c) return
  await $.store.set('conn', { ...c, ...how(c, await $.session.id()) })
  live.readAt = live.beatAt = 0
  await tick($)
}
export async function leave($: $): Promise<void> {
  const c = await load($)
  await drop($, '')
  if (c) await call($, c, 'POST', '/api/friends/hide', {}).catch(() => undefined)
}

// Shows this chat as it changes. Everything is re-read from the store, so a switch in one chat reaches the others.
export async function tick($: $): Promise<void> {
  if (live.isTicking) return
  live.isTicking = true
  const c = await load($).catch(() => undefined)
  try {
    if (!c) return void (live.invite || (await show($, null)))
    const id = await $.session.id()
    const now = await $.clock.now()
    if (live.id && live.id !== id) {
      // /clear starts a new chat in the same window
      if (live.wasShown) await call($, c, 'POST', '/api/friends/hide', { session: live.id })
      live.wasShown = false
      live.sent = ''
    }
    live.id = id
    live.folder = await $.session.cwd()
    const r = await getRules($)
    if (JSON.stringify(await read($, rules)) !== JSON.stringify(r)) await update($, rules, () => r)
    if (r.idleDisconnect && live.since === 0 && now > live.readAt + r.idleDisconnect * 60_000 && live.readAt > 0) {
      await drop($, `Disconnected after ${r.idleDisconnect} minutes of no activity.`)
      return
    }
    if (r.until && now > r.until && c.isFull) {
      await $.store.set('rules', { ...r, until: 0 })
      await $.store.set('conn', { ...c, isFull: false, isAll: false })
      $.ui.toast(`${c.host || 'Your friend'} can only watch now. The time you set is up.`)
      return
    }
    if (r.pausedUntil && now > r.pausedUntil) await $.store.set('rules', { ...r, pausedUntil: 0 })
    live.isPaused = r.pausedUntil > now || r.folders.includes(live.folder)
    if (r.isAway) await stayAwake($)
    const seen = (status: View['status'], host = c.host): View => ({ status, number: c.number, host: host || 'your friend', isShown: isShown(c, id), isFull: c.isFull, isPaused: live.isPaused })
    if (!live.isOn || now >= live.checkAt) {
      const me = await call<{ device?: { status: string }; host?: string }>($, c, 'GET', '/api/me')
      if (me.status === 401 || me.data.device?.status === 'revoked') return void (await drop($, 'Your friend ended the connection. They need to send a new invite.'))
      if (me.status !== 200) throw new Error('not answering')
      live.isOn = me.data.device?.status === 'active'
      live.checkAt = now + 30_000
      if (me.data.host && me.data.host !== c.host) await $.store.set('conn', { ...((await load($)) ?? c), host: me.data.host === 'Host' ? '' : me.data.host })
      if (!live.isOn) return void (await show($, seen('pending')))
    }
    const shown = isShown(c, id)
    if (!shown && live.wasShown) await call($, c, 'POST', '/api/friends/hide', { session: id })
    live.wasShown = shown
    await show($, seen('on'))
    if (!shown || now < (live.status === 'idle' ? live.readAt : r.isLight ? live.busyAt : 0)) return
    live.busyAt = now + 4000
    live.readAt = now + (r.isLight ? 30_000 : 10_000)
    const { title, messages } = await chat($)
    const all = JSON.stringify(messages)
    const isNew = all !== live.sent
    const beat = `${live.status} ${c.isFull}`
    if (!isNew && beat === live.incoming && now < live.beatAt) return
    const got = await call<{ known?: boolean }>($, c, 'POST', '/api/friends/push', { session: id, title, state: live.status, canSend: c.isFull, canApprove: c.isFull, info: await getInfo($), ...(isNew ? { messages } : {}) })
    if (got.status !== 200) return void (live.isOn = false)
    live.sent = got.data.known ? all : ''
    live.incoming = beat
    live.beatAt = now + 10_000
  } catch {
    live.isOn = false
    const had = await read($, view)
    if (c) await show($, { status: 'lost', number: c.number, host: c.host || 'your friend', isShown: had?.isShown ?? false, isFull: c.isFull })
  } finally {
    live.isTicking = false
  }
}

async function countToday($: $): Promise<boolean> {
  const max = (await getRules($)).perDay
  if (!max) return true
  const day = new Date(await $.clock.now()).toDateString()
  const had = (await $.store.get('count')) as { day: string; n: number } | undefined
  const n = had?.day === day ? had.n : 0
  if (n >= max) return false
  await $.store.set('count', { day, n: n + 1 })
  return true
}

// Waits for the friend's messages. The switch is read again right before each one goes in.
export async function pull($: $): Promise<void> {
  if (live.isPulling || !live.isOn) return
  live.isPulling = true
  try {
    const id = await $.session.id()
    const c = await load($)
    if (!c || !c.isFull || !isShown(c, id) || !live.sent) return
    const got = await call<{ stop?: boolean; room?: Room | null; wants?: { id: string; chat: string; want?: { kind?: string } }[]; send?: { id: string; text: string }[] }>($, c, 'POST', '/api/friends/pull', { session: id, done: live.done, room: live.room }, 30_000)
    if (got.status !== 200) return
    if (got.data.room) await setRoom($, got.data.room)
    for (const w of got.data.wants ?? []) {
      const still = await load($)
      if (!still?.isFull || !isShown(still, id)) return
      const kind = w.want?.kind ?? 'past'
      const data = kind === 'past' ? (still.isAll ? await past($, still, w.chat).catch(() => ({ chats: [], messages: [] })) : { chats: [], messages: [] }) : await lookUp($, w.want).catch(() => ({ error: "That couldn't be read on your friend's PC." }))
      if (kind === 'put' || kind === 'get') void roomDo($, { do: 'add', kind: 'log', text: kind === 'put' ? `got a file from ${c.host || 'your friend'}` : `${c.host || 'Your friend'} saved ${String((w.want as any)?.path ?? 'a file')}` })
      await call($, c, 'POST', '/api/friends/give', { id: w.id, data }, 30_000)
    }
    if (got.data.stop && live.turn) {
      $.ui.toast(`${c.host || 'Your friend'} stopped Claude`)
      await $.turn.abort({ turnId: live.turn })
      void roomDo($, { do: 'add', kind: 'log', text: `${c.host || 'Your friend'} stopped Claude` })
    }
    const offered = got.data.send ?? []
    live.done = offered.map(m => m.id)
    for (const m of offered) {
      if (live.had.has(m.id)) continue
      live.had.add(m.id)
      const still = await load($)
      if (!still?.isFull || !isShown(still, id)) return
      const who = still.host || 'A friend'
      if (!(await countToday($))) {
        $.ui.toast(`${who} reached today's message limit`)
        void roomDo($, { do: 'add', kind: 'log', text: 'today\'s message limit is reached, so a message was not sent to Claude' })
        continue
      }
      $.ui.toast(`${who} sent a message`)
      const failed = (): void => $.ui.toast(`A message from ${who} wasn't sent to Claude.`)
      const [, command = '', args = ''] = /^\/([a-z-]+)(?:\s+([\s\S]*))?$/.exec(m.text) ?? []
      if (COMMANDS.has(command)) {
        void $.command.run({ command, args }).then(() => undefined, failed)
        continue
      }
      void $.prompt.submit({ text: `${who} says, through Relay: ${m.text}`, ...(live.status === 'idle' ? {} : { wait: false }) })
        .then(r => { if (r.drop !== undefined) failed() }, failed)
    }
  } catch {
    // the next try comes by itself
  } finally {
    live.isPulling = false
  }
}

export async function connect($: $, isFull: boolean): Promise<void> {
  const m = INVITE.exec(live.invite)
  if (!m) return
  live.invite = ''
  const fail = async (why: string): Promise<void> => { await show($, null); $.ui.toast(why) }
  const url = `http://${m[1]}:${m[2]}`
  const name = ((await $.env.get('USERNAME')) ?? (await $.env.get('USER')) ?? 'Friend').slice(0, 40)
  try {
    const got = await call<{ token?: string; device?: { verify: string } }>($, { url }, 'POST', '/api/pair', { code: m[3], name, color: '#2f7f86', shows: true })
    if (!got.data.token || !got.data.device) return void (await fail(got.data.error ?? "Your friend's Relay didn't accept that invite."))
    const id = await $.session.id()
    const next: Conn = { url, token: got.data.token, number: got.data.device.verify, host: '', isAll: isFull, shown: [id], hidden: [], isFull }
    await $.store.set('conn', next)
    live.isOn = false
    live.sent = ''
    await tick($)
  } catch {
    await fail("Your friend's PC didn't answer. Check three things: Tailscale says Connected on both PCs, you accepted the PC they shared, and their Claude is open.")
  }
}

// Nothing is sent yet: this only puts the question above the message box.
export async function begin($: $, text: string): Promise<string> {
  const m = INVITE.exec(text)
  if (!m || !isPrivate(m[1]!)) return "That isn't an invite link. Copy the whole line your friend sent you and try again."
  live.invite = text
  await show($, { status: 'ask', number: '', host: 'Your friend', isShown: false, isFull: false })
  return 'One more click: choose what your friend can do, above the message box.'
}
