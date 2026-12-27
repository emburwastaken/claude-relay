import { atom, memberOf, read } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Mark, Point, Room } from '../types'
import { hideAll } from './answers'
import { ROOM, RULES, mark, risk } from './common'
import { chosen, friend, look, openPane, pointAt } from './friend'
import { call } from './net'
import { begin, change, connect, getRules, isShown, leave, live, load, pull, roomDo, show, tick } from './share'

// The same value share.ts writes. The loader wants it named in each file that reads it.
const rules = atom({ plugin: 'relay-share', key: 'rules' } as const, RULES, { shape: 'rules-1' })
const points = atom({ plugin: 'relay-share', key: 'points' } as const, [] as Mark[])
const view = atom({ plugin: 'relay-share', key: 'view' } as const, null, { shape: 'share-1' })
const room = atom({ plugin: 'relay-share', key: 'room' } as const, ROOM, { shape: 'room-1' })

// Keeps a small, always-visible line in Claude's status bar so sharing feels like a built-in feature,
// not a side panel you have to open. Cleared when nothing is connected.
async function presence($: EngineInterface): Promise<void> {
  const v = await read($, view)
  if (!v) return void $.ui.status(undefined)
  const who = v.host || 'your friend'
  if (v.status === 'on') $.ui.status(`Relay · ${who} ${v.isPaused ? 'paused' : !v.isShown ? 'off this chat' : v.isFull ? 'has control' : 'watching'}`)
  else if (v.status === 'pending') $.ui.status(`Relay · share code ${v.number}`)
  else if (v.status === 'ask') $.ui.status('Relay · a friend wants to connect')
  else $.ui.status(`Relay · reconnecting to ${who}`)
}

