import { atom, read, update } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import type { Ask, Friend, Line, Open } from '../types'
import { call } from './net'
import { begin } from './share'

// The panel for using a friend's Claude. A small program that comes with the add-on (relay-host.exe) listens on this PC's
// Tailscale address, so the friend's add-on can reach it. It starts only after the person here chooses to connect.
type $ = EngineInterface
export const PANE = 'friend'
const PORT = 47821
const URL = `http://127.0.0.1:${PORT}`
const ADDON = 'https://github.com/emburwastaken/claude-relay/raw/main/addon/relay-share.zip'
const TAILSCALE = 'https://tailscale.com/download'
const EMPTY: Friend = { step: 'start', waiting: [], chats: [], past: [], at: '', lines: null, picked: {}, note: '' }
const state = atom({ plugin: 'relay-share', key: 'friend' } as const, EMPTY, { shape: 'friend-1' })
const MODELS = [['', 'Change model'], ['default', 'Default'], ['opus', 'Opus'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku']] as const
const EFFORT = ['', 'low', 'medium', 'high', 'xhigh', 'max'] as const

const live = { isOpen: false, isStarting: false, isLooking: false, token: '', startedAt: 0, pastAt: 0, readKey: '', asked: new Set<string>(), share: '' }

async function set($: $, next: Partial<Friend>): Promise<void> {
  await update($, state, is => ({ ...is, ...next }))
}
async function host<T>($: $, method: 'GET' | 'POST', path: string, body?: object): Promise<{ status: number; data: T & { error?: string } }> {
  return call<T>($, { url: URL, token: live.token }, method, path, body, 30_000)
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
  live.isStarting = true
  live.startedAt = now
  void (async () => {
    try {
      const argv = [`${$.plugin.root}/bin/relay-host.exe`, '--data', dir, '--port', String(PORT), '--ui', `${$.plugin.root}/bin`, '--node', 'none', '--worker', 'none', '--token-out', `${dir}/key`, '--listen', ip]
      for await (const piece of $.process.spawn({ argv })) if (piece.stream === 'stderr') $.ui.log(piece.text, { to: 'debug' })
    } catch (e) {
      $.ui.log(String(e), { to: 'debug' })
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
function toAsk(a: { id: string; tool: string; input: any }): Ask {
  const questions = a.tool === 'AskUserQuestion' && Array.isArray(a.input?.questions) ? a.input.questions.map((q: any) => ({ question: String(q.question), options: (q.options ?? []).map((o: any) => String(o.label)) })) : []
  return { id: a.id, tool: a.tool, detail: questions.length ? '' : detail(a.tool, a.input), questions }
}
function toLines(messages: { role: string; content: any }[]): Line[] {
  return messages.flatMap(m => (Array.isArray(m.content) ? m.content : [])
    .flatMap((b: any): Line[] => {
      if (b.type === 'text') return [{ who: m.role === 'user' ? 'person' : 'claude', text: cut(String(b.text).replace(/^([^\n]{1,60}?) says, through Relay: /, '$1: '), 8000) }]
      return b.type === 'tool_use' ? [{ who: 'tool', text: `${b.name} ${String(b.input?.command ?? b.input?.file_path ?? b.input?.pattern ?? b.input?.description ?? '').split('\n')[0]!.slice(0, 120)}`.trim() }] : []
    })).slice(-60)
}

/** Keeps the panel up to date. Does nothing until this person has chosen to connect to a friend. */
export async function look($: $): Promise<void> {
  if (live.isLooking || !(await $.store.get('friend'))) return
  live.isLooking = true
  try {
    if (!(await ensure($)) || !live.isOpen) return
    const was = await read($, state)
    const [people, got] = await Promise.all([
      host<{ id: string; name: string; verify: string; status: string; caps: string[] }[]>($, 'GET', '/api/devices'),
      host<(Omit<Open, 'asks'> & { asks: { id: string; tool: string; input: any }[] })[]>($, 'GET', '/api/friends'),
    ])
    if (people.status !== 200 || got.status !== 200) return
    const chats: Open[] = got.data.map(c => ({ id: c.id, friend: c.friend, title: c.title, state: c.state, canSend: c.canSend, live: c.live, rev: c.rev, queued: c.queued, asks: c.asks.map(toAsk) }))
    const waiting = people.data.filter(d => d.status === 'pending').map(d => ({ id: d.id, name: d.name, number: d.verify }))
    const isJoined = people.data.some(d => d.status === 'active' && d.caps.includes('chats.show'))
    for (const c of chats) for (const a of c.asks) if (!live.asked.has(a.id)) {
      live.asked.add(a.id)
      $.ui.toast(`${c.friend}'s Claude needs an answer`)
    }
    const at = was.at || (chats.find(c => c.live)?.id ?? '')
    const next: Partial<Friend> = { waiting, chats, at }
    if (isJoined && (was.step === 'start' || was.step === 'invite' || was.step === 'tailscale')) next.step = 'chat'
    const now = await $.clock.now()
    const full = chats.find(c => c.live && c.canSend)
    if (full && now > live.pastAt) {
      live.pastAt = now + 120_000
      const device = full.id.split('~')[0]!
      const old = await host<{ chats?: { id: string; title: string; folder: string }[] }>($, 'GET', `/api/friends/past/${device}`).catch(() => null)
      if (old?.status === 200) next.past = (old.data.chats ?? []).slice(0, 60).map(c => ({ id: `${device}~${c.id}`, label: `${c.title.slice(0, 50)}${c.folder ? ` (${c.folder})` : ''}` }))
    }
    const c = chats.find(x => x.id === at)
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
  const s = (): string => `${++n}.`
  return [
    'Let me use your Claude Code with you! It takes about 5 minutes, and you only set it up once.', '',
    `${s()} Install Tailscale and sign in. It's free: ${TAILSCALE}`, '   Why: it makes a private link between our two PCs.', '',
    ...(share ? [`${s()} Open this and click Accept: ${share}`, '   Why: it lets your PC find mine.', ''] : []),
    `${s()} In the Claude app, click Code, start a new chat, and paste this:`, '',
    `Please install a Claude Code add-on from my friend. Download ${ADDON}, show me what's in it, and put its relay-share folder in the .claude\\skills folder in my user folder.`, '',
    `${s()} Start another new chat and paste this:`, '', `/friend ${link}`, '',
    `${s()} Click "Allow everything", then tell me the number you see.`, '',
    "What you're allowing: I can see your Claude Code chats, send messages, and approve what Claude does. So I can approve commands while you're away. You can turn it off any time with the buttons above your message box.", '',
    `If Claude doesn't know /friend: update Claude, quit it from its icon near the clock, open it again, and repeat step ${n - 1}.`,
    'The /friend line works once, for one hour. If it runs out, ask me for a new one.',
  ].join('\n')
}

async function web($: $, url: string): Promise<void> {
  await $.process.run(['explorer.exe', url]).catch(() => $.ui.toast(`Open ${url} in your browser.`))
}
async function connect($: $): Promise<void> {
  await $.store.set('friend', true)
  if (!(await address($))) return void (await set($, { step: 'tailscale', note: '' }))
  await set($, { step: 'invite', note: 'Getting ready. If Windows asks about relay-host, click Allow.' })
  live.startedAt = 0
  const isUp = await ensure($)
  await set($, { note: isUp ? '' : "It hasn't started yet. If Windows asked about relay-host, click Allow, then try again." })
}
async function copySteps($: $, surface: any): Promise<void> {
  await act($, async () => {
    const ip = await address($)
    if (!ip) return void (await set($, { step: 'tailscale' }))
    const got = await host<{ code: string }>($, 'POST', '/api/invites')
    if (got.status !== 200) return got
    const took = await $.ui.copy({ text: steps(`http://${ip}:${PORT}/#${got.data.code}`, live.share), surface })
    if (!took.isCopied) throw new Error('not copied')
    $.ui.toast('Copied. Paste it in a message to your friend.')
    return got
  })
}
async function answer($: $, chat: Open, ask: Ask, allow: boolean, answers?: Record<string, string>): Promise<void> {
  if (await act($, () => host($, 'POST', `/api/friends/chat/${encodeURIComponent(chat.id)}/decide`, { ask: ask.id, allow, ...(answers ? { answers } : {}) }))) await set($, { picked: {} })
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
  await act($, () => host($, 'POST', `/api/friends/chat/${encodeURIComponent(chat.id)}`, { text }))
  await look($)
}

export async function openPane($: $): Promise<void> {
  live.isOpen = true
  live.pastAt = 0
  await $.ui.open({ id: PANE, title: "Friend's Claude" })
  void look($)
}

export function friend(on: On): void {
  on('ui.close', { id: PANE }, ($, e, next) => {
    live.isOpen = false
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Input, Markdown, Select, Text } = $.ui.resolve(e)
    const now = await read($, state)
    live.isOpen = true
    const note = now.note !== '' && <Text color="warning">{now.note}</Text>
    const back = <Button key="back" label="Back" onPress={() => void set($, { step: now.chats.length ? 'chat' : 'start', note: '' })} />

    const waiting = now.waiting.map(w => (
      <Box flexDirection="column" gap="sm" borderStyle="round" borderColor="warning" padding="sm">
        <Text weight="semibold">Is this your friend?</Text>
        <Text>{w.name} wants to connect. Ask them which number they see. It should be:</Text>
        <Text weight="semibold">{w.number}</Text>
        <Box gap="sm">
          <Button key={`yes-${w.id}`} label="Yes, it matches" variant="primary" onPress={async () => { await act($, () => host($, 'POST', `/api/devices/${w.id}`, { action: 'approve' })); await look($) }} />
          <Button key={`no-${w.id}`} label="No" onPress={async () => { await act($, () => host($, 'POST', `/api/devices/${w.id}`, { action: 'revoke' })); await look($) }} />
        </Box>
      </Box>
    ))

    if (now.step === 'start') {
      return (
        <Box flexDirection="column" gap="lg" padding="md">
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
          <Text weight="semibold">Connect to your friend</Text>
          {waiting}
          <Text>1. Let your friend's PC find yours. You do this once per friend.</Text>
          <Text dimColor>Open Tailscale's website and find this PC in the list. Click the three dots beside it, choose Share, and copy the share link.</Text>
          <Button key="machines" label="Open Tailscale's website" onPress={() => void web($, 'https://login.tailscale.com/admin/machines')} />
          <Input key="share" placeholder="Paste the share link here, then press Enter" submitLabel="save" value={live.share} onSubmit={async text => {
            const link = /https:\/\/login\.tailscale\.com\/[^\s"<>]+/.exec(text)?.[0] ?? ''
            live.share = link
            await set($, { note: link ? 'Saved. Now do step 2.' : "That isn't a Tailscale share link. Copy it again from Tailscale." })
          }} />
          <Text>2. Send your friend the steps.</Text>
          <Button key="copy" label="Copy the steps for my friend" variant="primary" onPress={p => void copySteps($, p.surface)} />
          <Text>3. Wait here. When they finish, their number shows up in this panel.</Text>
          {note}
          {back}
        </Box>
      )
    }

    const chat = now.chats.find(c => c.id === now.at)
    const who = chat?.friend ?? now.chats[0]?.friend ?? 'Your friend'
    const open = new Set(now.chats.map(c => c.id))
    const options = [
      ...now.chats.map(c => ({ value: c.id, label: `${c.asks.length ? 'Needs an answer: ' : c.live ? '' : 'Closed: '}${c.title}` })),
      ...now.past.filter(p => !open.has(p.id)).map(p => ({ value: p.id, label: `Earlier: ${p.label}` })),
    ]
    const canWrite = chat?.live && chat.canSend
    return (
      <Box flexDirection="column" gap="md" padding="md">
        {waiting}
        {options.length > 0 && <Select key="chat" label="Chat" options={options} value={now.at} onSelect={async id => { live.readKey = ''; await set($, { at: id, lines: null, note: '' }); await look($) }} />}
        <Text dimColor>
          {!options.length ? "Connected. Your friend's chats show up here when they have a Code chat open in Claude."
            : !chat ? `An earlier chat on ${who}'s PC. To write in it, ask them to open it in Claude.`
            : !chat.live ? `${who}'s PC isn't answering. It may be off or asleep.`
            : chat.asks.length ? `${who}'s Claude needs an answer.` : chat.state === 'idle' ? `${who}'s Claude is ready.` : `${who}'s Claude is working.`}
        </Text>
        <Box flexDirection="column" gap="md" overflowY="scroll">
          {now.at !== '' && !now.lines && <Text dimColor>Loading the chat</Text>}
          {(now.lines ?? []).map(l => l.who === 'claude' ? <Markdown text={l.text} /> : l.who === 'tool' ? <Text dimColor size="footnote" wrap="truncate-end">{l.text}</Text> : (
            <Box backgroundColor="userMessageBackground" padding="sm"><Text>{l.text}</Text></Box>
          ))}
        </Box>
        {chat?.asks.map(a => (
          <Box flexDirection="column" gap="sm" borderStyle="round" borderColor="warning" padding="sm">
            {a.questions.length === 0 && <Text weight="semibold">{a.tool === 'ExitPlanMode' ? 'Approve this plan?' : `Allow ${a.tool} on ${who}'s PC?`}</Text>}
            {a.detail !== '' && (a.tool === 'ExitPlanMode' ? <Markdown text={a.detail} /> : <Box mono><Text>{a.detail}</Text></Box>)}
            {a.questions.map((q, i) => (
              <Box flexDirection="column" gap="xs">
                <Text weight="semibold">{q.question}</Text>
                <Box gap="sm" flexWrap="wrap">{q.options.map((o, j) => <Button key={`${a.id}-${i}-${j}`} label={o} variant={now.picked[`${a.id} ${q.question}`] === o ? 'primary' : undefined} onPress={() => void pick($, chat, a, q.question, o)} />)}</Box>
                <Input key={`${a.id}-${i}-own`} placeholder="Or type your own answer" submitLabel="answer" value="" onSubmit={text => void pick($, chat, a, q.question, text)} />
              </Box>
            ))}
            <Box gap="sm">
              {a.questions.length === 0 && <Button key={`allow-${a.id}`} label="Allow once" variant="primary" onPress={() => void answer($, chat, a, true)} />}
              <Button key={`deny-${a.id}`} label={a.questions.length ? 'Skip' : 'Deny'} onPress={() => void answer($, chat, a, false)} />
            </Box>
          </Box>
        ))}
        {chat && chat.queued > 0 && <Text dimColor>Sending</Text>}
        {note}
        {chat?.live && !chat.canSend && <Text dimColor>{who} lets you watch. To write here, they click Allow everything in their Claude.</Text>}
        {canWrite && <Input key="say" rows={3} placeholder={`Message ${who}'s Claude`} submitLabel="send" value="" onSubmit={text => void send($, chat, text)} />}
        {canWrite && (
          <Box gap="sm" flexWrap="wrap">
            {chat.state !== 'idle' && <Button key="stop" label="Stop" onPress={() => void act($, () => host($, 'POST', `/api/friends/chat/${encodeURIComponent(chat.id)}/stop`))} />}
            <Button key="fresh" label="New chat" onPress={async () => { await send($, chat, '/clear'); await set($, { at: '', lines: null }) }} />
            <Select key="model" options={MODELS.map(([value, label]) => ({ value, label }))} value="" onSelect={v => void (v && send($, chat, `/model ${v}`))} />
            <Select key="effort" options={EFFORT.map(v => ({ value: v, label: v || 'Change effort' }))} value="" onSelect={v => void (v && send($, chat, `/effort ${v}`))} />
          </Box>
        )}
        <Box gap="sm">
          <Button key="again" label="Connect again" onPress={() => void connect($)} />
          <Button key="end" label="Disconnect" onPress={async () => {
            await act($, async () => {
              const all = await host<{ id: string; caps: string[]; status: string }[]>($, 'GET', '/api/devices')
              for (const d of all.data) if (d.caps.includes('chats.show') && d.status === 'active') await host($, 'POST', `/api/devices/${d.id}`, { action: 'revoke' })
            })
            live.readKey = ''
            await update($, state, () => EMPTY)
          }} />
        </Box>
      </Box>
    )
  })
}
