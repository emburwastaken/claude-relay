import { atom, memberOf, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Closed, Mark, Relay, Spot } from '../types'

// Talks only to Claude Relay on this PC. Friends' words are shown as plain text. They go to Claude only when the person
// here uses a draft, or switches on friends' messages for a chat, and then they are marked as the friend's.
const PANE = 'relay-link'
const relay = atom({ plugin: 'relay-link', key: 'relay' } as const, null, { shape: 'relay-1' })
const approvals = atom({ plugin: 'relay-link', key: 'approvals' } as const, false)
// Off until the person here turns it on for this chat.
const sending = atom({ plugin: 'relay-link', key: 'sending' } as const, false)
const asking = atom({ plugin: 'relay-link', key: 'asking' } as const, '')
const note = atom({ plugin: 'relay-link', key: 'note' } as const, '')
// This chat was connected and Relay went away.
const lost = atom({ plugin: 'relay-link', key: 'lost' } as const, false)
const closed = atom({ plugin: 'relay-link', key: 'closed' } as const, null as Closed | null)
const pointing = atom({ plugin: 'relay-link', key: 'pointing' } as const, [] as Mark[])

// Relay compares this with the copy it installed, to know whether Claude has loaded the current one.
const VERSION = '1.0.0'

type $ = EngineInterface
type Link = { url: string; key: string; app?: string }

async function link($: $): Promise<Link | null> {
  try {
    const own = await $.env.get('CLAUDE_RELAY_LINK')
    const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'))
    const found = JSON.parse(await $.fs.read(own ?? `${home}/.clauderelay/link.json`)) as Link
    return /^http:\/\/127\.0\.0\.1:\d+$/.test(found.url) ? found : null
  } catch {
    return null
  }
}

// Explorer opens it as if it were clicked, so it outlives this chat. A second copy only shows the first.
async function openRelay($: $): Promise<void> {
  const app = (await link($))?.app
  if (!app || !/[\\/]claude-relay\.exe$/i.test(app)) return void $.ui.toast('Open Claude Relay from the Start menu.')
  live.retryAt = 0
  await $.process.run(['explorer.exe', app]).catch(() => $.ui.toast('Open Claude Relay from the Start menu.'))
}

// The first few lines, without the blank ones.
function preview(text: string): string {
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean)
  const short = lines.slice(0, 3).join('\n').slice(0, 280)
  return short.length < lines.join('\n').length ? `${short}…` : short
}

async function post<T>($: $, to: Link, path: string, body: object): Promise<T> {
  const session = await $.session.id()
  const got = await $.http.fetch(to.url + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-relay-key': to.key },
    body: JSON.stringify({ session, ...body }),
    redirect: 'manual',
  })
  const data = JSON.parse(got.text || '{}') as T & { error?: string }
  if (!got.ok) throw new Error(data.error ?? "Relay didn't accept that.")
  return data
}

async function act($: $, body: object): Promise<boolean> {
  try {
    const to = await link($)
    if (!to) throw new Error("Claude Relay isn't running.")
    await post($, to, '/api/desk/do', body)
    await update($, note, () => '')
    return true
  } catch (e) {
    await update($, note, () => (e as Error).message)
    return false
  }
}

// Takes the draft out of Relay once, puts it in the message box and says what happened where the person is looking.
async function useDraft($: $): Promise<void> {
  if (live.isTaking) return
  live.isTaking = true
  try {
    const to = await link($)
    if (!to) throw new Error("Claude Relay isn't running.")
    const got = await post<{ text: string; files: string[] }>($, to, '/api/desk/do', { action: 'take' })
    await update($, relay, is => is && { ...is, draft: { text: '', by: [], files: 0 } })
    const text = [got.text.trim(), ...got.files.map(f => `@"${f}"`)].filter(Boolean).join('\n')
    if (!text) return void $.ui.toast('That draft was already used or is empty.')
    const box = await $.prompt.read()
    const hasText = box.text.trim() !== ''
    const put = await $.prompt.fill({ text: hasText ? `\n${text}` : text, mode: hasText ? 'append' : 'replace' })
    // "unanswered" can still have landed, so look before putting anything back.
    if (put.isFilled || (await $.prompt.read()).text.includes(text)) return void (await update($, note, () => ''))
    await post($, to, '/api/desk/do', { action: 'add', text })
    $.ui.toast(put.refusal === 'dialog' ? 'Answer the open question first, then use the draft.' : "The message box couldn't take the draft, so it's back in Relay.")
  } catch (e) {
    $.ui.toast((e as Error).message)
  } finally {
    live.isTaking = false
  }
}

