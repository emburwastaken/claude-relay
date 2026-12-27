import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { View } from '../types'

// Shows this person's Claude Code chats to one friend's Relay. Nothing leaves this PC until they connect with
// /relay-share and click what the friend may do: everything, or only watch. The friend's messages are marked as the friend's.
const view = atom({ plugin: 'relay-share', key: 'view' } as const, null, { shape: 'share-1' })

type $ = EngineInterface
type Conn = { url: string; token: string; number: string; host: string; isAll: boolean; shown: string[]; hidden: string[]; isFull: boolean }
type Block = { type: string; [field: string]: unknown }

// Commands a friend may run by typing them. Anything else that starts with a slash goes to Claude as plain words.
const COMMANDS = new Set(['compact', 'clear', 'model', 'effort', 'context'])
const INVITE = /http:\/\/(\d{1,3}(?:\.\d{1,3}){3}):(\d{2,5})\/?#([0-9a-f]{16,})/i
const live = { status: 'idle' as string, turn: '', id: '', invite: '', isTicking: false, isPulling: false, isOn: false, wasShown: false, checkAt: 0, readAt: 0, beatAt: 0, sent: '', done: [] as string[], had: new Set<string>(), incoming: '' }

// Tailscale's own addresses, or this PC. Never the open internet.
function isPrivate(ip: string): boolean {
  const [a = 0, b = 0] = ip.split('.').map(Number)
  return ip === '127.0.0.1' || (a === 100 && b >= 64 && b <= 127)
}

const load = async ($: $): Promise<Conn | undefined> => (await $.store.get('conn')) as Conn | undefined
const isShown = (c: Conn, id: string): boolean => !c.hidden.includes(id) && (c.isAll || c.shown.includes(id))

async function call<T>($: $, c: { url: string; token?: string }, method: 'GET' | 'POST', path: string, body?: object, timeoutMs = 15_000): Promise<{ status: number; data: T & { error?: string } }> {
  const got = await $.http.fetch(c.url + path, {
    method,
    headers: { 'content-type': 'application/json', ...(c.token ? { authorization: `Bearer ${c.token}` } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    redirect: 'manual',
    timeoutMs,
  })
  return { status: got.status, data: JSON.parse(got.text || '{}') as T & { error?: string } }
}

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
    return b.type === 'image' || b.type === 'document' ? [{ type: 'text', text: `[${b.type}]` }] : []
  })
}
async function chat($: $): Promise<{ title: string; messages: { role: string; content: Block[] }[] }> {
  const all = await $.session.messages({ as: 'api', last: 80 })
  const messages = (Array.isArray(all) ? all : []).map(m => ({ role: m.role, content: clean(m.content as readonly Block[]) })).filter(m => m.content.length)
  while (messages.length > 1 && JSON.stringify(messages).length > 2_000_000) messages.splice(0, Math.ceil(messages.length / 4))
  const first = messages.find(m => m.role === 'user')?.content.find(b => b.type === 'text')?.text
  return { title: String(first ?? '').split('\n')[0]!.slice(0, 80) || 'New chat', messages }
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
  if (!chatId) {
    const list: Saved[] = []
    for (const f of all.slice(0, 150)) {
      let t = titles.get(f.id)
      if (!t) {
        const rows = lines(await $.fs.read(f.path, { length: 100_000 }))
        const said = rows.filter(r => r.type === 'user' && !r.isMeta && !r.isSidechain).map(r => flat(r.message?.content)).find(Boolean) ?? ''
        t = { at: f.at, title: said.split('\n')[0]!.slice(0, 80), folder: String(rows.find(r => r.cwd)?.cwd ?? '').split(/[\\/]/).pop() ?? '' }
        titles.set(f.id, t)
      }
      if (t.title) list.push({ id: f.id, title: t.title, folder: t.folder, at: f.at })
    }
    return { chats: list }
  }
  const f = all.find(x => x.id === chatId)
  if (!f) return { messages: [] }
  const from = Math.max(0, f.size - 3_000_000) // the newest part of a long chat
  const rows = lines(await $.fs.read(f.path, { offset: from, length: 3_000_000 }))
  const messages = rows.filter(r => (r.type === 'user' || r.type === 'assistant') && !r.isMeta && !r.isSidechain && r.message).map(r => ({ role: r.type as string, content: clean(typeof r.message.content === 'string' ? [{ type: 'text', text: r.message.content }] : r.message.content) })).filter(m => m.content.length)
  while (messages.length > 1 && JSON.stringify(messages).length > 2_000_000) messages.splice(0, Math.ceil(messages.length / 4))
  return { messages, isCut: from > 0 }
}

