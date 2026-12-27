import { atom, read } from 'claude-code'
import type { Register } from 'claude-code'

import { friend, look, openPane } from './friend'
import { call } from './net'
import { begin, change, connect, isShown, leave, live, load, pull, show, tick } from './share'

// The same value share.ts writes. The loader wants it named in each file that reads it.
const view = atom({ plugin: 'relay-share', key: 'view' } as const, null, { shape: 'share-1' })

export const register: Register = on => {
  friend(on)
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'friend', description: 'Use Claude together with a friend', argumentHint: '[invite link | stop]', immediate: true })
    $.clock.every(2000, () => void tick($))
    $.clock.every(1000, () => void pull($))
    $.clock.every(1500, () => void look($))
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