// Someone still typing the draft you closed is the same draft. A new line, a file or different words is a new one.
const isClosed = (c: Closed | null, d: Relay['draft']): boolean =>
  c !== null && d.files === c.files && d.text.startsWith(c.text) && !d.text.slice(c.text.length).includes('\n')

// This copy's own bookkeeping. Starting over after a reload is fine.
const live = { mode: '', done: [] as string[], had: new Set<string>(), status: 'idle' as string, turn: '', isPolling: false, isTaking: false, retryAt: 0, mark: '', rows: new Map<string, string>(), texts: new Map<string, string>(), marked: new Set<string>(), to: null as Link | null }

// Which drawn row a stored message is: the same id, or the same words.
async function point($: $, spots: Spot[]): Promise<void> {
  const now = new Map<string, Mark[]>()
  for (const s of spots) {
    if (!live.rows.has(s.message) && !live.texts.has(s.message)) {
      const all = await $.session.messages({ last: 400 })
      live.texts.clear()
      if (Array.isArray(all)) for (const m of all) if (m.uuid && m.text) live.texts.set(m.uuid, m.text.trim())
      if (!live.texts.has(s.message)) live.texts.set(s.message, '')
    }
    const text = live.texts.get(s.message)
    const row = live.rows.has(s.message) ? s.message : text ? [...live.rows].find(([, t]) => t === text)?.[0] : undefined
    if (row) now.set(row, [...(now.get(row) ?? []), { id: s.id, name: s.name, color: s.color, x: s.x, y: s.y }])
  }
  for (const id of new Set([...live.marked, ...now.keys()])) {
    const next = now.get(id) ?? []
    await $.state.set({ plugin: 'relay-link', key: 'pointing', id }, next)
    if (next.length) live.marked.add(id)
    else live.marked.delete(id)
  }
}