async function show($: $, next: View | null): Promise<void> {
  if (JSON.stringify(await read($, view)) !== JSON.stringify(next)) await update($, view, () => next)
}
async function drop($: $, why: string): Promise<void> {
  await $.store.set('conn', null)
  live.isOn = false
  await show($, null)
  if (why) $.ui.toast(why)
}
async function change($: $, how: (c: Conn, id: string) => Partial<Conn>): Promise<void> {
  const c = await load($)
  if (!c) return
  await $.store.set('conn', { ...c, ...how(c, await $.session.id()) })
  live.readAt = live.beatAt = 0
  await tick($)
}
async function leave($: $): Promise<void> {
  const c = await load($)
  await drop($, '')
  if (c) await call($, c, 'POST', '/api/friends/hide', {}).catch(() => undefined)
}

// Shows this chat as it changes. Everything is re-read from the store, so a switch in one chat reaches the others.
async function tick($: $): Promise<void> {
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
    const seen = (status: View['status'], host = c.host): View => ({ status, number: c.number, host: host || 'your friend', isShown: isShown(c, id), isFull: c.isFull })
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
    if (!shown || now < (live.status === 'idle' ? live.readAt : 0)) return
    live.readAt = now + 15_000
    const { title, messages } = await chat($)
    const all = JSON.stringify(messages)
    const isNew = all !== live.sent
    const beat = `${live.status} ${c.isFull}`
    if (!isNew && beat === live.incoming && now < live.beatAt) return
    const got = await call<{ known?: boolean }>($, c, 'POST', '/api/friends/push', { session: id, title, state: live.status, canSend: c.isFull, canApprove: c.isFull, ...(isNew ? { messages } : {}) })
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

// Waits for the friend's messages. The switch is read again right before each one goes in.
async function pull($: $): Promise<void> {
  if (live.isPulling || !live.isOn) return
  live.isPulling = true
  try {
    const id = await $.session.id()
    const c = await load($)
    if (!c || !c.isFull || !isShown(c, id) || !live.sent) return
    const got = await call<{ stop?: boolean; wants?: { id: string; chat: string }[]; send?: { id: string; text: string }[] }>($, c, 'POST', '/api/friends/pull', { session: id, done: live.done }, 30_000)
    if (got.status !== 200) return
    for (const w of got.data.wants ?? []) {
      const still = await load($)
      if (!still?.isFull || !still.isAll) return
      const data = await past($, still, w.chat).catch(() => ({ chats: [], messages: [] }))
      await call($, c, 'POST', '/api/friends/give', { id: w.id, data }, 30_000)
    }
    if (got.data.stop && live.turn) {
      $.ui.toast(`${c.host || 'Your friend'} stopped Claude`)
      await $.turn.abort({ turnId: live.turn })
    }
    const offered = got.data.send ?? []
    live.done = offered.map(m => m.id)
    for (const m of offered) {
      if (live.had.has(m.id)) continue
      live.had.add(m.id)
      const still = await load($)
      if (!still?.isFull || !isShown(still, id)) return
      const who = still.host || 'A friend'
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

async function connect($: $, isFull: boolean): Promise<void> {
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
    await fail("Your friend's PC didn't answer. Check that Tailscale says Connected on both PCs, that you accepted the PC they shared, and that their Relay is open.")
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'relay-share', description: 'Show your chats to a friend who uses Relay', argumentHint: '<invite link> | stop' })
    $.clock.every(2000, () => void tick($))
    $.clock.every(1000, () => void pull($))
    return next(e)
  })

  on('command.run', { command: 'relay-share' }, async ($, e) => {
    const args = e.args.trim()
    if (args === 'stop') {
      await leave($)
      return { text: 'Disconnected. Your friend can no longer see your chats or send messages.' }
    }
    if (args) {
      const m = INVITE.exec(args)
      if (!m || !isPrivate(m[1]!)) return { text: "There's no Relay invite in that. Copy your friend's link and try again: /relay-share <link>" }
      live.invite = args
      await show($, { status: 'ask', number: '', host: 'Your friend', isShown: false, isFull: false })
      return { text: 'One more click: choose what your friend can do, above the message box.' }
    }
    return { text: (await load($)) ? 'You are connected. Use the buttons above the message box, or type /relay-share stop.' : 'Paste the link your friend sent: /relay-share <link>' }
  })

  on('session.state', ($, e, next) => {
    live.status = e.status
    live.readAt = 0
    return next(e)
  })

  on('turn.start', ($, e, next) => {
    live.turn = e.turnId
    return next(e)
  })

  on('turn.complete', ($, e, next) => {
    live.turn = ''
    return next(e)
  })

  // The friend's answer is one more way to answer the same dialog. With no answer, a lost connection or an error,
  // this decides nothing.
  on('classic.PermissionRequest', async ($, e, next) => {
    const c = await load($)
    const session = await $.session.id()
    if (!c || !live.isOn || !c.isFull || !isShown(c, session)) return next(e)
    let id = ''
    try {
      while (!next.signal.aborted) {
        const got = await call<{ id?: string; off?: true; allow?: boolean; answers?: Record<string, string> | null }>($, c, 'POST', '/api/friends/ask', id ? { session, id } : { session, tool: e.tool_name, input: e.tool_input })
        if (got.status !== 200 || got.data.off || !got.data.id) break
        id = got.data.id
        if (got.data.allow === undefined) continue
        id = ''
        const still = await load($) // it may have been switched off while waiting
        if (!still?.isFull || !isShown(still, session)) break
        const who = still.host || 'Your friend'
        $.ui.toast(`${who} ${got.data.allow ? 'allowed' : 'denied'} ${e.tool_name}`)
        return { decision: got.data.allow ? { behavior: 'allow', ...(got.data.answers ? { updatedInput: { ...(e.tool_input as object), answers: got.data.answers } } : {}) } : { behavior: 'deny', message: `${who} denied this through Relay.` } }
      }
    } catch {
      // fall through to the dialog
    } finally {
      if (id) await call($, c, 'POST', '/api/friends/ask', { session, id, cancel: true }).catch(() => undefined)
    }
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const now = await read($, view)
    if (!now || e.props.hasSurvey) return next(e)
    const { Box, Button, Text } = $.ui.resolve(e)
    if (now.status === 'ask') {
      return (
        <Box flexDirection="column" gap="sm">
          <Text weight="semibold">Give your friend full control of your Claude Code?</Text>
          <Text>They can see all your Claude Code chats, send messages, and approve what Claude does. That means they can run commands and change files on this PC, even while you're away. It uses your Claude plan. Only allow someone you trust. You can stop any time.</Text>
          <Box gap="sm">
            <Button key="full" label="Allow everything" variant="primary" onPress={() => void connect($, true)} />
            <Button key="watch" label="Only let them watch this chat" onPress={() => void connect($, false)} />
            <Button key="cancel" label="Cancel" onPress={() => { live.invite = ''; void show($, null) }} />
          </Box>
        </Box>
      )
    }
    if (now.status !== 'on') {
      return (
        <Box gap="md" alignItems="center" justifyContent="space-between">
          <Text>{now.status === 'pending' ? `Tell your friend this number: ${now.number}` : `Can't reach ${now.host}. Trying again.`}</Text>
          <Button key="leave" label={now.status === 'pending' ? 'Cancel' : 'Disconnect'} onPress={() => void leave($)} />
        </Box>
      )
    }
    return (
      <Box gap="md" alignItems="center" justifyContent="space-between">
        <Text>
          <Text color={now.isShown ? 'success' : 'inactive'}>●</Text> {now.host} {!now.isShown ? "can't see this chat" : now.isFull ? 'has full control of this chat' : 'can watch this chat'}
        </Text>
        <Box gap="sm">
          {now.isShown && <Button key="level" label={now.isFull ? 'Only let them watch' : 'Allow everything'} onPress={() => void change($, c => ({ isFull: !c.isFull, isAll: !c.isFull }))} />}
          {now.isShown
            ? <Button key="hide" label="Hide chat" onPress={() => void change($, (c, id) => ({ shown: c.shown.filter(x => x !== id), hidden: [...c.hidden.filter(x => x !== id).slice(-200), id] }))} />
            : <Button key="show" label="Show this chat" onPress={() => void change($, (c, id) => ({ shown: [...c.shown.filter(x => x !== id).slice(-200), id], hidden: c.hidden.filter(x => x !== id) }))} />}
          <Button key="leave" label="Disconnect" onPress={() => void leave($)} />
        </Box>
      </Box>
    )
  })
}