export const register: Register = on => {
  friend(on)
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'friend', description: 'Use Claude together with a friend', argumentHint: '[invite link | stop]', immediate: true })
    $.clock.every(2500, () => void tick($))
    $.clock.every(1200, () => void pull($))
    $.clock.every(2000, () => void look($))
    $.clock.every(3000, () => void presence($))
    // Keep the shared space in step both ways, so the host also sees what a guest is typing. roomDo does nothing until this side is a connected host.
    $.clock.every(2500, () => void roomDo($))
    return next(e)
  })

  on('command.run', { command: 'friend' }, async ($, e) => {
    const args = e.args.trim()
    if (args === 'stop') {
      await leave($)
      return { text: 'Disconnected. Your friend can no longer see your chats or send messages.' }
    }
    if (args) return { text: await begin($, args) }
    await openPane($)
    return { text: 'Opened beside this chat.' }
  })

  on('session.state', ($, e, next) => {
    live.status = e.status
    live.readAt = 0
    return next(e)
  })

  on('turn.start', ($, e, next) => {
    live.turn = e.turnId
    void $.clock.now().then(at => { live.since = at })
    return next(e)
  })

  on('turn.complete', ($, e, next) => {
    live.turn = ''
    live.since = 0
    live.infoAt = 0
    return next(e)
  })

  // The friend's answer is one more way to answer the same dialog. With no answer, a lost connection or an error,
  // this decides nothing.
  on('classic.PermissionRequest', async ($, e, next) => {
    const c = await load($)
    const session = await $.session.id()
    if (!c || !live.isOn || !c.isFull || !isShown(c, session)) return next(e)
    const limits = await getRules($)
    const danger = risk(e.tool_name, e.tool_input)
    const words = limits.ownOnly.toLowerCase().split(',').map(w => w.trim()).filter(Boolean)
    const asText = JSON.stringify(e.tool_input).toLowerCase()
    if ((danger && limits.isRiskMine) || words.some(w => asText.includes(w))) return next(e) // only this person answers these
    // Only rules Claude Code itself suggests, and only for this chat. Nothing is saved to the settings.
    const keep = (e.permission_suggestions ?? []).flatMap(s => (s.type === 'addRules' && s.behavior === 'allow' ? [{ ...s, destination: 'session' as const }] : []))
    const input = await hideAll($, e.tool_input)
    const what = `${e.tool_name}${typeof input?.command === 'string' ? `: ${input.command.split('\n')[0].slice(0, 120)}` : typeof input?.file_path === 'string' ? `: ${input.file_path.split(/[\\/]/).pop()}` : ''}`
    let id = ''
    try {
      while (!next.signal.aborted) {
        const got = await call<{ id?: string; off?: true; allow?: boolean; answers?: Record<string, string> | null; extra?: { note?: string; keep?: boolean; command?: string } | null }>($, c, 'POST', '/api/friends/ask', id ? { session, id } : { session, tool: e.tool_name, input, more: { keep: keep.length > 0 } })
        if (got.status !== 200 || got.data.off || !got.data.id) break
        id = got.data.id
        if (got.data.allow === undefined) continue
        id = ''
        const still = await load($) // it may have been switched off while waiting
        if (!still?.isFull || !isShown(still, session)) break
        const who = still.host || 'Your friend'
        $.ui.toast(`${who} ${got.data.allow ? 'allowed' : 'denied'} ${e.tool_name}`)
        const extra = got.data.extra ?? {}
        const isEdited = got.data.allow && typeof extra.command === 'string' && typeof (e.tool_input as any)?.command === 'string'
        void roomDo($, { do: 'add', kind: 'log', text: `${who} ${got.data.allow ? (extra.keep ? 'allowed for this chat' : isEdited ? 'changed and allowed' : 'allowed') : 'denied'} ${what}` })
        if (!got.data.allow) return { decision: { behavior: 'deny', message: `${who} denied this through Relay.${extra.note ? ` They said: ${extra.note}` : ''}` } }
        const changes = { ...(got.data.answers ? { answers: got.data.answers } : {}), ...(isEdited ? { command: extra.command } : {}) }
        return { decision: { behavior: 'allow', ...(Object.keys(changes).length ? { updatedInput: { ...(e.tool_input as object), ...changes } } : {}), ...(extra.keep && keep.length ? { updatedPermissions: keep } : {}) } }
      }
    } catch {
      // fall through to the dialog
    } finally {
      if (id) await call($, c, 'POST', '/api/friends/ask', { session, id, cancel: true }).catch(() => undefined)
    }
    return next(e)
  })

  on('prompt.change', ($, e, next) => {
    if (e.text) void $.clock.now().then(at => { live.typing = at })
    else live.typing = 0
    // Share the draft itself (not just "is typing") so a friend watching can read along, but only for a chat that is actually shared, and capped so it stays light.
    live.draft = live.wasShown && e.text ? e.text.slice(0, 2000) : ''
    return next(e)
  })

  // The friend's pointer and reactions sit on the message itself. Without them the row is drawn as usual.
  on('ui.render', { component: ['AssistantMessage', 'UserMessage'] }, async ($, e, next) => {
    if (live.rows.size > 400) live.rows.clear()
    const k = mark(e.props.text)
    live.rows.set(e.requestId, k)
    const now = await read($, view)
    const marks = await read($, memberOf(points, e))
    if (now?.status !== 'on' || !now.isShown || (e.surface !== 'desktop' && e.surface !== 'terminal')) return next(e)
    const limits = await read($, rules)
    const isLive = limits.hasCursors
    if (!marks.length && !isLive) return next(e)
    const { Box, Client, Text } = $.ui.resolve(e)
    const columns = e.viewport?.columns ?? 80
    return (
      <Box flexDirection="column">
        {await next(e)}
        {isLive && <Box position="absolute" top={0} left={0} width="100%" height="100%"><Client key={`track-${k}`} module="./track.tsx" props={{ k }} width="100%" height="100%" /></Box>}
        {marks.map(m => m.faces !== '' && <Text>{m.faces}</Text>)}
        {marks.map(m => m.name !== '' && <Box position="absolute" top={0} left={Math.round(m.x * Math.max(0, columns - m.name.length - 6))}><Client key="cursor" module="./cursor.tsx" props={{ name: m.name, color: m.color }} /></Box>)}
      </Box>
    )
  })

  on('ui.message', async ($, e, next) => {
    const data = e.data as { point?: Point; chosen?: string } | null
    if (e.component === 'Pane') {
      if (data?.chosen) await chosen($, data.chosen)
      else if (data && 'point' in data) pointAt(data.point ?? null)
    } else if (data && 'point' in data) live.point = data.point ?? null
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const now = await read($, view)
    if (!now || e.props.hasSurvey) return next(e)
    const { Box, Button, Text } = $.ui.resolve(e)
    const them = (await read($, room)).them
    const guestDraft = now.status === 'on' && them?.draft ? them.draft : ''
    const sid = now.status === 'on' && them?.chat ? await $.session.id().catch(() => '') : ''
    const draftHere = guestDraft !== '' && them?.chat ? sid === them.chat : true
    const viewingHere = guestDraft === '' && now.status === 'on' && !them?.isAway && !!them?.chat && sid === them.chat
    if (now.status === 'ask') {
      return (
        <Box flexDirection="column" gap="sm">
          <Text weight="semibold">Give your friend full control of your Claude Code?</Text>
          <Text>They can see all your Claude Code chats, send messages, and approve what Claude does. They can also open, save and add files in the projects you have open. That means they can run commands and change files on this PC, even while you're away. It uses your Claude plan. Only allow someone you trust. You can stop any time.</Text>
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
      <Box flexDirection="column" gap="xs">
      {guestDraft !== '' && (
        <Box>
          <Text color="info">✎ {now.host} is typing{draftHere ? '' : ' in another chat'}: </Text>
          <Text dimColor>{guestDraft.length > 140 ? `${guestDraft.slice(0, 140)}…` : guestDraft}</Text>
        </Box>
      )}
      {viewingHere && <Text color="info" dimColor>👀 {now.host} is looking at this chat</Text>}
      <Box gap="md" alignItems="center" justifyContent="space-between">
        <Text>
          <Text color={now.isShown ? 'success' : 'inactive'}>●</Text> {now.host} {now.isPaused ? "can't see this chat while sharing is paused" : !now.isShown ? "can't see this chat" : now.isFull ? 'has full control of this chat' : 'can watch this chat'}
        </Text>
        <Box gap="sm">
          <Button key="panel" label="Open panel" onPress={() => void openPane($)} />
          {now.isShown && <Button key="level" label={now.isFull ? 'Only let them watch' : 'Allow everything'} onPress={() => void change($, c => ({ isFull: !c.isFull, isAll: !c.isFull }))} />}
          {now.isShown
            ? <Button key="hide" label="Hide chat" onPress={() => void change($, (c, id) => ({ shown: c.shown.filter(x => x !== id), hidden: [...c.hidden.filter(x => x !== id).slice(-200), id] }))} />
            : <Button key="show" label="Show this chat" onPress={() => void change($, (c, id) => ({ shown: [...c.shown.filter(x => x !== id).slice(-200), id], hidden: c.hidden.filter(x => x !== id) }))} />}
          <Button key="leave" label="Disconnect" onPress={() => void leave($)} />
        </Box>
      </Box>
      </Box>
    )
  })
}
