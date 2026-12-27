import { atom, read, update } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import type { Ask, Files, Friend, Item, Line, Open, Point, Prefs, Room, Rules } from '../types'
import { BUILD, FACES, LISTS, NEWS, PREFS, QUICK, ROOM, RULES, SOUNDS, VERSION, ago, isSecretFile, mark, risk, rps, timeOf } from './common'
import { call } from './net'
import { begin, change, getRules, leave, live as mine, roomDo, setRules } from './share'

// The panel for using a friend's Claude. A small program that comes with the add-on (relay-host.exe) listens on this PC's
// Tailscale address, so the friend's add-on can reach it. It starts only after the person here chooses to connect.
type $ = EngineInterface
export const PANE = 'friend'
const PORT = 47821
const URL = `http://127.0.0.1:${PORT}`
const TAILSCALE = 'https://tailscale.com/download'
const HELP = 'https://github.com/emburwastaken/claude-relay#readme'
let hostSecrets: boolean | null = null
const INSTALL = "[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; irm 'https://raw.githubusercontent.com/emburwastaken/claude-relay/main/install.ps1' | iex"
const DNSFIX = "Get-NetIPConfiguration | ? {$_.IPv4DefaultGateway -and $_.NetAdapter.Status -eq 'Up' -and $_.InterfaceDescription -notmatch 'Tailscale|WireGuard|VPN|Radmin'} | % { Set-DnsClientServerAddress -InterfaceIndex $_.InterfaceIndex -ServerAddresses ('1.1.1.1','1.0.0.1','8.8.8.8') }; Clear-DnsClientCache; Write-Host 'Done. Now try opening github.com in your browser.'"
// The Relay mark — the same icon the desktop app used. Drawn as a small logo at the top of the panel on surfaces that can show SVG.
const LOGO = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><rect width="256" height="256" rx="58" fill="#cf6646"/><g transform="translate(7 5)"><path d="M116.8 117.4L130.6 190.2L118.1 195.0L108.9 118.5ZM112.7 119.2L84.9 176.9L73.8 174.3L105.7 115.4ZM108.7 118.4L47.7 156.8L38.2 146.0L104.8 111.4ZM105.6 115.4L39.7 110.9L37.9 99.7L106.5 107.4ZM104.8 111.3L45.1 67.5L51.0 55.5L109.9 105.1ZM106.3 107.5L82.5 43.8L93.0 37.2L114.0 105.1ZM109.8 105.1L127.4 31.1L140.7 31.8L117.5 107.3ZM113.8 105.0L161.2 59.0L170.7 65.2L119.1 111.0ZM117.3 107.1L187.9 92.4L192.9 104.8L118.6 115.0Z" fill="#fffaf3" stroke="#fffaf3" stroke-width="7" stroke-linejoin="round"/><path d="M130 130l24 82 18-34 36-14Z" fill="#fffaf3" stroke="#fffaf3" stroke-width="10" stroke-linejoin="round"/></g></svg>'
// Read-only tools that auto-approve can safely allow (no writes, no commands).
const SAFE_READS = new Set(['Read', 'Grep', 'Glob', 'LS', 'NotebookRead'])
// A stable, friendly colour for someone's presence avatar, picked from their name.
const AVATAR_COLORS = ['#cf6646', '#2f7f86', '#7a63c4', '#c47a3d', '#4a8a52', '#b1507e']
const colorOf = (name: string): string => AVATAR_COLORS[[...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % AVATAR_COLORS.length]!
// Short per-tab tips shown by the "?" button, so people aren't lost.
const TIPS: Record<Friend['tab'], string[]> = {
  chat: ['Type at the bottom to message their Claude.', 'When Claude needs an OK, Approve/Deny buttons appear here.', 'Click a message for reactions, reply, pin and copy.', '"↓ Latest" jumps to the newest message.'],
  together: ['Shared to-do, ideas and notes you both see.', 'Send a quick note or a poll to your friend.', 'React, play a quick game, or say goodnight.'],
  files: ["Browse the project and open files.", "See what changed, or a file's history.", 'Send a file from your PC by pasting its path.'],
  more: ['Turn notifications, sounds and Do Not Disturb on or off.', 'Reduce motion turns off animations and live cursors.', 'Check the connection if something seems off.'],
}
const EMPTY: Friend = { step: 'start', tab: 'chat', waiting: [], chats: [], past: [], at: '', lines: null, picked: {}, note: '', chosen: '', find: '', list: 'todo', files: null, checks: null, isSure: '', update: '', queue: [], ping: 0, openDraft: false, showHelp: false, openKeys: [], onlyAsks: false, chatFind: '' }
const state = atom({ plugin: 'relay-share', key: 'friend' } as const, EMPTY, { shape: 'friend-2' })
const room = atom({ plugin: 'relay-share', key: 'room' } as const, ROOM, { shape: 'room-1' })
const prefs = atom({ plugin: 'relay-share', key: 'prefs' } as const, PREFS, { shape: 'prefs-1' })
const rules = atom({ plugin: 'relay-share', key: 'rules' } as const, RULES, { shape: 'rules-1' })
const view = atom({ plugin: 'relay-share', key: 'view' } as const, null, { shape: 'share-1' })
const MODELS = [['', 'Change model'], ['default', 'Default'], ['opus', 'Opus'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku']] as const
const EFFORT = ['', 'low', 'medium', 'high', 'xhigh', 'max'] as const

const live = { isOpen: false, isStarting: false, isLooking: false, token: '', startedAt: 0, pastAt: 0, readKey: '', asked: new Set<string>(), share: '', room: 0, device: '', point: null as Point, busy: new Map<string, string>(), up: new Map<string, boolean>(), said: new Set<string>(), isRoomLoaded: false, quote: '', isUp: false, unblocked: false, lastLook: 0, updAt: 0, logoTaps: 0 }

async function set($: $, next: Partial<Friend>): Promise<void> {
  await update($, state, is => ({ ...is, ...next }))
}
async function host<T>($: $, method: 'GET' | 'POST', path: string, body?: object): Promise<{ status: number; data: T & { error?: string }; ms: number }> {
  const t0 = Date.now()
  const got = await call<T>($, { url: URL, token: live.token }, method, path, body, 30_000)
  return { ...got, ms: Date.now() - t0 }
}

/** Runs something from a button and puts what went wrong where the person is looking. */
async function act($: $, what: () => Promise<{ status: number; data: { error?: string } } | void>): Promise<boolean> {
  try {
    const got = await what()
    const isFine = !got || got.status === 200
    await set($, { note: isFine ? '' : (got.data.error ?? "That didn't work. Try again.") })
    return isFine
  } catch {
    await set($, { note: "The connection stopped. It starts again by itself in a few seconds." })
    return false
  }
}

async function address($: $): Promise<string> {
  const got = await $.process.run(['C:\\Program Files\\Tailscale\\tailscale.exe', 'ip', '-4'], { timeoutMs: 8000 }).catch(() => null)
  const ip = got?.exitCode === 0 ? (got.stdout.trim().split(/\s+/)[0] ?? '') : ''
  return /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/.test(ip) ? ip : ''
}

async function folder($: $): Promise<string> {
  return `${(await $.process.hookEnv()).CLAUDE_PLUGIN_DATA}/friend`
}

/** Stop any running relay-host so a fresh copy can take the port. */
async function killHost($: $): Promise<void> {
  await $.process.run(['taskkill', '/F', '/IM', 'relay-host.exe']).catch(() => {})
  await $.clock.sleep(700)
}

/** Unblock the exe (remove Zone.Identifier) and add a Defender exclusion so AV false positives don't silently kill the host. */
async function unblock($: $, exe: string): Promise<void> {
  if (live.unblocked) return
  live.unblocked = true
  const dir = exe.replace(/[/\\][^/\\]+$/, '')
  await $.process.run(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command',
    `Get-ChildItem '${dir}' -Recurse | Unblock-File -ErrorAction SilentlyContinue; ` +
    `try { Add-MpPreference -ExclusionPath '${dir}' -ErrorAction Stop } catch {}; ` +
    `try { Add-MpPreference -ExclusionProcess '${exe}' -ErrorAction Stop } catch {}`
  ], { timeoutMs: 10_000 }).catch(() => undefined)
}

/** If the exe was quarantined or deleted, try to restore it from the zip. */
async function repair($: $, exe: string): Promise<boolean> {
  const stat = await $.fs.stat(exe).catch(() => null)
  if (stat) return true
  $.ui.log('relay-host.exe missing — attempting restore from zip', { to: 'debug' })
  const zip = `${$.plugin.root}/bin/relay-host.zip`
  const zipStat = await $.fs.stat(zip).catch(() => null)
  if (!zipStat) return false
  const dir = exe.replace(/[/\\][^/\\]+$/, '')
  await $.process.run(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command',
    `Expand-Archive -Path '${zip}' -DestinationPath '${dir}' -Force; ` +
    `Get-ChildItem '${dir}' -Recurse | Unblock-File -ErrorAction SilentlyContinue`
  ], { timeoutMs: 15_000 }).catch(() => undefined)
  return (await $.fs.stat(exe).catch(() => null)) !== null
}

/** One copy serves every open chat. When the chat that started it closes, another one starts it again. */
async function ensure($: $): Promise<boolean> {
  const dir = await folder($)
  live.token = (await $.fs.read(`${dir}/key`).catch(() => '')).trim()
  if (live.token) {
    const me = await host($, 'GET', '/api/me').catch(() => null)
    if (me?.status === 200) return true
  }
  const now = await $.clock.now()
  if (live.isStarting || now < live.startedAt + 4000) return false
  const ip = await address($)
  if (!ip) return false
  // We only get here without a working host. If something is still listening on our port, it's a
  // leftover copy (e.g. from before an update) whose key no longer matches — replacing it lets the
  // fresh copy bind the port and hand us a key that works, instead of "isn't paired" forever.
  const health = await host($, 'GET', '/api/health').catch(() => null)
  if (health?.status === 200) await killHost($)
  const exe = `${$.plugin.root}/bin/relay-host.exe`
  await unblock($, exe)
  if (!(await repair($, exe))) return false
  live.isStarting = true
  live.startedAt = now
  void (async () => {
    try {
      const argv = [exe, '--data', dir, '--port', String(PORT), '--ui', `${$.plugin.root}/bin`, '--node', 'none', '--worker', 'none', '--token-out', `${dir}/key`, '--listen', ip]
      for await (const piece of $.process.spawn({ argv })) if (piece.stream === 'stderr') $.ui.log(piece.text, { to: 'debug' })
    } catch (e) {
      $.ui.log(String(e), { to: 'debug' })
      if (String(e).includes('EPERM') || String(e).includes('denied') || String(e).includes('quarantine')) {
        live.unblocked = false
        await unblock($, exe)
      }
    } finally {
      live.isStarting = false
    }
  })()
  for (let i = 0; i < 20; i++) {
    await $.clock.sleep(250)
    live.token = (await $.fs.read(`${dir}/key`).catch(() => '')).trim()
    const me = live.token ? await host<{ device?: { name: string } }>($, 'GET', '/api/me').catch(() => null) : null
    if (me?.status !== 200) continue
    if (me.data.device?.name === 'Host') await host($, 'POST', '/api/me', { name: ((await $.env.get('USERNAME')) ?? 'Your friend').slice(0, 40), color: '#c2613f' })
    return true
  }
  return false
}

const cut = (t: string, n: number): string => (t.length > n ? `${t.slice(0, n)}\n[There is more. This is only the start.]` : t)
function detail(tool: string, input: any): string {
  if (tool === 'ExitPlanMode' && typeof input?.plan === 'string') return cut(input.plan, 12_000)
  if (typeof input?.command === 'string') return cut(input.command, 6000)
  return cut(Object.entries(input ?? {}).map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`).join('\n'), 6000)
}
function toAsk(a: { id: string; tool: string; input: any; more?: { keep?: boolean } | null }): Ask {
  const questions = a.tool === 'AskUserQuestion' && Array.isArray(a.input?.questions) ? a.input.questions.map((q: any) => ({ question: String(q.question), options: (q.options ?? []).map((o: any) => String(o.label)) })) : []
  const i = a.input ?? {}
  const minus = typeof i.old_string === 'string' ? i.old_string.split('\n') : []
  const plus = typeof i.new_string === 'string' ? i.new_string.split('\n') : typeof i.content === 'string' ? i.content.split('\n') : []
  const isDiff = typeof i.file_path === 'string' && minus.length + plus.length > 0 && minus.length + plus.length < 1500
  return {
    id: a.id, tool: a.tool, questions, detail: questions.length || isDiff ? '' : detail(a.tool, i), path: String(i.file_path ?? ''), command: typeof i.command === 'string' ? i.command : '', why: String(i.description ?? ''), risk: risk(a.tool, i), canKeep: a.more?.keep === true,
    diff: isDiff ? [`@@ -${minus.length ? 1 : 0},${minus.length} +1,${plus.length} @@`, ...minus.map((l: string) => `-${l}`), ...plus.map((l: string) => `+${l}`)].join('\n') : '',
  }
}
function toLines(messages: { role: string; content: any; ts?: number }[]): Line[] {
  return messages.flatMap(m => (Array.isArray(m.content) ? m.content : [])
    .flatMap((b: any): Line[] => {
      if (b.type === 'text') return [{ k: mark(String(b.text)), who: m.role === 'user' ? 'person' : 'claude', text: cut(String(b.text).replace(/^([^\n]{1,60}?) says, through Relay: /, '$1: '), 8000), ts: m.ts }]
      if (b.type === 'image' && b.source?.type === 'base64' && typeof b.source.data === 'string') return [{ k: mark(`img${b.source.data.length}`), who: m.role === 'user' ? 'person' : 'claude', text: '', png: b.source.data, ts: m.ts }]
      return b.type === 'tool_use' ? [{ k: '', who: 'tool', text: `${b.name} ${String(b.input?.command ?? b.input?.file_path ?? b.input?.pattern ?? b.input?.description ?? '').split('\n')[0]!.slice(0, 120)}`.trim() }] : []
    })).slice(-80)
}

const nameOf = (c: { id: string; title: string }, p: Prefs): string => p.names[c.id] ?? c.title
async function setPrefs($: $, next: Partial<Prefs>): Promise<void> {
  const now = { ...PREFS, ...((await $.store.get('prefs')) as Partial<Prefs> | undefined), ...next }
  await $.store.set('prefs', now)
  await update($, prefs, () => now)
}
/** A message in Claude, and if switched on, a Windows notification and a sound. Quiet mode and per-chat mute suppress everything except the toast. */
async function alert($: $, title: string, text: string, kind: 'ask' | 'done' | 'talk', chatId?: string): Promise<void> {
  $.ui.toast(`${title}: ${text}`)
  const p = await read($, prefs)
  const entry = `${new Date().toLocaleTimeString()} ${kind}: ${title} — ${text}`.slice(0, 200)
  await setPrefs($, { alertLog: [...p.alertLog, entry].slice(-50) })
  if (p.isQuiet) return
  if (chatId && p.muted.includes(chatId)) return
  if (p.following && chatId && chatId !== p.following) return
  const lvl = chatId ? (p.level[chatId] ?? 'all') : 'all'
  if (lvl === 'none') return
  if (lvl === 'asks' && kind !== 'ask') return
  if (p.hasAlerts) {
    await $.ui.notify(text, { title, key: `friend-${kind}` }).catch(() => undefined)
    void $.process.run(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', '[void][System.Reflection.Assembly]::LoadWithPartialName("Microsoft.VisualBasic"); [Microsoft.VisualBasic.Interaction]::AppActivate((Get-Process -Id $PID).MainWindowTitle)'], { timeoutMs: 3000 }).catch(() => undefined)
  }
  if (p.hasSound) {
    const snd = kind === 'ask' ? 'Windows Notify System Generic' : (p.sound || 'chimes')
    void $.process.run(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', `(New-Object Media.SoundPlayer "$env:WINDIR\\Media\\${snd}.wav").PlaySync()`], { timeoutMs: 8000 }).catch(() => undefined)
  }
}

/** The shared space, from this side. */
async function roomSync($: $, op?: object): Promise<string> {
  const now = await read($, state)
  const p = await read($, prefs)
  const here = { status: p.status, point: p.hasCursors ? live.point : null, chat: now.at.split('~')[1] ?? '', tz: -new Date().getTimezoneOffset(), ...(mine.draft ? { draft: mine.draft } : {}) }
  const got = await host<Partial<Room>>($, 'POST', `/api/friends/room/${live.device}`, { rev: live.room, here, ...(op ? { op } : {}) })
  if (got.status !== 200) return got.data.error ?? "That didn't work. Try again."
  if (!got.data.items) return ''
  live.room = got.data.rev ?? 0
  for (const x of got.data.items) {
    if (live.said.has(x.id)) continue
    live.said.add(x.id)
    if (live.isRoomLoaded && !x.host && (x.kind === 'talk' || x.kind === 'wave')) await alert($, x.by, x.text.slice(0, 200), 'talk')
  }
  live.isRoomLoaded = true
  await update($, room, () => got.data as Room)
  return ''
}
/** One way to change the shared space from either side. */
async function share($: $, op: object): Promise<void> {
  const why = (await read($, state)).step === 'chat' ? await roomSync($, op).catch(() => "Can't reach your friend right now.") : await roomDo($, op)
  await set($, { note: why })
}
/** One of each face per person: pressing it again takes it back. */
async function react($: $, k: string, face: string): Promise<void> {
  const had = (await read($, room)).items.find(x => x.kind === 'react' && x.host && x.data?.k === k && x.text === face)
  await share($, had ? { do: 'del', id: had.id } : { do: 'add', kind: 'react', text: face, data: { k } })
  await set($, { chosen: '' })
}
export function pointAt(to: Point): void {
  live.point = to
}
export async function chosen($: $, k: string): Promise<void> {
  await set($, { chosen: (await read($, state)).chosen === k ? '' : k })
}

async function wanted<T>($: $, want: object): Promise<(T & { error?: string }) | null> {
  const got = await host<T>($, 'POST', `/api/friends/do/${live.device}`, { session: await sessionAt($), want }).catch(() => null)
  const error = !got ? "Can't reach your friend's PC right now." : got.status !== 200 || got.data.error ? (got.data.error ?? "That didn't work. Try again.") : ''
  await set($, { note: error })
  return error || !got ? null : got.data
}
async function sessionAt($: $): Promise<string> {
  const now = await read($, state)
  return now.chats.find(c => c.id === now.at && c.live)?.id.split('~')[1] ?? ''
}
async function openFiles($: $, kind: Files['kind'], path = ''): Promise<void> {
  await set($, { note: 'Loading', files: { kind, path, list: [], text: '', png: '', note: '' } })
  if (kind === 'file' && /\.png$/i.test(path)) {
    const got = await wanted<{ bytes: string }>($, { kind: 'read', path })
    return void (got && (await set($, { files: { kind, path, list: [], text: '', png: got.bytes, note: '' } })))
  }
  const got = await wanted<{ list?: Files['list']; text?: string }>($, { kind: ({ folder: 'tree', file: 'read' } as Record<string, string>)[kind] ?? kind, path, text: path })
  if (got) await set($, { files: { kind, path, list: got.list ?? [], text: got.text ?? '', png: '', note: got.list && !got.list.length ? 'Nothing here.' : '' } })
}
async function downloads($: $): Promise<string> {
  return `${(await $.env.get('USERPROFILE')) ?? ''}/Downloads`
}
async function put($: $, name: string, data: string | { base64: string }): Promise<void> {
  const dir = await downloads($)
  const clean = name.replace(/[^\p{L}\p{N}._ -]/gu, '_')
  let to = clean
  for (let i = 1; await $.fs.exists(`${dir}/${to}`); i++) to = `${i}-${clean}`
  await $.fs.write(`${dir}/${to}`, data)
  await set($, { note: `Saved in your Downloads as ${to}.` })
}
async function saveFile($: $, path: string): Promise<void> {
  const got = await wanted<{ bytes: string }>($, { kind: 'get', path })
  if (got) await put($, path.split('/').pop() ?? 'file', { base64: got.bytes })
}
async function sendFile($: $, typed: string): Promise<void> {
  const path = typed.trim().replace(/^"|"$/g, '')
  if (!path) return
  const is = await $.fs.stat(path).catch(() => null)
  if (is?.kind !== 'file') return void (await set($, { note: "That file isn't there. In File Explorer, right-click the file and choose Copy as path, then paste it here." }))
  if (is.size > 3_000_000) return void (await set($, { note: 'That file is too big. The most is 3 MB.' }))
  const got = await wanted<{ path: string }>($, { kind: 'put', name: path.split(/[\\/]/).pop(), bytes: (await $.fs.read(path, { as: 'bytes' })).base64 })
  if (got) await set($, { note: `Sent. It's in their project as ${got.path}. You can ask Claude to use it.` })
}
async function saveChat($: $): Promise<void> {
  const now = await read($, state)
  const title = now.chats.find(c => c.id === now.at)?.title ?? 'Chat'
  await put($, `${title.slice(0, 50)}.md`, `# ${title}\n\n${(now.lines ?? []).map(l => (l.who === 'tool' ? `> ${l.text}` : `**${l.who === 'claude' ? 'Claude' : 'You two'}:** ${l.text}`)).join('\n\n')}\n`)
}
/** Says in plain words what works and what doesn't. */
async function check($: $): Promise<void> {
  await set($, { note: 'Checking' })
  const ip = await address($)
  const warp = await $.process.run(['C:\\Program Files\\Cloudflare\\Cloudflare WARP\\warp-cli.exe', 'status'], { timeoutMs: 5000 }).catch(() => null)
  const isWarp = /:\s*Connected/i.test(warp?.stdout ?? '')
  const now = await read($, state)
  const isUp = live.token !== '' && (await host($, 'GET', '/api/me').catch(() => null))?.status === 200
  const there = now.chats.find(c => c.live)
  await set($, { note: '', checks: [
    { isFine: ip !== '', text: ip ? 'Tailscale is connected.' : 'Tailscale is not connected. Click its icon near the clock and connect.' },
    ...(isWarp ? [{ isFine: false, text: 'Cloudflare WARP is on. It can block Tailscale. Turn it off, then restart Tailscale.' }] : []),
    { isFine: isUp, text: isUp ? "This add-on's program is running." : "This add-on's program is not running. This can happen if antivirus blocked it. Click Connect again — the add-on will try to fix it automatically." },
    { isFine: !!there, text: there ? `${there.friend}'s PC is answering.` : "Your friend's PC is not answering. It has to be on, with Claude open and a Code chat open." },
    ...(there?.info?.version && there.info.version !== BUILD ? [{ isFine: false, text: 'You and your friend are on different versions. Both of you should update to the latest.' }] : []),
  ] })
}
async function lookForUpdate($: $): Promise<void> {
  const got = await $.http.fetch('https://raw.githubusercontent.com/emburwastaken/claude-relay/main/packages/claude-share-mod/.claude-plugin/plugin.json', { timeoutMs: 8000 }).catch(() => null)
  const v = got?.status === 200 ? /"version":\s*"(\d+\.\d+\.\d+)"/.exec(got.text)?.[1] : undefined
  const big = (s: string): number => s.split('.').reduce((n, x) => n * 1000 + Number(x), 0)
  if (v && big(v) > big(BUILD)) await set($, { update: v })
}
/** Runs the installer in the background to update the add-on, then asks the person to restart Claude. */
async function runUpdate($: $): Promise<void> {
  $.ui.toast('Updating in the background. When it finishes (about a minute), fully restart Claude to load the new version.')
  try {
    for await (const _ of $.process.spawn({ argv: ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', INSTALL] })) { /* let it run to completion */ }
    $.ui.toast('Update downloaded. Now fully restart Claude (right-click its icon near the clock → Quit) to finish.')
  } catch {
    $.ui.toast("Couldn't update automatically. Use \"Copy the command\" and paste it into PowerShell.")
  }
}

/** Keeps the panel up to date. Does nothing until this person has chosen to connect to a friend. */
export async function look($: $): Promise<void> {
  if (live.isLooking || !(await $.store.get('friend'))) return
  const gap = (((await $.store.get('prefs')) as Partial<Prefs> | undefined)?.syncSecs ?? 2) * 1000
  if (gap > 2500) { const t = Date.now(); if (live.lastLook && t - live.lastLook < gap) return; live.lastLook = t }
  if (Date.now() - live.updAt > 1_800_000) { live.updAt = Date.now(); void lookForUpdate($) }
  const saved = (await $.store.get('prefs')) as Partial<Prefs> | undefined
  if (saved && JSON.stringify({ ...PREFS, ...saved }) !== JSON.stringify(await read($, prefs))) await update($, prefs, () => ({ ...PREFS, ...saved }))
  live.isLooking = true
  try {
    if (!(await ensure($)) || !live.isOpen) return
    const was = await read($, state)
    const [people, got] = await Promise.all([
      host<{ id: string; name: string; verify: string; status: string; caps: string[] }[]>($, 'GET', '/api/devices'),
      host<(Omit<Open, 'asks'> & { asks: { id: string; tool: string; input: any; more?: { keep?: boolean } | null }[] })[]>($, 'GET', '/api/friends'),
    ])
    if (people.status !== 200 || got.status !== 200) return
    if (got.ms > 0) await set($, { ping: got.ms })
    const chats: Open[] = got.data.map(c => ({ id: c.id, friend: c.friend, title: c.title, state: c.state, canSend: c.canSend, live: c.live, rev: c.rev, queued: c.queued, info: c.info, asks: c.asks.map(toAsk) }))
    const waiting = people.data.filter(d => d.status === 'pending').map(d => ({ id: d.id, name: d.name, number: d.verify }))
    const isJoined = people.data.some(d => d.status === 'active' && d.caps.includes('chats.show'))
    for (const c of chats) {
      const name = nameOf(c, await read($, prefs))
      for (const a of c.asks) if (!live.asked.has(a.id)) {
        live.asked.add(a.id)
        if ((await read($, prefs)).autoReads && !a.risk && a.questions.length === 0 && SAFE_READS.has(a.tool)) { await answer($, c, a, true); continue }
        await alert($, `${c.friend}'s Claude needs an answer`, `${a.tool} in ${name}`, 'ask', c.id)
      }
      const before = live.busy.get(c.id)
      if (before && before !== 'idle' && c.state === 'idle' && !c.asks.length && (await read($, prefs)).isDoneToo) await alert($, `${c.friend}'s Claude is done`, name, 'done', c.id)
      if (c.state === 'error' && before !== 'error' && (await read($, prefs)).hasErrors) await alert($, `${c.friend}'s Claude hit an error`, name, 'ask', c.id)
      live.busy.set(c.id, c.state)
    }
    for (const d of new Set(chats.map(c => c.id.split('~')[0]!))) {
      const is = chats.some(c => c.live && c.id.startsWith(d))
      const name = chats.find(c => c.id.startsWith(d))!.friend
      if (live.up.has(d) && live.up.get(d) !== is) { $.ui.toast(is ? `${name} is online` : `${name}'s PC stopped answering`); if (is && (await read($, prefs)).hasSound) void $.process.run(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', '(New-Object Media.SoundPlayer "$env:WINDIR\\Media\\chimes.wav").PlaySync()'], { timeoutMs: 8000 }).catch(() => undefined) }
      live.up.set(d, is)
    }
    const at = was.at || (chats.find(c => c.asks.length)?.id ?? chats.find(c => c.live)?.id ?? '')
    const next: Partial<Friend> = { waiting, chats, at }
    const today = new Date().toDateString()
    const p2 = await read($, prefs)
    if (p2.lastDay !== today && chats.some(c => c.live)) {
      const streak = p2.lastDay ? p2.streak + 1 : 1
      await setPrefs($, { lastDay: today, streak })
      $.ui.toast(p2.lastDay ? `Welcome back! ${'🔥'.repeat(Math.min(5, streak))} ${streak} day${streak > 1 ? 's' : ''} in a row.` : '🎉 You are connected! Have fun working together.')
    }
    if (isJoined && (was.step === 'start' || was.step === 'invite' || was.step === 'tailscale')) next.step = 'chat'
    live.device = at.split('~')[0] || chats[0]?.id.split('~')[0] || ''
    if (live.device) { await roomSync($); await flushQueue($) }
    const now = await $.clock.now()
    const full = chats.find(c => c.live && c.canSend)
    if (full && now > live.pastAt) {
      live.pastAt = now + 120_000
      const device = full.id.split('~')[0]!
      const old = await host<{ chats?: { id: string; title: string; folder: string }[] }>($, 'GET', `/api/friends/past/${device}`).catch(() => null)
      if (old?.status === 200) next.past = (old.data.chats ?? []).slice(0, 60).map(c => ({ id: `${device}~${c.id}`, label: `${c.title.slice(0, 50)}${c.folder ? ` (${c.folder})` : ''}` }))
    }
    const c = chats.find(x => x.id === at)
    if (c && (p2.read[at] ?? -1) !== c.rev) await setPrefs($, { read: { ...p2.read, [at]: c.rev } })
    const key = `${at} ${c ? c.rev : 'past'}`
    if (at && key !== live.readKey) {
      const [device, session] = at.split('~')
      const m = await host<{ messages?: { role: string; content: unknown }[] | null }>($, 'GET', c ? `/api/friends/chat/${encodeURIComponent(at)}` : `/api/friends/past/${device}?chat=${session}`)
      if (m.status === 200) {
        next.lines = toLines(m.data.messages ?? [])
        live.readKey = key
      }
    }
    const isSame = JSON.stringify({ ...was, ...next }) === JSON.stringify(was)
    if (!isSame) await set($, next)
    if (next.lines || chats.some(x => x.id === at && x.asks.length && !was.chats.find(y => y.id === at)?.asks.length)) void $.ui.scroll({ in: PANE, to: 'end' }).catch(() => undefined)
  } catch {
    // the next look comes by itself
  } finally {
    live.isLooking = false
  }
}

function steps(link: string, share: string): string {
  let n = 0
  const s = (): string => `STEP ${++n}`
  return [
    "Let's set up Claude Relay so we can use the same Claude together, live, from our own PCs.", '',
    "It means I can jump in, lend a hand, or approve things even when you're away - and you can do the same with mine. It's free, private (just our two PCs), and you can switch it off whenever you want.", '',
    "Setup is one command that does everything itself. About 3 minutes, once. Just follow the steps in order.", '',
    '--------------------', '',
    `${s()}: Install everything (one command)`,
    'Right-click the Windows Start button (bottom-left of your screen), click "Terminal" or "Windows PowerShell", then paste this and press Enter:', '',
    INSTALL, '',
    'This sets up the Claude add-on, installs Tailscale (the free private link between our PCs), and fixes common connection problems - all on its own. Click "Yes" if Windows asks for permission.', '',
    `${s()}: Sign into Tailscale`,
    "Tailscale should open on its own - sign in (it's free). This is what lets our two PCs find each other.", '',
    ...(share ? [`${s()}: Accept my link`, `Open this and click Accept: ${share}`, 'This lets your PC connect to mine.', ''] : []),
    `${s()}: Restart Claude and connect`,
    'Fully quit Claude (right-click its icon near the clock, click Quit) and open it again. Then start a Code chat and paste this line:', '',
    `/friend ${link}`, '',
    `${s()}: Turn it on`,
    'Click "Allow everything", then tell me the number you see so I can check it matches mine.', '',
    '--------------------', '',
    "What this lets me do: see your Claude chats, send messages, approve what Claude does, and open files in your projects - so I can help or approve things while you're away. You can turn it off any time with the buttons above your message box.", '',
    "If the command won't download, or websites won't open in your browser: your internet provider may be blocking GitHub. Open \"Terminal (Admin)\" (right-click Start), paste the line below, press Enter, then try the command above again:", '',
    DNSFIX, '',
    "If /friend isn't a command: make sure you FULLY quit and reopened Claude (not just a new chat).",
    'The /friend line above works once and lasts one hour. If it stops working, ask me for a new one.',
  ].join('\n')
}

async function web($: $, url: string): Promise<void> {
  await $.process.run(['explorer.exe', url]).catch(() => $.ui.toast(`Open ${url} in your browser.`))
}
async function connect($: $): Promise<void> {
  await $.store.set('friend', true)
  if (!(await address($))) return void (await set($, { step: 'tailscale', note: '' }))
  await set($, { step: 'invite', note: 'Getting ready. If Windows or antivirus asks about relay-host, click Allow.' })
  live.startedAt = 0
  const isUp = await ensure($)
  await set($, { note: isUp ? '' : "It hasn't started yet. If Windows asked about relay-host, click Allow, then try again." })
}
async function copySteps($: $, surface: any): Promise<void> {
  const ip = await address($)
  if (!ip) return void (await set($, { step: 'tailscale' }))
  await set($, { note: 'Getting your invite ready…' })
  const up = await ensure($)
  if (!up) return void (await set($, { note: 'Relay is still starting on your PC. If Windows or your antivirus asked about relay-host, click Allow — then tap this button again in a moment.' }))
  try {
    const got = await host<{ code: string }>($, 'POST', '/api/invites')
    if (got.status !== 200) return void (await set($, { note: 'Not quite ready yet — give it a few seconds and tap the button again.' }))
    const took = await $.ui.copy({ text: steps(`http://${ip}:${PORT}/#${got.data.code}`, live.share), surface })
    if (!took.isCopied) return void (await set($, { note: "Couldn't copy to the clipboard. Tap the button once more." }))
    await set($, { note: '' })
    $.ui.toast('Copied! Paste it into a message to your friend.')
  } catch {
    await set($, { note: 'The connection dropped for a second. Tap the button again.' })
  }
}
async function answer($: $, chat: Open, ask: Ask, allow: boolean, answers?: Record<string, string>, extra?: { note?: string; keep?: boolean; command?: string }): Promise<void> {
  if (await act($, () => host($, 'POST', `/api/friends/chat/${encodeURIComponent(chat.id)}/decide`, { ask: ask.id, allow, ...(answers ? { answers } : {}), ...(extra ? { extra } : {}) }))) await set($, { picked: {}, isSure: '' })
  await look($)
}
async function pick($: $, chat: Open, ask: Ask, question: string, choice: string): Promise<void> {
  if (!choice.trim()) return
  const picked = { ...(await read($, state)).picked, [`${ask.id} ${question}`]: choice }
  await set($, { picked })
  const all = ask.questions.map(q => [q.question, picked[`${ask.id} ${q.question}`]] as const)
  if (all.every(([, a]) => a)) await answer($, chat, ask, true, Object.fromEntries(all) as Record<string, string>)
}
async function send($: $, chat: Open, text: string): Promise<void> {
  if (!text.trim()) return
  const quote = text.startsWith('/') ? '' : live.quote
  const ok = await act($, () => host($, 'POST', `/api/friends/chat/${encodeURIComponent(chat.id)}`, { text: quote + text }))
  if (ok) {
    live.quote = ''
    const pr = await read($, prefs); const n = pr.together + 1; await setPrefs($, { together: n })
    if ([10, 50, 100, 500, 1000, 5000].includes(n)) $.ui.toast(`🎉 ${n} messages together with your friend!`)
  } else {
    const q = (await read($, state)).queue
    if (q.length < 20) await set($, { queue: [...q, `${chat.id}\t${quote}${text}`], note: "Queued — it'll send when the connection is back." })
  }
  await look($)
}
async function flushQueue($: $): Promise<void> {
  const now = await read($, state)
  if (!now.queue.length) return
  const sent: number[] = []
  for (let i = 0; i < now.queue.length; i++) {
    const [chatId, ...rest] = now.queue[i]!.split('\t')
    const text = rest.join('\t')
    const ok = await host($, 'POST', `/api/friends/chat/${encodeURIComponent(chatId!)}`, { text }).catch(() => null)
    if (ok?.status === 200) sent.push(i)
    else break
  }
  if (sent.length) {
    const q = now.queue.filter((_, i) => !sent.includes(i))
    await set($, { queue: q, note: q.length ? `${sent.length} sent, ${q.length} still queued.` : `${sent.length} queued message${sent.length > 1 ? 's' : ''} sent.` })
  }
}

export async function openPane($: $): Promise<void> {
  live.isOpen = true
  live.pastAt = 0
  await $.ui.open({ id: PANE, title: "Friend's Claude" })
  void lookForUpdate($)
  void look($)
}

export function friend(on: On): void {
  on('ui.close', { id: PANE }, ($, e, next) => {
    live.isOpen = false
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    if (e.surface !== 'desktop' && e.surface !== 'terminal') return next(e)
    const els = $.ui.resolve(e)
    const { Box, Button, Client, Code, Image, Input, Markdown, Progress, Select, Text } = els
    // The Relay mark at the top of the panel, so it feels like the app. SVG only on surfaces that draw it (desktop); a small glyph on the terminal.
    const Svg = (els as { Svg?: typeof Box }).Svg
    const brandInner = Svg
      ? <Box gap="sm" alignItems="center"><Svg {...({ source: LOGO, alt: 'Claude Relay', width: 20, height: 20 } as any)} /><Text weight="semibold">Claude Relay</Text></Box>
      : <Text weight="semibold" color="#cf6646">◆ Claude Relay</Text>
    const brand = <Button key="brand" plain onPress={() => { live.logoTaps++; if (live.logoTaps >= 5) { live.logoTaps = 0; $.ui.toast('✨ Thanks for using Claude Relay — made with care. ✨') } }}>{brandInner}</Button>
    const now = await read($, state)
    live.isOpen = true
    const note = now.note !== '' && <Text color="warning">{now.note}</Text>
    const p = await read($, prefs)
    const shared_ = await read($, room)
    const tabs = (list: [Friend['tab'], string][]) => <Box gap="sm" flexWrap="wrap">{list.map(([id, label]) => <Button key={`tab-${id}`} label={label} variant={now.tab === id ? 'primary' : undefined} onPress={() => void set($, { tab: id, note: '' })} />)}</Box>
    const onOff = (key: string, label: string, is: boolean, flip: () => Promise<void>) => <Box justifyContent="space-between" alignItems="center" gap="md"><Text>{label}</Text><Button key={key} label={is ? 'On' : 'Off'} variant={is ? 'primary' : undefined} onPress={() => void flip()} /></Box>
    const faces = (k: string) => { const f = shared_.items.filter(x => x.kind === 'react' && x.data?.k === k && k !== ''); return f.length > 0 && <Text>{f.map(x => x.text).join(' ')}</Text> }
    const clock = await $.clock.now()
    const listOf = (kind: string): Item[] => shared_.items.filter(x => x.kind === kind)
    const myStatus = now.step === 'chat' ? p.status : (await read($, rules)).status
    const history = listOf('log').slice(-15).reverse()
    const together = (
      <Box flexDirection="column" gap="lg">
        <Box flexDirection="column" gap="sm">
          <Text weight="semibold">Talk</Text>
          <Text dimColor>Only you two see this. Claude doesn't.</Text>
          {listOf('talk').slice(-20).map(x => <Text><Text weight="semibold">{x.by}</Text> {x.text} <Text dimColor size="footnote">{ago(clock - x.ts)}</Text></Text>)}
          <Input key="talk" placeholder="Write to your friend" submitLabel="send" value="" onSubmit={text => void (text.trim() && share($, { do: 'add', kind: 'talk', text }))} />
          <Box gap="sm" flexWrap="wrap">
            <Button key="wave" label="👋 Wave" onPress={() => void share($, { do: 'add', kind: 'wave', text: 'waved at you' })} />
            <Button key="five" label="🙌 High five" onPress={() => void share($, { do: 'add', kind: 'wave', text: 'gave you a high five' })} />
            <Button key="look" label="Come look" onPress={() => void share($, { do: 'add', kind: 'wave', text: 'wants you to look at Claude' })} />
            <Button key="gn" label="Goodnight" onPress={() => void share($, { do: 'add', kind: 'wave', text: 'says goodnight' })} />
            <Button key="coin" label="Flip a coin" onPress={() => void share($, { do: 'add', kind: 'talk', text: `flipped a coin: ${Math.random() < 0.5 ? 'heads' : 'tails'}` })} />
            <Button key="dice" label="Roll a die" onPress={() => void share($, { do: 'add', kind: 'talk', text: `rolled a ${1 + Math.floor(Math.random() * 6)}` })} />
            <Button key="rps" label="Rock paper scissors" onPress={() => { const me = Math.floor(Math.random() * 3); const them = Math.floor(Math.random() * 3); const names = ['rock', 'paper', 'scissors']; void share($, { do: 'add', kind: 'talk', text: `played ${names[me]} vs ${names[them]}: ${rps(me, them) === 'draw' ? 'draw!' : rps(me, them) === 'win' ? 'I win!' : 'you win!'}` }) }} />
          </Box>
          <Input key="poll" placeholder="Quick poll (comma-separated options)" submitLabel="ask" value="" onSubmit={text => void (text.trim() && share($, { do: 'add', kind: 'talk', text: `Poll: ${text.trim()}` }))} />
          <Input key="status" label="My status" placeholder="for example: eating, back in 20" submitLabel="save" value={myStatus} onSubmit={text => void (now.step === 'chat' ? setPrefs($, { status: text.trim().slice(0, 80) }) : setRules($, { status: text.trim().slice(0, 80) }))} />
          {shared_.them?.tz !== undefined && shared_.them.tz !== -new Date(clock).getTimezoneOffset() && <Text dimColor>It's {new Date(clock + shared_.them.tz * 60_000).toISOString().slice(11, 16)} where your friend is.</Text>}
        </Box>
        <Box flexDirection="column" gap="sm">
          <Select key="list" label="List" value={now.list} options={LISTS.map(([value, label]) => ({ value, label: `${label}${listOf(value).filter(x => !x.done).length ? ` (${listOf(value).filter(x => !x.done).length})` : ''}` }))} onSelect={v => void set($, { list: v })} />
          {listOf(now.list).length === 0 && <Text dimColor>Nothing here yet.</Text>}
          {listOf(now.list).slice(-40).map(x => (
            <Box justifyContent="space-between" alignItems="center" gap="sm">
              <Text dimColor={x.done}>{now.list === 'todo' || now.list === 'bug' || now.list === 'goal' ? (x.done ? '☑ ' : '☐ ') : ''}{x.text}{x.data?.who ? ` (${x.data.who} is on it)` : ''}</Text>
              <Box gap="xs">
                {['todo', 'bug', 'goal'].includes(now.list) && <Button key={`done-${x.id}`} label={x.done ? 'Not done' : 'Done'} onPress={() => void share($, { do: 'set', id: x.id, done: !x.done })} />}
                {['todo', 'bug'].includes(now.list) && !x.done && !x.data?.who && <Button key={`own-${x.id}`} label="I've got it" onPress={async () => void share($, { do: 'set', id: x.id, data: { who: ((await $.env.get('USERNAME')) ?? 'Someone').slice(0, 40) } })} />}
                <Button key={`del-${x.id}`} label="×" onPress={() => void share($, { do: 'del', id: x.id })} />
              </Box>
            </Box>
          ))}
          {now.list !== 'pin' && <Input key="add" placeholder="Add to this list" submitLabel="add" value="" onSubmit={text => void (text.trim() && share($, { do: 'add', kind: now.list, text }))} />}
        </Box>
        <Box flexDirection="column" gap="xs">
          <Text weight="semibold">What happened</Text>
          {history.length === 0 && <Text dimColor>Approvals and changes show up here.</Text>}
          {history.map(x => <Text dimColor>{x.text}, {ago(clock - x.ts)}</Text>)}
        </Box>
      </Box>
    )
    const back = <Button key="back" label="Back" onPress={() => void set($, { step: now.chats.length ? 'chat' : 'start', note: '' })} />

    const updateBanner = now.update !== '' ? (
      <Box gap="sm" alignItems="center" justifyContent="space-between" flexWrap="wrap" padding="sm" borderStyle="round" borderColor="info">
        <Text color="info">A new version of Claude Relay is ready.</Text>
        <Box gap="sm" flexWrap="wrap">
          <Button key="update-now" label="Update now" variant="primary" onPress={() => void runUpdate($)} />
          <Button key="update-copy" label="Copy the command" onPress={async e2 => { await $.ui.copy({ text: INSTALL, surface: e2.surface }); $.ui.toast('Copied. Paste it into PowerShell, then fully restart Claude.') }} />
        </Box>
      </Box>
    ) : null

    const waiting = now.waiting.map(w => (
      <Box flexDirection="column" gap="sm" borderStyle="round" borderColor="warning" padding="sm">
        <Text weight="semibold">Is this your friend?</Text>
        <Text>{w.name} wants to connect. Ask them which number they see. It should be:</Text>
        <Text weight="semibold">{w.number}</Text>
        <Box gap="sm">
          <Button key={`yes-${w.id}`} label="Yes, it matches" variant="primary" onPress={async () => { await act($, () => host($, 'POST', `/api/devices/${w.id}`, { action: 'approve' })); void $.process.run(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', '(New-Object Media.SoundPlayer "$env:WINDIR\\Media\\chimes.wav").PlaySync()'], { timeoutMs: 8000 }).catch(() => undefined); $.ui.toast(`${w.name} is connected.`); await look($) }} />
          <Button key={`no-${w.id}`} label="No" onPress={async () => { await act($, () => host($, 'POST', `/api/devices/${w.id}`, { action: 'revoke' })); await look($) }} />
        </Box>
      </Box>
    ))

    const shared = await read($, view)
    if ((now.step === 'start' || now.step === 'mine') && shared?.status === 'on') {
      const r = await read($, rules)
      const toggle = (key: string, label: string, is: boolean, flip: () => Promise<void>) => (
        <Box justifyContent="space-between" alignItems="center" gap="md">
          <Text>{label}</Text>
          <Button key={key} label={is ? 'On' : 'Off'} variant={is ? 'primary' : undefined} onPress={() => void flip()} />
        </Box>
      )
      const at = await $.clock.now()
      if (hostSecrets === null) { try { hostSecrets = (await $.fs.list(await $.session.cwd())).some(f => isSecretFile(f.name)) } catch { hostSecrets = false } }
      return (
        <Box flexDirection="column" gap="lg" padding="md">
          {updateBanner}
          <Text weight="semibold">{shared.host} {r.pausedUntil > at ? "can't see your chats right now" : shared.isFull ? 'can use your Claude' : 'can watch'}</Text>
          {hostSecrets && <Box padding="sm" borderStyle="round" borderColor="warning"><Text color="warning">Heads up: this project folder has files that can hold passwords (like .env). Relay already hides those, but double-check before sharing sensitive work.</Text></Box>}
          {tabs([['chat', 'Settings'], ['together', 'Together']])}
          {now.tab === 'together' ? together : (
            <Box flexDirection="column" gap="md">
              {toggle('away', "I'm away", r.isAway, () => setRules($, { isAway: !r.isAway }))}
              <Text dimColor>Tells {shared.host} you're gone and keeps this PC awake.</Text>
              {toggle('light', 'Light mode', r.isLight, () => setRules($, { isLight: !r.isLight }))}
              <Text dimColor>Does less in the background. Keep it on if this PC is slow.</Text>
              {toggle('cursors', 'Live cursors', r.hasCursors, () => setRules($, { hasCursors: !r.hasCursors }))}
              {toggle('risky', 'Only I approve risky commands', r.isRiskMine, () => setRules($, { isRiskMine: !r.isRiskMine }))}
              {toggle('noimg', "Don't share pictures", r.noImages, () => setRules($, { noImages: !r.noImages }))}
              <Text dimColor>Keeps images in your chats private — your friend sees "[picture hidden]" instead.</Text>
              <Input key="own" label="Only I approve commands with these words" placeholder="for example: push, publish" submitLabel="save" value={r.ownOnly} onSubmit={text => void setRules($, { ownOnly: text.slice(0, 500) })} />
              <Select key="until" label="Full control ends" value={r.until ? 'set' : '0'} options={[{ value: '0', label: 'When I say so' }, ...(r.until ? [{ value: 'set', label: `In ${Math.max(1, Math.round((r.until - at) / 60_000))} min` }] : []), { value: '60', label: 'In 1 hour' }, { value: '240', label: 'In 4 hours' }, { value: '720', label: 'In 12 hours' }]} onSelect={async v => { if (v !== 'set') await setRules($, { until: Number(v) ? (await $.clock.now()) + Number(v) * 60_000 : 0 }) }} />
              <Select key="perday" label="Messages a day" value={String(r.perDay)} options={['0', '10', '25', '50', '100'].map(v => ({ value: v, label: v === '0' ? 'No limit' : v }))} onSelect={v => void setRules($, { perDay: Number(v) })} />
              <Select key="idle" label="Disconnect after idle" value={String(r.idleDisconnect)} options={[{ value: '0', label: 'Never' }, { value: '60', label: '1 hour' }, { value: '240', label: '4 hours' }, { value: '480', label: '8 hours' }]} onSelect={v => void setRules($, { idleDisconnect: Number(v) })} />
              <Box gap="sm" flexWrap="wrap">
                <Button key="pause" label={r.pausedUntil > at ? 'Share again' : 'Pause for an hour'} onPress={async () => { const t0 = await $.clock.now(); await setRules($, { pausedUntil: r.pausedUntil > t0 ? 0 : t0 + 3_600_000 }) }} />
                <Button key="project" label={r.folders.includes(mine.folder) ? 'Show this project' : 'Hide this project'} onPress={() => void setRules($, { folders: r.folders.includes(mine.folder) ? r.folders.filter(f => f !== mine.folder) : [...r.folders, mine.folder].slice(-100) })} />
                <Button key="level" label={shared.isFull ? 'Only let them watch' : 'Allow everything'} onPress={() => void change($, c => ({ isFull: !c.isFull, isAll: !c.isFull }))} />
                <Button key="leave" label="Disconnect" onPress={() => void leave($)} />
              </Box>
            </Box>
          )}
          {note}
          <Button key="theirs" label={`Use ${shared.host}'s Claude too`} onPress={() => void connect($)} />
        </Box>
      )
    }

    if (now.step === 'start') {
      return (
        <Box flexDirection="column" gap="lg" padding="md">
          {brand}
          {updateBanner}
          {!p.seenTour && (
            <Box flexDirection="column" gap="sm" padding="md" borderStyle="round" borderColor="promptBorder">
              <Text weight="semibold">Welcome to Claude Relay</Text>
              <Text>You and a friend can use the same Claude together, from your own PCs — see each other's chats live, type into them, and approve what Claude does, even when one of you is away.</Text>
              <Text dimColor>Pick one of the two options below to begin. Once you connect, tabs appear up top: Chat, Together (notes and fun), Files, and More for settings. You're always in control and can stop any time.</Text>
              <Box><Button key="tour" label="Got it" variant="primary" onPress={() => void setPrefs($, { seenTour: true })} /></Box>
            </Box>
          )}
          <Text weight="semibold">Use Claude together with a friend</Text>
          {waiting}
          <Box flexDirection="column" gap="xs">
            <Button key="theirs" label="Use my friend's Claude" variant="primary" onPress={() => void connect($)} />
            <Text dimColor>You see their chats here, send messages, and approve things when they're away.</Text>
          </Box>
          <Box flexDirection="column" gap="xs">
            <Button key="mine" label="Let my friend use mine" onPress={() => void set($, { step: 'mine', note: '' })} />
            <Text dimColor>They do the same with your Claude. You choose what they can do, and you can stop any time.</Text>
          </Box>
          {note}
        </Box>
      )
    }

    if (now.step === 'mine') {
      return (
        <Box flexDirection="column" gap="md" padding="md">
          <Text weight="semibold">Let my friend use mine</Text>
          <Text>1. Ask your friend to open this same panel and click "Use my friend's Claude". They'll send you a message.</Text>
          <Text>2. Copy the line in it that starts with /friend and paste it here.</Text>
          <Input key="link" placeholder="Paste the line here" submitLabel="continue" value="" onSubmit={async text => { await set($, { note: await begin($, text) }) }} />
          {note}
          {back}
        </Box>
      )
    }

    if (now.step === 'tailscale') {
      return (
        <Box flexDirection="column" gap="md" padding="md">
          <Progress label="Setup" value={1} max={3} valueText="Step 1 of 3" />
          <Text weight="semibold">First, get Tailscale</Text>
          <Text>Tailscale is a free app that makes a private link between your PC and your friend's. Without it, the two PCs can't find each other.</Text>
          <Text>1. Download it, install it, and sign in.</Text>
          <Button key="get" label="Download Tailscale" onPress={() => void web($, TAILSCALE)} />
          <Text>2. Click its icon near the clock. It should say Connected.</Text>
          <Text>3. Come back here.</Text>
          <Button key="ready" label="It says Connected" variant="primary" onPress={() => void connect($)} />
          <Text dimColor>Stuck? Turn off other VPNs, such as Cloudflare WARP, then restart your PC.</Text>
          {note}
          {back}
        </Box>
      )
    }

    if (now.step === 'invite') {
      return (
        <Box flexDirection="column" gap="md" padding="md">
          <Progress label="Setup" value={2} max={3} valueText="Step 2 of 3" />
          <Text weight="semibold">Invite your friend</Text>
          <Text dimColor>You're inviting your friend so you can see and help with their Claude. Do the two steps below, then wait — once they finish, their chats appear here.</Text>
          {waiting}
          <Text weight="semibold">1. Let their PC reach yours</Text>
          <Text dimColor>Your friend's PC connects to this one, so it needs permission. Open Tailscale, find THIS PC in the list, click the three dots → Share, and copy the link it gives you. You only do this once per friend.</Text>
          <Button key="machines" label="Open Tailscale's website" onPress={() => void web($, 'https://login.tailscale.com/admin/machines')} />
          <Input key="share" placeholder="Paste that share link here, then press Enter" submitLabel="save" value={live.share} onSubmit={async text => {
            const link = /https:\/\/login\.tailscale\.com\/[^\s"<>]+/.exec(text)?.[0] ?? ''
            live.share = link
            await set($, { note: link ? 'Saved. Now do step 2.' : "That isn't a Tailscale share link. Copy it again from Tailscale." })
          }} />
          <Text weight="semibold">2. Send your friend the setup</Text>
          <Text dimColor>This copies a ready-made message that walks them through everything. Paste it to your friend in any chat or email.</Text>
          <Button key="copy" label="Copy the setup message for my friend" variant="primary" onPress={p => void copySteps($, p.surface)} />
          <Text weight="semibold">3. Wait for them</Text>
          <Text dimColor>When your friend finishes, a number shows up here. Check it matches the one they tell you — then you're connected.</Text>
          {note}
          {back}
        </Box>
      )
    }

    const chat = now.chats.find(c => c.id === now.at)
    const who = chat?.friend ?? now.chats[0]?.friend ?? 'Your friend'
    const open = new Set(now.chats.map(c => c.id))
    const isStar = (id: string): boolean => p.stars.includes(id)
    const unread = (id: string, rev: number): boolean => id !== now.at && rev > (p.read[id] ?? 0)
    const matches = (s: string): boolean => !now.chatFind || s.toLowerCase().includes(now.chatFind.toLowerCase())
    const unreadCount = now.chats.filter(c => c.live && unread(c.id, c.rev)).length
    const options = [
      ...[...now.chats].filter(c => (!now.onlyAsks || c.asks.length > 0) && matches(nameOf(c, p))).sort((a, b) => Number(b.asks.length > 0) - Number(a.asks.length > 0) || Number(isStar(b.id)) - Number(isStar(a.id))).map(c => ({ value: c.id, label: `${c.asks.length ? 'Needs an answer: ' : c.live ? `${unread(c.id, c.rev) ? '● ' : ''}${isStar(c.id) ? '★ ' : ''}` : 'Closed: '}${nameOf(c, p)}` })),
      ...(now.onlyAsks ? [] : now.past.filter(x => !open.has(x.id) && !p.hidden.includes(x.id) && matches(p.names[x.id] ?? x.label)).sort((a, b) => Number(isStar(b.id)) - Number(isStar(a.id))).map(x => ({ value: x.id, label: `${isStar(x.id) ? '★ ' : ''}Earlier: ${p.names[x.id] ?? x.label}` }))),
    ]
    const canWrite = chat?.live && chat.canSend
    const them = shared_.them
    const info = chat?.info
    const time = await $.clock.now()
    const needle = now.find.toLowerCase()
    const lines = (now.lines ?? []).filter(l => (p.hasCommands || l.who !== 'tool') && (!needle || l.text.toLowerCase().includes(needle)))
    const facts = [info?.model?.replace(/^claude-/, ''), info?.folder, info?.branch && `branch ${info.branch}`, info?.changed ? `${info.changed} changed files` : '', info?.context ? `memory ${info.context}% full` : '', chat?.state !== 'idle' && info?.since ? `working for ${Math.max(1, Math.round((time - info.since) / 60_000))} min` : '', now.ping > 0 ? `${now.ping}ms` : ''].filter(Boolean).join(', ')
    const limits = info?.limits?.filter(l => l.used > 0) ?? []
    const isOnePointed = (k: string): boolean => p.hasCursors && k !== '' && them?.point?.k === k
    return (
      <Box flexDirection="column" gap="md" padding="md">
        {brand}
        {waiting}
        {updateBanner}
        <Box gap="sm" alignItems="center" flexWrap="wrap">
          {tabs([['chat', 'Chat'], ['together', 'Together'], ['files', 'Files'], ['more', 'More']])}
          <Button key="help" label={now.showHelp ? 'Hide tips' : '? Tips'} onPress={() => void set($, { showHelp: !now.showHelp })} />
        </Box>
        {now.showHelp && (
          <Box flexDirection="column" gap="xs" padding="sm" borderStyle="round" borderColor="promptBorder">
            <Text weight="semibold">Quick tips</Text>
            {TIPS[now.tab].map((t, i) => <Text key={`tip-${i}`} dimColor>• {t}</Text>)}
          </Box>
        )}
        {chat?.friend && <Box gap="xs" alignItems="center"><Box backgroundColor={colorOf(who)} paddingX="xs"><Text>{(who[0] ?? '?').toUpperCase()}</Text></Box><Text dimColor>Connected with {who}{them && !them.isAway && them.chat ? ' · here now' : them?.isAway ? ' · away' : ''}{p.streak > 1 ? `  ${'🔥'.repeat(Math.min(5, p.streak))} ${p.streak}` : ''}</Text></Box>}
        {now.tab !== 'more' && (now.chats.length + now.past.length) > 6 && <Input key="chatfind" placeholder="Find a chat by name" submitLabel="find" value={now.chatFind} onSubmit={text => void set($, { chatFind: text.trim() })} />}
        {now.tab !== 'more' && now.chats.length > 1 && <Box gap="sm" flexWrap="wrap" alignItems="center">
          <Button key="needsme" label={now.onlyAsks ? 'Show all chats' : 'Only ones needing me'} variant={now.onlyAsks ? 'primary' : undefined} onPress={() => void set($, { onlyAsks: !now.onlyAsks })} />
          {unreadCount > 0 && <Button key="readall" label={`Mark ${unreadCount} read`} onPress={() => void setPrefs($, { read: { ...p.read, ...Object.fromEntries(now.chats.map(c => [c.id, c.rev])) } })} />}
        </Box>}
        {now.tab !== 'more' && now.chats.reduce((s, c) => s + (c.id === now.at ? 0 : c.asks.length), 0) > 0 && <Text color="warning">{now.chats.reduce((s, c) => s + (c.id === now.at ? 0 : c.asks.length), 0)} request{now.chats.reduce((s, c) => s + (c.id === now.at ? 0 : c.asks.length), 0) > 1 ? 's' : ''} waiting in your other chats.</Text>}
        {now.tab !== 'more' && options.length > 0 && <Select key="chat" label="Chat" options={options} value={now.at} onSelect={async id => { const newest = (now.lines ?? []).filter(l => l.ts).slice(-1)[0]?.ts; if (now.at && newest) await setPrefs($, { seen: { ...p.seen, [now.at]: newest } }); live.readKey = ''; live.quote = ''; await set($, { at: id, lines: null, note: '', chosen: '', find: '', files: null, chatFind: '' }); await look($) }} />}
        {now.tab !== 'more' && now.chatFind !== '' && options.length === 0 && <Text dimColor>No chat matches "{now.chatFind}". Clear the search to see all.</Text>}
        <Text dimColor>
          {!options.length ? "Connected. Your friend's chats show up here when they have a Code chat open in Claude."
            : !chat ? `An earlier chat on ${who}'s PC. To write in it, ask them to open it in Claude.`
            : !chat.live ? `${who}'s PC isn't answering. It may be off or asleep.`
            : chat.asks.length ? `${who}'s Claude needs an answer.` : chat.state === 'idle' ? `${who}'s Claude is ready.` : `${who}'s Claude is working.`}
          {them?.isAway ? ` ${who} is away.` : them?.typing && !them?.draft && time - them.typing < 12_000 ? ` ${who} is typing.` : ''}
          {them?.status ? ` ${who}: ${them.status}` : ''}
        </Text>
        {them?.draft ? (
          <Box flexDirection="column" gap="xs" padding="sm" borderStyle="round" borderColor="promptBorder">
            <Text color="info">✎ {who} is typing…</Text>
            <Text>{now.openDraft || them.draft.length <= 200 ? them.draft : `${them.draft.slice(0, 200)}…`}</Text>
            {them.draft.length > 200 && <Box><Button key="draftmore" label={now.openDraft ? 'Show less' : 'Show more'} onPress={() => void set($, { openDraft: !now.openDraft })} /></Box>}
          </Box>
        ) : null}

        {now.tab === 'together' && together}

        {now.tab === 'files' && (
          <Box flexDirection="column" gap="md">
            {!canWrite ? <Text dimColor>Files work when {who} allows everything and the chat is open on their PC.</Text> : (
              <Box flexDirection="column" gap="sm">
                <Box gap="sm" flexWrap="wrap">
                  <Button key="f-changes" label="Changed files" variant={now.files?.kind === 'changes' ? 'primary' : undefined} onPress={() => void openFiles($, 'changes')} />
                  <Button key="f-all" label="All files" variant={now.files?.kind === 'folder' ? 'primary' : undefined} onPress={() => void openFiles($, 'folder')} />
                  <Button key="f-history" label="History" variant={now.files?.kind === 'history' ? 'primary' : undefined} onPress={() => void openFiles($, 'history')} />
                </Box>
                <Input key="f-find" placeholder="Find a file by name" submitLabel="find" value={now.files?.kind === 'find' ? now.files.path : ''} onSubmit={text => void (text.trim() && openFiles($, 'find', text.trim()))} />
                <Input key="f-grep" placeholder="Search inside files for text" submitLabel="search" value={now.files?.kind === 'grep' ? now.files.path : ''} onSubmit={text => void (text.trim() && openFiles($, 'grep', text.trim()))} />
                <Input key="f-send" placeholder="Send a file: paste its path from your PC" submitLabel="send" value="" onSubmit={text => void sendFile($, text)} />
              </Box>
            )}
            {now.files?.kind === 'grep' && <Text dimColor>{now.files.list.length ? `Found "${now.files.path}" in ${now.files.list.length} place${now.files.list.length > 1 ? 's' : ''}. Tap one to open the file.` : `No matches for "${now.files.path}".`}</Text>}
            {now.files && now.files.path !== '' && now.files.kind !== 'find' && now.files.kind !== 'grep' && (
              <Box gap="sm" alignItems="center" flexWrap="wrap">
                <Text weight="semibold">{now.files.path}</Text>
                <Button key="f-up" label="Up" onPress={() => void openFiles($, 'folder', now.files!.path.split('/').slice(0, -1).join('/'))} />
                {now.files.kind !== 'folder' && <Button key="f-save" label="Save to my PC" onPress={() => void saveFile($, now.files!.path)} />}
                <Button key="f-copy" label="Copy path" onPress={async e2 => { await $.ui.copy({ text: now.files!.path, surface: e2.surface }); $.ui.toast('Path copied') }} />
                {now.files.kind === 'diff' && <Button key="f-whole" label="Whole file" onPress={() => void openFiles($, 'file', now.files!.path)} />}
                <Button key="f-ask" label="Ask Claude about it" onPress={async () => { live.quote = `About the file ${now.files!.path}: `; await set($, { tab: 'chat', note: `Your next message will be about ${now.files!.path}.` }) }} />
              </Box>
            )}
            {now.files?.note && <Text dimColor>{now.files.note}</Text>}
            {now.files?.list.map(f => <Button key={`f-${f.path}`} plain onPress={() => void openFiles($, f.isFolder ? 'folder' : now.files!.kind === 'changes' && f.note !== 'deleted' ? 'diff' : now.files!.kind === 'changes' ? 'diff' : 'file', f.path)}>{f.isFolder ? '▸ ' : ''}{f.name} <Text dimColor>{f.note ?? ''}{!f.isFolder && f.note && parseInt(f.note) > 500 ? ' (large)' : ''}</Text></Button>)}
            {now.files?.png && <Image source={{ png: now.files.png }} columns={Math.min(60, e.props.bodyColumns - 6)} rows={20} alt={now.files.path} />}
            {now.files?.text && (now.files.kind === 'history' ? <Text>{now.files.text}</Text> : <Code source={now.files.text.replace(/[^\P{Cc}\t\n]/gu, '')} path={now.files.path} format={now.files.kind === 'diff' ? 'diff' : 'source'} {...(now.files.kind === 'file' ? { startLine: 1 } : {})} />)}
          </Box>
        )}

        {now.tab === 'more' && (
          <Box flexDirection="column" gap="lg">
            <Box flexDirection="column" gap="sm">
              <Text weight="semibold">Tell me when</Text>
              {onOff('p-alerts', 'Windows notifications', p.hasAlerts, () => setPrefs($, { hasAlerts: !p.hasAlerts }))}
              {onOff('p-sound', 'Sounds', p.hasSound, () => setPrefs($, { hasSound: !p.hasSound }))}
              {p.hasSound && <Select key="p-snd" label="Sound" value={p.sound} options={SOUNDS.map(([value, label]) => ({ value, label }))} onSelect={v => { void setPrefs($, { sound: v }); void $.process.run(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', `(New-Object Media.SoundPlayer "$env:WINDIR\\Media\\${v}.wav").PlaySync()`], { timeoutMs: 5000 }).catch(() => undefined) }} />}
              {onOff('p-done', 'Also when Claude is done', p.isDoneToo, () => setPrefs($, { isDoneToo: !p.isDoneToo }))}
              {onOff('p-errors', 'When Claude hits an error', p.hasErrors, () => setPrefs($, { hasErrors: !p.hasErrors }))}
              {onOff('p-quiet', 'Do not disturb', p.isQuiet, () => setPrefs($, { isQuiet: !p.isQuiet }))}
              <Text dimColor>Do not disturb silences all Windows notifications and sounds. Toasts in Claude still show.</Text>
              {now.at !== '' && <Select key="p-level" label="Notifications for this chat" value={p.level[now.at] ?? (p.muted.includes(now.at) ? 'none' : 'all')} options={[{ value: 'all', label: 'Everything' }, { value: 'asks', label: 'Only when it needs an answer' }, { value: 'none', label: 'Nothing' }]} onSelect={v => void setPrefs($, { level: { ...p.level, [now.at]: v }, muted: p.muted.filter(x => x !== now.at) })} />}
              {now.at !== '' && <Button key="p-follow" label={p.following === now.at ? 'Alerting only this chat ✓' : 'Only alert me about this chat'} variant={p.following === now.at ? 'primary' : undefined} onPress={() => void setPrefs($, { following: p.following === now.at ? '' : now.at })} />}
              {p.following !== '' && p.following !== now.at && <Text dimColor size="footnote">You're only being alerted about one chat right now. Open it and turn this off to hear about all of them.</Text>}
              <Button key="p-test" label="Send a test" onPress={() => void alert($, 'Test', 'This is what it looks like.', 'ask')} />
            </Box>
            {p.alertLog.length > 0 && <Box flexDirection="column" gap="xs">
              <Text weight="semibold">Recent notifications</Text>
              {p.alertLog.slice(-10).reverse().map((a, i) => <Text key={`al-${i}`} dimColor size="footnote">{a}</Text>)}
              <Button key="clear-log" label="Clear history" onPress={() => void setPrefs($, { alertLog: [] })} />
            </Box>}
            <Box flexDirection="column" gap="sm">
              <Text weight="semibold">Chat view</Text>
              {onOff('p-commands', "Show Claude's steps", p.hasCommands, () => setPrefs($, { hasCommands: !p.hasCommands }))}
              {onOff('p-autoreads', 'Auto-approve safe reads (Read, Grep, Glob)', p.autoReads, () => setPrefs($, { autoReads: !p.autoReads }))}
              <Text dimColor>Auto-approve only covers read-only steps. Edits, commands and anything risky still wait for you.</Text>
              {onOff('p-cursors', 'Live cursors', p.hasCursors, () => setPrefs($, { hasCursors: !p.hasCursors }))}
              {onOff('p-compact', 'Compact view', p.isCompact, () => setPrefs($, { isCompact: !p.isCompact }))}
              {onOff('p-motion', 'Reduce motion', p.reduceMotion, () => setPrefs($, { reduceMotion: !p.reduceMotion }))}
              {onOff('p-noimg', "Data saver: don't load pictures", p.hideImages, () => setPrefs($, { hideImages: !p.hideImages }))}
              <Select key="p-sync" label="How often to refresh" value={String(p.syncSecs)} options={[{ value: '2', label: 'Live (most data)' }, { value: '6', label: 'Balanced' }, { value: '15', label: 'Data saver (slowest)' }]} onSelect={v => void setPrefs($, { syncSecs: Number(v) })} />
              <Text dimColor>Compact hides rate limit bars and long details. Reduce motion turns off cursor animations. Refreshing less often, and not loading pictures, use less data.</Text>
              {now.at !== '' && <Input key="rename" label="Name for this chat" placeholder="Only you see it" submitLabel="save" value={p.names[now.at] ?? ''} onSubmit={text => { const names = { ...p.names }; if (text.trim()) names[now.at] = text.trim().slice(0, 80); else delete names[now.at]; void setPrefs($, { names }) }} />}
              {now.at !== '' && <Box gap="sm" flexWrap="wrap">
                <Button key="star" label={isStar(now.at) ? 'Remove star' : 'Star this chat'} onPress={() => void setPrefs($, { stars: isStar(now.at) ? p.stars.filter(x => x !== now.at) : [...p.stars, now.at].slice(-200) })} />
                <Button key="save-chat" label="Save this chat as a file" onPress={() => void act($, () => saveChat($))} />
                {!chat && <Button key="archive" label="Hide from the list" onPress={async () => { await setPrefs($, { hidden: [...p.hidden, now.at].slice(-500) }); await set($, { at: '', lines: null }) }} />}
              </Box>}
              {(now.past?.length ?? 0) > 3 && <Button key="bulk-archive" label={`Hide all ${now.past.filter(x => !p.hidden.includes(x.id)).length} closed chats`} onPress={async () => { await setPrefs($, { hidden: [...p.hidden, ...now.past.map(x => x.id)].slice(-500) }); $.ui.toast('Done. You can show them again from here.') }} />}
              {p.hidden.length > 0 && <Button key="unhide" label={`Show ${p.hidden.length} hidden chats`} onPress={() => void setPrefs($, { hidden: [] })} />}
            </Box>
            {info?.limits && info.limits.length > 0 && <Box flexDirection="column" gap="sm">
              <Text weight="semibold">{who}'s plan usage</Text>
              {info.limits.map(l => <Progress key={`usage-${l.kind}`} label={l.kind === 'five_hour' ? 'Last 5 hours' : l.kind === 'seven_day' ? 'This week' : l.kind} value={l.used} max={100} valueText={`${l.used}% used${l.used >= 90 ? ' — almost full!' : l.used >= 70 ? ' — getting close' : ''}`} />)}
            </Box>}
            {p.streak > 1 && <Text dimColor>Connected {p.streak} days in a row</Text>}
            <Box flexDirection="column" gap="sm">
              <Text weight="semibold">Something wrong?</Text>
              {now.checks?.map(c => <Text color={c.isFine ? 'success' : 'warning'}>{c.isFine ? '✓' : '!'} {c.text}</Text>)}
              <Box gap="sm" flexWrap="wrap">
                <Button key="check" label="Check the connection" onPress={() => void check($)} />
                <Button key="helppage" label="Open the help page" onPress={() => void web($, HELP)} />
                <Button key="tailscale" label="Open Tailscale" onPress={() => void web($, TAILSCALE)} />
                <Button key="again" label="Connect again" onPress={() => void connect($)} />
                <Button key="report" label="Copy a problem report" onPress={async e2 => { await check($); const s = await read($, state); await $.ui.copy({ text: [`Friend add-on ${VERSION} (build ${BUILD})`, ...(s.checks ?? []).map(c => `${c.isFine ? 'OK' : 'PROBLEM'}: ${c.text}`), `Chats open: ${s.chats.filter(c => c.live).length}`].join('\n').replaceAll(who, 'Friend'), surface: e2.surface }); $.ui.toast('Copied. It has no chat text in it.') }} />
                <Button key="end" label={now.isSure === 'disconnect' ? 'Tap again to disconnect' : 'Disconnect'} onPress={async () => {
                  if (now.isSure !== 'disconnect') { await set($, { isSure: 'disconnect', note: 'Disconnecting stops sharing. Tap Disconnect again to confirm.' }); return }
                  await act($, async () => {
                    const all = await host<{ id: string; caps: string[]; status: string }[]>($, 'GET', '/api/devices')
                    for (const d of all.data) if (d.caps.includes('chats.show') && d.status === 'active') await host($, 'POST', `/api/devices/${d.id}`, { action: 'revoke' })
                  })
                  Object.assign(live, { readKey: '', room: 0, device: '' })
                  await update($, room, () => ROOM)
                  await update($, state, () => EMPTY)
                }} />
              </Box>
            </Box>
            <Box flexDirection="column" gap="sm">
              <Text weight="semibold">Settings</Text>
              <Box gap="sm" flexWrap="wrap">
                <Button key="export" label="Copy settings" onPress={async e2 => { const all = { prefs: await read($, prefs), rules: await getRules($) }; await $.ui.copy({ text: JSON.stringify(all, null, 2), surface: e2.surface }); $.ui.toast('Copied. Paste it somewhere safe.') }} />
                <Button key="import" label="Paste settings" onPress={async () => { const clip = await $.process.run(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', 'Get-Clipboard'], { timeoutMs: 5000 }).catch(() => null); try { const all = JSON.parse(clip?.stdout?.trim() ?? ''); if (all.prefs) await setPrefs($, all.prefs); if (all.rules) await setRules($, all.rules); await set($, { note: 'Settings restored.' }) } catch { await set($, { note: "That isn't a settings backup." }) } }} />
                <Button key="reset" label="Reset everything" onPress={async () => { await setPrefs($, PREFS); await set($, { note: 'All settings back to defaults.' }) }} />
              </Box>
            </Box>
            <Box flexDirection="column" gap="xs">
              <Text dimColor>Version {VERSION}. Let {who} use your Claude too: type /friend and the line they send you.</Text>
              <Button key="news" label="What's new" onPress={() => void set($, { note: NEWS })} />
            </Box>
          </Box>
        )}

        {now.tab === 'chat' && (
          <Box flexDirection="column" gap="md">
            {facts !== '' && <Text dimColor size="footnote">{facts}</Text>}
            {info?.repo && <Button key="gh" plain onPress={() => void web($, info!.repo!)}><Text dimColor size="footnote">↗ View this project on GitHub</Text></Button>}
            {(() => { const last = (now.lines ?? []).filter(l => l.ts).slice(-1)[0]?.ts; return last ? <Text dimColor size="footnote">Last message {timeOf(last, time)}</Text> : null })()}
            {(() => { const files = [...new Set((now.lines ?? []).filter(l => l.who === 'tool').map(l => /^(?:Edit|Write|MultiEdit|NotebookEdit|Update) (.+)$/.exec(l.text)?.[1]).filter(Boolean).map(p => p!.split(/[\\/]/).pop()!))].slice(0, 10); return files.length ? <Text dimColor size="footnote">✎ Edited here: {files.join(', ')}</Text> : null })()}
            {(() => { const busy = now.chats.filter(c => c.live && c.state !== 'idle' && c.id !== now.at).map(c => nameOf(c, p)); return busy.length ? <Text dimColor size="footnote">⚡ Also working: {busy.join(', ')}</Text> : null })()}
            {canWrite && (() => { const seenAt = p.seen[now.at] ?? 0; const newCount = seenAt ? (now.lines ?? []).filter(l => l.ts && l.ts > seenAt && l.who !== 'tool').length : 0; return newCount >= 3 ? <Button key="catchup" label={`Catch me up (${newCount} new)`} onPress={() => void send($, chat!, 'Catch me up: in 3-4 short sentences, summarise what you have done in this chat since my last message.')} /> : null })()}
            {limits.length > 0 && !p.isCompact && <Box gap="md" flexWrap="wrap">{limits.map(l => <Progress key={`lim-${l.kind}`} label={l.kind === 'five_hour' ? '5h' : l.kind === 'seven_day' ? 'Week' : l.kind} value={l.used} max={100} valueText={`${l.used}%`} />)}</Box>}
            {limits.some(l => l.used >= 80) && <Text color="warning" size="footnote">{limits.find(l => l.used >= 80)!.kind === 'seven_day' ? 'Weekly' : 'Hourly'} limit nearly full ({limits.find(l => l.used >= 80)!.used}%). Messages may stop going through soon.</Text>}
            {(now.queue?.length ?? 0) > 0 && <Box gap="sm" alignItems="center"><Text color="warning">{now.queue!.length} message{now.queue!.length > 1 ? 's' : ''} queued (waiting for connection)</Text><Button key="retry" label="Try sending now" onPress={() => void flushQueue($)} /></Box>}
            {(now.lines?.length ?? 0) > 12 && <Box gap="sm" alignItems="center">
              <Input key="find" placeholder="Search in this chat" submitLabel="find" value={now.find} onSubmit={text => void set($, { find: text.trim() })} />
              <Button key="jump" label="↓ Latest" onPress={() => void $.ui.scroll({ in: PANE, to: 'end' }).catch(() => undefined)} />
            </Box>}
            {now.at !== '' && !now.lines && <Text dimColor>Loading the chat</Text>}
            {needle !== '' && !lines.length && <Text dimColor>Nothing found. Clear the search to see everything.</Text>}
            {chat && chat.asks.length > 1 && <Button key="allow-all" label={`Allow all ${chat.asks.length} requests`} variant="primary" onPress={async () => { for (const a of chat.asks) if (!a.risk && !a.questions.length) await answer($, chat, a, true); await look($) }} />}
            {(() => {
              // "New since you looked" divider: lastSeen is the newest message we'd recorded last time this chat was open.
              const lastSeen = p.seen[now.at] ?? 0
              const firstNew = lastSeen > 0 ? lines.findIndex(l => (l.ts ?? 0) > lastSeen) : -1
              return lines.map((l, n) => {
              const divider = n === firstNew && firstNew > 0 ? <Box key={`nd-${n}`} paddingY="xs"><Text color="info">— new since you looked —</Text></Box> : null
              if (l.who === 'tool') return [divider, <Text key={`tl-${n}`} dimColor size="footnote" wrap="truncate-end">{l.text}</Text>]
              const mkey = l.k || `i${n}`
              const long = !l.png && l.text.length > 800
              const open = (now.openKeys ?? []).includes(mkey)
              const shown = long && !open ? l.text.slice(0, 800) + '…' : l.text
              const useMd = l.who === 'claude' || /```/.test(l.text)
              const mins = l.who === 'claude' ? Math.round(l.text.trim().split(/\s+/).length / 200) : 0
              return [divider, (
              <Box key={`msg-${n}`} flexDirection="column" gap="xs">
                <Box {...(l.who === 'person' ? { backgroundColor: 'userMessageBackground', padding: 'sm' as const } : {})}>
                  {l.ts && <Text dimColor size="footnote">{timeOf(l.ts, time)}{mins >= 2 ? `  ·  ~${mins} min read` : ''}</Text>}
                  {l.png ? (p.hideImages ? <Text dimColor>[picture — turn off Data saver to see it]</Text> : <Image source={{ png: l.png }} columns={Math.min(40, e.props.bodyColumns - 6)} rows={14} alt="shared image" />) : useMd ? <Markdown text={shown} /> : <Text>{shown}</Text>}
                  {p.hasCursors && !p.reduceMotion && l.k !== '' && canWrite && <Box position="absolute" top={0} left={0} width="100%" height="100%"><Client key={`t-${n}`} module="./track.tsx" props={{ k: l.k }} width="100%" height="100%" /></Box>}
                  {isOnePointed(l.k) && <Box position="absolute" top={0} left={Math.round((them!.point!.x) * Math.max(0, e.props.bodyColumns - who.length - 8))}><Client key={`c-${n}`} module="./cursor.tsx" props={{ name: who, color: chat?.friend ? '#2f7f86' : '#777777' }} /></Box>}
                </Box>
                {long && <Button key={`more-${n}`} label={open ? 'Show less' : `Show more (${Math.ceil((l.text.length - 800) / 1000)}k more)`} onPress={() => void set($, { openKeys: open ? (now.openKeys ?? []).filter(k => k !== mkey) : [...(now.openKeys ?? []), mkey].slice(-200) })} />}
                {faces(l.k)}
                {now.chosen === l.k && l.k !== '' && (
                  <Box gap="sm" flexWrap="wrap">
                    {FACES.map(f => <Button key={`r-${n}-${f}`} label={f} onPress={() => void react($, l.k, f)} />)}
                    <Button key={`copy-${n}`} label="Copy" onPress={async e2 => { await $.ui.copy({ text: l.text, surface: e2.surface }); $.ui.toast('Copied') }} />
                    <Button key={`reply-${n}`} label="Reply" onPress={async () => { live.quote = `About this: "${l.text.replace(/\s+/g, ' ').slice(0, 300)}"\n\n`; await set($, { chosen: '', note: 'Your next message will answer that one.' }) }} />
                    <Button key={`pin-${n}`} label="Pin" onPress={async () => { await share($, { do: 'add', kind: 'pin', text: l.text.slice(0, 1000) }); await set($, { chosen: '' }) }} />
                    <Button key={`todo-${n}`} label="To-do" onPress={async () => { await share($, { do: 'add', kind: 'todo', text: l.text.replace(/\s+/g, ' ').slice(0, 300) }); $.ui.toast('Added to your shared To-do list.'); await set($, { chosen: '' }) }} />
                    <Button key={`fwd-${n}`} label="Forward" onPress={async e2 => { await $.ui.copy({ text: l.text, surface: e2.surface }); $.ui.toast('Copied. Switch to another chat and paste it.'); await set($, { chosen: '' }) }} />
                  </Box>
                )}
                {!p.hasCursors && l.k !== '' && now.chosen !== l.k && canWrite && n >= lines.length - 6 && <Button key={`dots-${n}`} label="…" onPress={() => void chosen($, l.k)} />}
              </Box>
            )] }) })()}
            {chat?.asks.map(a => (
              <Box flexDirection="column" gap="sm" borderStyle="round" borderColor={a.risk ? 'error' : 'warning'} padding="sm">
                {a.questions.length === 0 && <Text weight="semibold">{a.tool === 'ExitPlanMode' ? 'Approve this plan?' : `Allow ${a.tool} on ${who}'s PC?`}</Text>}
                {(info?.folder || info?.branch) && <Text dimColor size="footnote">{[info?.folder, info?.branch && `branch ${info.branch}`].filter(Boolean).join('  ·  ')}</Text>}
                {a.risk !== '' && <Text color="error">Careful. {a.risk}</Text>}
                {a.tool === 'Edit' && a.diff && <Text dimColor size="footnote">{a.diff.split('\n').filter(l => l.startsWith('-')).length} lines removed, {a.diff.split('\n').filter(l => l.startsWith('+')).length} added</Text>}
                {a.why !== '' && <Text>Claude says: {a.why}</Text>}
                {a.path !== '' && <Text dimColor>{a.path}</Text>}
                {a.diff !== '' && <Code source={a.diff.replace(/[^\P{Cc}\t\n]/gu, '')} path={a.path} format="diff" />}
                {a.detail !== '' && (a.tool === 'ExitPlanMode' ? <Markdown text={a.detail} /> : <Box mono><Text>{a.detail}</Text></Box>)}
                {a.questions.map((q, i) => (
                  <Box flexDirection="column" gap="xs">
                    <Text weight="semibold">{q.question}</Text>
                    <Box gap="sm" flexWrap="wrap">{q.options.map((o, j) => <Button key={`${a.id}-${i}-${j}`} label={o} variant={now.picked[`${a.id} ${q.question}`] === o ? 'primary' : undefined} onPress={() => void pick($, chat, a, q.question, o)} />)}</Box>
                    <Input key={`${a.id}-${i}-own`} placeholder="Or type your own answer" submitLabel="answer" value="" onSubmit={text => void pick($, chat, a, q.question, text)} />
                  </Box>
                ))}
                <Box gap="sm" flexWrap="wrap">
                  {a.questions.length === 0 && (a.risk && now.isSure !== a.id
                    ? <Button key={`sure-${a.id}`} label="Allow once" onPress={() => void set($, { isSure: a.id })} />
                    : <Button key={`allow-${a.id}`} label={a.risk ? "Yes, I'm sure" : 'Allow once'} variant="primary" onPress={() => void answer($, chat, a, true)} />)}
                  {a.canKeep && !a.risk && a.questions.length === 0 && <Button key={`keep-${a.id}`} label="Allow for this chat" onPress={() => void answer($, chat, a, true, undefined, { keep: true })} />}
                  <Button key={`deny-${a.id}`} label={a.questions.length ? 'Skip' : 'Deny'} onPress={() => void answer($, chat, a, false)} />
                </Box>
                {a.questions.length === 0 && <Input key={`note-${a.id}`} placeholder="Or say no, and tell Claude what to do instead" submitLabel="deny" value="" onSubmit={text => void answer($, chat, a, false, undefined, { note: text.slice(0, 2000) })} />}
                {a.command !== '' && a.command.length < 1500 && <Input key={`edit-${a.id}`} label="Change the command" rows={2} submitLabel="run this instead" value={a.command} onSubmit={text => void (text.trim() && (risk(a.tool, { command: text }) && now.isSure !== a.id ? set($, { isSure: a.id, note: 'That command is risky. Press Enter again to run it.' }) : answer($, chat, a, true, undefined, { command: text })))} />}
              </Box>
            ))}
            {chat && chat.queued > 0 && <Text dimColor>Sending</Text>}
            {note}
            {chat?.live && !chat.canSend && <Text dimColor>{who} lets you watch. To write here, they click Allow everything in their Claude.</Text>}
            {canWrite && <Input key="say" rows={3} placeholder={`Message ${who}'s Claude`} submitLabel="send" value="" onInput={v => { mine.draft = v.slice(0, 2000) }} onSubmit={text => { mine.draft = ''; const t = text.trim().toLowerCase(); if (t === 'gg') { void share($, { do: 'add', kind: 'wave', text: '🎆 gg!' }); $.ui.toast('🎆 gg!'); return } if (t === '/dance') { $.ui.toast('🎵 dance party! 🎶'); return } void send($, chat, text) }} />}
            {canWrite && (
              <Box gap="sm" flexWrap="wrap">
                {chat.state !== 'idle' && <Button key="stop" label="Stop" onPress={() => void act($, () => host($, 'POST', `/api/friends/chat/${encodeURIComponent(chat.id)}/stop`))} />}
                {chat.state !== 'idle' && <Button key="stop-after" label="Stop after this step" onPress={() => void send($, chat, 'After this step, stop and wait for me.')} />}
                {now.chats.filter(c => c.live && c.state !== 'idle').length > 1 && <Button key="stop-all" label="Stop all chats" onPress={() => void act($, async () => { for (const c of now.chats) if (c.live && c.state !== 'idle') await host($, 'POST', `/api/friends/chat/${encodeURIComponent(c.id)}/stop`) })} />}
                <Select key="quick" value="" options={[{ value: '', label: 'Quick messages' }, ...shared_.items.filter(x => x.kind === 'prompt').map(x => ({ value: x.text, label: x.text.slice(0, 50) })), ...QUICK.map(([label, value]) => ({ value: value as string, label: label as string }))].filter((o, n, all) => all.findIndex(x => x.value === o.value) === n)} onSelect={v => void (v && send($, chat, v))} />
                <Select key="model" options={MODELS.map(([value, label]) => ({ value, label }))} value="" onSelect={v => void (v && send($, chat, `/model ${v}`))} />
                <Select key="effort" options={EFFORT.map(v => ({ value: v, label: v || 'Change effort' }))} value="" onSelect={v => void (v && send($, chat, `/effort ${v}`))} />
                {(info?.context ?? 0) >= 60 && <Button key="compact" label="Free up memory" onPress={() => void send($, chat, '/compact')} />}
                <Button key="fresh" label="New chat" onPress={async () => { await send($, chat, '/clear'); await set($, { at: '', lines: null }) }} />
                <Button key="code" label="Send code from clipboard" onPress={async () => { const clip = await $.process.run(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', 'Get-Clipboard -Raw'], { timeoutMs: 5000 }).catch(() => null); const t = (clip?.stdout ?? '').replace(/\s+$/, ''); if (t) void send($, chat, '```\n' + t.slice(0, 4000) + '\n```'); else $.ui.toast('Your clipboard is empty — copy some code first.') }} />
                <Button key="takeover" label="Ask them to take over" onPress={() => void share($, { do: 'add', kind: 'wave', text: `wants you to take over "${nameOf(chat, p)}"` })} />
              </Box>
            )}
          </Box>
        )}
        {now.tab !== 'chat' && note}
      </Box>
    )
  })
}