async function poll($: $): Promise<void> {
  const now = await $.clock.now()
  if (live.isPolling || now < live.retryAt) return
  live.isPolling = true
  try {
    const to = (live.to ??= await link($))
    const had = await read($, relay)
    if (!to) throw new Error("Relay isn't set up")
    const maySend = (await read($, sending)) && live.mode !== 'bypassPermissions'
    const { spots, mark, send = [], ...got } = await post<Relay & { spots: Spot[]; mark: string; send?: { id: string; by: string; text: string }[] }>($, to, '/api/desk/poll', {
      state: live.status,
      version: VERSION,
      approvals: await read($, approvals),
      sends: maySend,
      done: live.done,
      mark: had ? live.mark : '',
    })
    live.done = send.map(m => m.id)
    for (const m of send) {
      if (live.had.has(m.id) || !(await read($, sending))) continue
      live.had.add(m.id)
      $.ui.toast(`${m.by} sent a message`)
      const failed = () => $.ui.toast(`A message from ${m.by} wasn't sent to Claude.`)
      void $.prompt.submit({ text: `${m.by} says, through Relay: ${m.text}`, ...(live.status === 'idle' ? {} : { wait: false }) }).then(r => { if (r.drop !== undefined) failed() }, failed)
    }
    if (got.stop && live.turn) {
      $.ui.toast(`${got.stop} stopped Claude from Relay`)
      await $.turn.abort({ turnId: live.turn })
    }
    const last = had?.talk.at(-1)?.seq ?? 0
    const said = had ? got.talk.filter(t => t.seq > last && !t.mine).at(-1) : undefined
    if (said) $.ui.toast(`${said.by}: ${said.text.slice(0, 120)}`)
    for (const p of got.people) {
      const before = had?.people.find(x => x.id === p.id)
      if (before && p.wave && p.wave !== before.wave) $.ui.toast(`${p.name} waved`)
    }
    // Pointers move often, so only the messages they touch are drawn again.
    if (JSON.stringify(had) !== JSON.stringify(got)) await update($, relay, () => got)
    live.mark = mark
    if (!got.draft.text && !got.draft.files && (await read($, closed))) await update($, closed, () => null)
    if (await read($, lost)) await update($, lost, () => false)
    await point($, spots)
  } catch {
    live.to = null // the address and key change when Relay restarts
    live.retryAt = now + 5000
    if (await read($, relay)) {
      await update($, relay, () => null)
      await update($, lost, () => true)
    }
    await point($, []).catch(() => undefined)
  } finally {
    live.isPolling = false
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'relay', description: "Show who's here, the shared draft and the discussion", argumentHint: '[draft | wave | say <message> | friends on|off]' })
    $.clock.every(400, () => void poll($))
    return next(e)
  })

  on('command.run', { command: 'relay' }, async ($, e) => {
    const choice = /^friends (on|off)$/.exec(e.args.trim())?.[1]
    if (choice) {
      await update($, approvals, () => choice === 'on')
      return { text: choice === 'on' ? 'Friends you trust with approvals can now answer permission requests in this chat.' : 'Only you can answer permission requests in this chat.' }
    }
    const [word = '', ...rest] = e.args.trim().split(/\s+/)
    if (word === 'draft') {
      await useDraft($)
      return { text: 'Checked the shared draft. If there was one, it is in your message box.' }
    }
    if (word === 'wave' || (word === 'say' && rest.length)) {
      const isSent = await act($, word === 'wave' ? { action: 'wave' } : { action: 'say', text: rest.join(' ') })
      return { text: isSent ? 'Sent to your friends.' : await read($, note) }
    }
    await $.ui.open({ id: PANE, title: 'Relay' })
    return { text: (await read($, relay)) ? 'Relay is open beside this chat.' : "Claude Relay isn't running. Start it, then come back here." }
  })

  on('session.state', ($, e, next) => {
    live.status = e.status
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

  // Where Claude runs everything without asking, a friend's message could run anything. So it doesn't go in.
  on('classic.UserPromptSubmit', async ($, e, next) => {
    live.mode = e.permission_mode ?? ''
    if (live.mode === 'bypassPermissions' && / says, through Relay: /.test(e.prompt) && e.source !== 'user') return { block: "Friends can't send messages while Claude skips permission requests." }
    return next(e)
  })

  // A friend's answer is one more way to answer the same dialog. With no answer, a lost
  // connection or an error, this hook decides nothing and the dialog stays the host's.
  on('classic.PermissionRequest', async ($, e, next) => {
    if (!(await read($, approvals)) || !(await read($, relay))) return next(e)
    const to = await link($)
    if (!to) return next(e)
    let id = ''
    try {
      await update($, asking, () => e.tool_name)
      while (!next.signal.aborted) {
        const got = await post<{ id?: string; off?: true; allow?: boolean; by?: string; answers?: Record<string, string> | null }>(
          $, to, '/api/desk/ask', id ? { id } : { tool: e.tool_name, input: e.tool_input })
        if (got.off || !got.id) break
        id = got.id
        if (got.allow === undefined) continue
        id = ''
        $.ui.toast(`${got.by} ${got.allow ? 'allowed' : 'denied'} ${e.tool_name}`)
        return { decision: got.allow ? { behavior: 'allow', ...(got.answers ? { updatedInput: { ...(e.tool_input as object), answers: got.answers } } : {}) } : { behavior: 'deny', message: `${got.by} denied this from Claude Relay.` } }
      }
    } catch {
      // fall through to the dialog
    } finally {
      await update($, asking, () => '')
      if (id) await post($, to, '/api/desk/ask', { id, cancel: true }).catch(() => undefined)
    }
    return next(e)
  })

  on('ui.render', { component: ['AssistantMessage', 'UserMessage'] }, async ($, e, next) => {
    if (live.rows.size > 3000) live.rows.clear()
    live.rows.set(e.requestId, e.props.text.trim())
    const marks = await read($, memberOf(pointing, e))
    if (!marks.length || (e.surface !== 'desktop' && e.surface !== 'terminal')) return next(e)
    const { Box, Client } = $.ui.resolve(e)
    const columns = e.viewport?.columns ?? 80
    const rows = e.props.onScreen?.of ?? 1
    return (
      <Box flexDirection="column">
        {await next(e)}
        {marks.map(m => (
          <Box position="absolute" left={Math.round(m.x * Math.max(0, columns - m.name.length - 4))} top={Math.min(Math.floor(m.y * rows), rows - 1)}>
            <Client key={`pointer-${m.id}`} module="./pointer.tsx" props={{ id: m.id, name: m.name, color: m.color }} />
          </Box>
        ))}
      </Box>
    )
  })

  on('ui.message', async ($, e, next) => {
    const touched = (e.data as { touched?: unknown } | null)?.touched
    if (typeof touched === 'string') await act($, { action: 'touch', text: touched })
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const now = await read($, relay)
    if (e.props.hasSurvey) return next(e)
    const { Box, Button, Text } = $.ui.resolve(e)
    if (!now) {
      if (!(await read($, lost))) return next(e)
      return (
        <Box gap="md" alignItems="center" justifyContent="space-between">
          <Text>
            <Text color="error">●</Text> Relay is disconnected
            <Text dimColor> Friends can't see this chat. It reconnects by itself.</Text>
          </Text>
          <Box gap="sm">
            <Button key="start" label="Open Relay" variant="primary" onPress={() => void openRelay($)} />
            <Button key="hide" label="Hide" onPress={() => void update($, lost, () => false)} />
          </Box>
        </Box>
      )
    }
    const text = preview(now.draft.text)
    const hasDraft = (text !== '' || now.draft.files > 0) && !isClosed(await read($, closed), now.draft)
    const hasUpdate = now.update !== '' && now.update !== VERSION
    if (!now.people.length && !hasDraft && !now.waiting && !hasUpdate) return next(e)
    const asked = await read($, asking)
    return (
      <Box flexDirection="column" gap="sm">
      <Box gap="md" alignItems="center" justifyContent="space-between">
        <Box gap="md" flexShrink={1}>
          {!now.people.length && !hasUpdate && <Text dimColor>No friends connected</Text>}
          {hasUpdate && <Text>Relay {now.update} is ready</Text>}
          {now.people.map(p => (
            <Text wrap="end">
              <Text color={p.color}>●</Text> {p.name}
              <Text dimColor>{p.here ? ' is here' : p.where ? ` in ${p.where}` : ''}</Text>
            </Text>
          ))}
          {asked !== '' && <Text dimColor>Friends can answer this request</Text>}
          {asked === '' && now.waiting > 0 && <Text>Someone wants to join. Check their number in Relay.</Text>}
        </Box>
        <Box gap="sm">
          {(hasUpdate || now.waiting > 0) && <Button key="go" label="Open Relay" variant="primary" onPress={() => void openRelay($)} />}
          {now.people.length > 0 && <Button key="wave" label="Wave" onPress={() => void act($, { action: 'wave' })} />}
          <Button key="open" label="Relay" onPress={() => void $.ui.open({ id: PANE, title: 'Relay' })} />
        </Box>
      </Box>
      {hasDraft && (
        <Box gap="md" alignItems="center" justifyContent="space-between" borderStyle="round" borderColor="promptBorder" padding="sm">
          <Box flexDirection="column" flexShrink={1}>
            <Text dimColor size="footnote">
              {now.draft.by.length ? `Shared draft by ${now.draft.by.join(' and ')}` : 'Shared draft'}
              {now.draft.files ? `, ${now.draft.files} attached` : ''}
            </Text>
            {text !== '' && <Text>{text}</Text>}
          </Box>
          <Box gap="sm">
            <Button key="use" label="Use draft" variant="primary" onPress={() => useDraft($)} />
            <Button key="close" label="×" onPress={() => void update($, closed, () => ({ text: now.draft.text, files: now.draft.files }))} />
          </Box>
        </Box>
      )}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Input, Text } = $.ui.resolve(e)
    const now = await read($, relay)
    const mayAnswer = await read($, approvals)
    const maySend = await read($, sending)
    const said = await read($, note)
    if (!now) {
      return (
        <Box flexDirection="column" gap="sm" padding="md">
          <Text weight="semibold">Relay isn't connected</Text>
          <Text dimColor>Open Claude Relay on this PC and check that "Show Relay in the Claude app" is on in its settings.</Text>
          <Button key="start" label="Open Relay" variant="primary" onPress={() => void openRelay($)} />
        </Box>
      )
    }
    return (
      <Box flexDirection="column" gap="lg" padding="md">
        {said !== '' && <Text color="error">{said}</Text>}
        <Box flexDirection="column" gap="xs">
          <Text weight="semibold">People</Text>
          {now.people.length === 0 && <Text dimColor>Nobody else is connected.</Text>}
          {now.people.length === 0 && <Button key="invite" label="Invite a friend" onPress={() => void openRelay($)} />}
          {now.people.map(p => (
            <Text>
              <Text color={p.color}>●</Text> {p.name}
              <Text dimColor>{p.here ? ' is in this chat' : p.where ? ` is in ${p.where}` : ' is connected'}</Text>
            </Text>
          ))}
          {now.waiting > 0 && <Text>Someone is waiting to join. Open Relay to check their number.</Text>}
        </Box>
        <Box flexDirection="column" gap="xs">
          <Text weight="semibold">Shared draft</Text>
          {now.shared && now.draft.text === '' && <Text dimColor>Friends can write here for you to send. Nothing yet.</Text>}
          {!now.shared && <Text dimColor>This chat is hidden from friends.</Text>}
          {(now.draft.text !== '' || now.draft.files > 0) && (
            <Box flexDirection="column" gap="xs" borderStyle="round" borderColor="promptBorder" padding="sm">
              <Text>{now.draft.text}</Text>
              <Text dimColor size="footnote">
                {now.draft.by.length ? `Written by ${now.draft.by.join(' and ')}` : ''}
                {now.draft.files ? `, ${now.draft.files} attached` : ''}
              </Text>
            </Box>
          )}
          {now.shared && (
            <Input key="add" placeholder="Add to the shared draft" submitLabel="add" value="" onSubmit={text => void act($, { action: 'add', text })} />
          )}
          {(now.draft.text !== '' || now.draft.files > 0) && <Button key="use" label="Put in message box" variant="primary" onPress={() => useDraft($)} />}
        </Box>
        <Box flexDirection="column" gap="xs">
          <Text weight="semibold">Discussion</Text>
          {now.talk.length === 0 && <Text dimColor>Messages here stay between people. Claude doesn't see them.</Text>}
          {now.talk.slice(-15).map(t => (
            <Text>
              <Text color={t.color} weight="semibold">{t.by}</Text> {t.text}
            </Text>
          ))}
          <Input key="say" placeholder="Message people here" submitLabel="send" value="" onSubmit={text => void act($, { action: 'say', text })} />
        </Box>
        <Box flexDirection="column" gap="xs">
          <Text weight="semibold">This chat</Text>
          <Box justifyContent="space-between" alignItems="center" gap="md">
            <Text dimColor>{now.shared ? 'Friends you let read chats can see this one.' : 'Only you can see this chat.'}</Text>
            <Button key="share" label={now.shared ? 'Hide' : 'Share'} onPress={() => void act($, { action: 'share', on: !now.shared })} />
          </Box>
          <Box justifyContent="space-between" alignItems="center" gap="md">
            <Text dimColor>
              {mayAnswer ? 'Friends you trust with approvals can answer permission requests here.' : 'Only you can answer permission requests here.'}
            </Text>
            <Button key="approvals" label={mayAnswer ? 'Only me' : 'Let friends answer'} onPress={() => void update($, approvals, is => !is)} />
          </Box>
          <Box justifyContent="space-between" alignItems="center" gap="md">
            <Text dimColor>
              {maySend ? 'Friends can send messages to Claude here.' : 'Only you can send messages to Claude here.'}
            </Text>
            <Button key="sending" label={maySend ? 'Only me' : 'Let friends send'} onPress={() => void update($, sending, is => !is)} />
          </Box>
          {maySend && mayAnswer && <Text dimColor size="footnote">Friends can now run commands on this PC through Claude while you're away.</Text>}
        </Box>
      </Box>
    )
  })
}
