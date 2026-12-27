import { expect, test } from 'claude-code/testing'

import { isSecretFile, mark, risk } from '../hooks/common'

const ABOVE = { plugin: 'relay-share', component: 'AbovePrompt', props: {} } as const
const S = '11111111-1111-4111-8111-111111111111', LINK = 'http://100.64.0.9:47820/#0123456789abcdef0123'

const SHAPE: Record<string, string> = { view: 'share-1', friend: 'friend-2', room: 'room-1', prefs: 'prefs-1', rules: 'rules-1' }
function engine(on: any, state: any, calls: any[]) {
  on('clock.now', () => ({ value: 1_800_000_000_000 }))
  on('session.cwd', () => ({ value: 'C:/work' }))
  on('session.redact', (_: unknown, e: any) => ({ value: e.text }))
  on('state.get', (_: unknown, e: any) => ({ value: { value: state[e.key] ? { shape: SHAPE[e.key], value: state[e.key] } : undefined, version: 1 } }))
  on('state.set', (_: unknown, e: any) => { state[e.key] = e.value.value; return { value: { isSet: true, version: 1 } } })
  on('store.get', (_: unknown, e: any) => ({ value: e.key === 'conn' ? state.conn : undefined }))
  on('store.set', (_: unknown, e: any) => { if (e.key === 'conn') state.conn = e.value; return { value: undefined } })
  on('session.id', () => ({ value: S }))
  on('session.messages', () => ({ value: [] }))
  on('env.get', () => ({ value: 'Sky' }))
  on('ui.toast', () => ({ value: undefined }))
  on('http.fetch', (_: unknown, e: any) => {
    const path = e.url.replace(/^http:\/\/[^/]+/, '')
    calls.push({ url: e.url, path, body: e.init?.body && JSON.parse(e.init.body) })
    const data = path === '/api/pair' ? { token: 't', device: { verify: '482 913' } } : path === '/api/me' ? { device: { status: 'pending' } } : {}
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(data) } }
  })
}

test('nothing is sent until the person clicks, and the click says what it allows', async ($, on) => {
  const state = { view: null as any, conn: null as any }, calls: any[] = []
  engine(on, state, calls)
  await $.command.run({ command: 'friend', args: LINK })
  expect(calls.length).toBe(0)
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...ABOVE, surface })
    expect(await ui.find({ type: 'Text', text: /run commands and change files on this PC/ })).toBeDefined()
    if (surface === 'desktop') await ui.press({ key: 'full' })
    await ui.unmount()
  }
  expect(calls[0].path).toBe('/api/pair')
  expect(calls[0].body.shows).toBe(true)
  expect(state.conn.isFull).toBe(true)
})

test('watch only gives one chat and no control', async ($, on) => {
  const state = { view: null as any, conn: null as any }, calls: any[] = []
  engine(on, state, calls)
  await $.command.run({ command: 'friend', args: LINK })
  const ui = await $.ui.mount({ ...ABOVE, surface: 'desktop' })
  await ui.press({ key: 'watch' })
  await ui.unmount()
  expect([state.conn.isFull, state.conn.isAll, state.conn.shown]).toEqual([false, false, [S]])
})

test('an address on the open internet is refused', async ($, on) => {
  const state = { view: null as any, conn: null as any }, calls: any[] = []
  engine(on, state, calls)
  await $.command.run({ command: 'friend', args: LINK.replace('100.64.0.9', '8.8.8.8') })
  expect([state.view, calls.length]).toEqual([null, 0])
})

const PANE = { plugin: 'relay-share', component: 'Pane', requestId: 'friend', props: { title: "Friend's Claude", isFocused: false, bodyColumns: 50, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} } } as const
const CHAT = { id: 'd~' + S, friend: 'Sky', title: 'Lantern', state: 'waiting', canSend: true, live: true, rev: 1, queued: 0, info: { model: 'claude-opus-5-6', branch: 'main', context: 71 }, asks: [{ id: 'a1', tool: 'Bash', detail: 'gradlew build', diff: '', path: '', command: 'gradlew build', why: '', risk: '', canKeep: true, questions: [] }] }
const friend = (o: object) => ({ step: 'chat', tab: 'chat', chosen: '', find: '', list: 'todo', files: null, checks: null, isSure: '', update: '', waiting: [], chats: [CHAT], past: [{ id: 'd~x', label: 'Bell' }], at: CHAT.id, lines: [{ who: 'claude', text: 'I can fix it.', k: 'k1' }], picked: {}, note: '', ...o })

test('the panel starts with two choices and connects nothing by itself', async ($, on) => {
  const state = { view: null as any, conn: null as any }, calls: any[] = []
  engine(on, state, calls)
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ key: 'theirs' })).toBeDefined()
    expect(await ui.find({ key: 'mine' })).toBeDefined()
    await ui.unmount()
  }
  expect(calls.length).toBe(0)
})

test('their chat shows what is asked in full, and Allow and messages go to it', async ($, on) => {
  const state = { view: null as any, conn: null as any, friend: friend({}) }, calls: any[] = []
  engine(on, state, calls)
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Text', text: /gradlew build/ })).toBeDefined()
    await ui.unmount()
  }
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'allow-a1' })
  await ui.input({ key: 'say', text: 'try blue' })
  await ui.unmount()
  expect(calls.find(c => /decide$/.test(c.path)).body).toEqual({ ask: 'a1', allow: true })
  expect(calls.some(c => c.body?.text === 'try blue')).toBe(true)
})

test('a friend who only lets you watch gives no message box', async ($, on) => {
  const state = { view: null as any, conn: null as any, friend: friend({ chats: [{ ...CHAT, canSend: false, asks: [] }] }) }
  engine(on, state, [])
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ key: 'say' })).toBeUndefined()
  await ui.unmount()
})

test('a risky command warns and needs two clicks, a note goes with a no, and a change goes with a yes', async ($, on) => {
  const ask = { ...CHAT.asks[0], command: 'rm -rf build', risk: risk('Bash', { command: 'rm -rf build' }) }
  const state = { view: null as any, conn: null as any, friend: friend({ chats: [{ ...CHAT, asks: [ask] }] }) as any }, calls: any[] = []
  engine(on, state, calls)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /deletes files/ })).toBeDefined()
  expect(await ui.find({ key: 'keep-a1' })).toBeUndefined()
  expect(await ui.find({ key: 'allow-a1' })).toBeUndefined()
  await ui.input({ key: 'note-a1', text: 'use gradlew clean' })
  await ui.input({ key: 'edit-a1', text: 'gradlew clean' })
  await ui.unmount()
  const sent = calls.filter(c => /decide$/.test(c.path)).map(c => c.body)
  expect(sent).toEqual([{ ask: 'a1', allow: false, extra: { note: 'use gradlew clean' } }, { ask: 'a1', allow: true, extra: { command: 'gradlew clean' } }])
})

test('every tab draws', async ($, on) => {
  const files = { kind: 'diff', path: 'src/a.ts', list: [], text: '@@ -1,1 +1,1 @@\n-a\n+b', png: '', note: '' }
  const item = { id: 'i1', by: 'Sky', host: false, kind: 'todo', text: 'Fix the bell', done: false, ts: 1_799_999_000_000 }
  const state = { view: null, conn: null } as any
  engine(on, state, [])
  for (const [tab, key] of [['chat', 'say'], ['together', 'done-i1'], ['files', 'f-save'], ['more', 'check']] as const) {
    Object.assign(state, { friend: friend({ tab, files, checks: [{ isFine: false, text: 'x' }], chosen: 'k1' }), room: { rev: 1, items: [item, { ...item, id: 'i2', kind: 'react', text: '🎉', data: { k: 'k1' } }, { ...item, id: 'i3', kind: 'log' }], them: { isAway: true, status: 'eating', tz: 60, point: { k: 'k1', x: 0.5, y: 0.5 } } } })
    for (const surface of ['terminal', 'desktop'] as const) {
      const ui = await $.ui.mount({ ...PANE, surface })
      expect(await ui.find({ key })).toBeDefined()
      await ui.unmount()
    }
  }
})

test('the person sharing gets their own settings', async ($, on) => {
  const state = { view: { status: 'on', number: '1', host: 'Sky', isShown: true, isFull: true }, conn: null as any } as any
  engine(on, state, [])
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  for (const key of ['away', 'light', 'risky', 'pause', 'project', 'leave']) expect(await ui.find({ key })).toBeDefined()
  await ui.unmount()
})

test('a guest sees the host typing in real time, with show more for a long draft', async ($, on) => {
  const long = 'blue, but check the contrast first because '.repeat(8)
  const state = { view: null as any, conn: null as any, friend: friend({}), room: { rev: 1, items: [], them: { draft: long } } } as any
  engine(on, state, [])
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /is typing/ })).toBeDefined()
  expect(await ui.find({ key: 'draftmore' })).toBeDefined()
  await ui.unmount()
})

test('a short draft shows in full with no show-more button', async ($, on) => {
  const state = { view: null as any, conn: null as any, friend: friend({}), room: { rev: 1, items: [], them: { draft: 'try the blue one' } } } as any
  engine(on, state, [])
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /try the blue one/ })).toBeDefined()
  expect(await ui.find({ key: 'draftmore' })).toBeUndefined()
  await ui.unmount()
})

test('a shared picture is drawn as an image, not a text label', async ($, on) => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  const state = { view: null as any, conn: null as any, friend: friend({ lines: [{ who: 'person', text: '', k: 'img1', png }] }), room: { rev: 1, items: [], them: null } } as any
  engine(on, state, [])
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Image' })).toBeDefined()
  await ui.unmount()
})

test('the host band shows what the guest is typing into their Claude', async ($, on) => {
  const state = { view: { status: 'on', number: '1', host: 'Sky', isShown: true, isFull: true }, conn: null as any, room: { rev: 1, items: [], them: { draft: 'can you check the logs' } } } as any
  engine(on, state, [])
  const ui = await $.ui.mount({ ...ABOVE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /can you check the logs/ })).toBeDefined()
  await ui.unmount()
})

test('the ? button is present and tips render when open', async ($, on) => {
  const off = { view: null as any, conn: null as any, friend: friend({}) }
  engine(on, off, [])
  let ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ key: 'help' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /message their Claude/ })).toBeUndefined()
  await ui.unmount()
  off.friend = friend({ showHelp: true }) as any
  ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /message their Claude/ })).toBeDefined()
  await ui.unmount()
})

test('reduce-motion toggle is in settings and a jump button shows with many messages', async ($, on) => {
  const many = Array.from({ length: 14 }, (_, i) => ({ who: 'claude', text: 'line ' + i, k: 'k' + i }))
  const state = { view: null as any, conn: null as any, friend: friend({ lines: many }) }
  engine(on, state, [])
  let ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ key: 'jump' })).toBeDefined()
  await ui.unmount()
  state.friend = friend({ tab: 'more' }) as any
  ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ key: 'p-motion' })).toBeDefined()
  expect(await ui.find({ key: 'tailscale' })).toBeDefined()
  await ui.unmount()
})

test('a long message collapses with show more; a short one does not', async ($, on) => {
  const state = { view: null as any, conn: null as any, friend: friend({ lines: [{ who: 'claude', text: 'y'.repeat(1200), k: 'k1' }] }) }
  engine(on, state, [])
  let ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ key: 'more-0' })).toBeDefined()
  await ui.unmount()
  state.friend = friend({ lines: [{ who: 'claude', text: 'short', k: 'k2' }] }) as any
  ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ key: 'more-0' })).toBeUndefined()
  await ui.unmount()
})

test('a long reply shows a read-time estimate', async ($, on) => {
  const state = { view: null as any, conn: null as any, friend: friend({ lines: [{ who: 'claude', text: 'word '.repeat(500), k: 'k1', ts: 1_800_000_000_000 }] }) }
  engine(on, state, [])
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /min read/ })).toBeDefined()
  await ui.unmount()
})

test('with several chats, a needs-me filter and per-chat follow appear', async ($, on) => {
  const two = [CHAT, { ...CHAT, id: 'd~other', title: 'Other', asks: [] }]
  const state = { view: null as any, conn: null as any, friend: friend({ chats: two }) }
  engine(on, state, [])
  let ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ key: 'needsme' })).toBeDefined()
  await ui.unmount()
  state.friend = friend({ chats: two, tab: 'more' }) as any
  ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ key: 'p-follow' })).toBeDefined()
  await ui.unmount()
})

test('settings expose auto-approve reads and a per-chat notification level', async ($, on) => {
  const state = { view: null as any, conn: null as any, friend: friend({ tab: 'more' }) }
  engine(on, state, [])
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ key: 'p-autoreads' })).toBeDefined()
  expect(await ui.find({ key: 'p-level' })).toBeDefined()
  await ui.unmount()
})

test('a chosen message can be added to the shared to-do list', async ($, on) => {
  const state = { view: null as any, conn: null as any, friend: friend({ chosen: 'k1' }) }
  engine(on, state, [])
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ key: 'todo-0' })).toBeDefined()
  await ui.unmount()
})

test('files tab offers search-inside-files, and the chat shows edited files', async ($, on) => {
  const state = { view: null as any, conn: null as any, friend: friend({ tab: 'files' }) }
  engine(on, state, [])
  let ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ key: 'f-grep' })).toBeDefined()
  await ui.unmount()
  state.friend = friend({ lines: [{ who: 'tool', text: 'Edit src/app.ts', k: '' }, { who: 'claude', text: 'done', k: 'k9' }] }) as any
  ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /Edited here: app\.ts/ })).toBeDefined()
  await ui.unmount()
})

test('the sharer panel has a do-not-share-pictures toggle', async ($, on) => {
  const state = { view: { status: 'on', number: '', host: 'Sky', isShown: true, isFull: true }, conn: null as any, friend: friend({ step: 'mine' }) }
  engine(on, state, [])
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ key: 'noimg' })).toBeDefined()
  await ui.unmount()
})

test('the connected view shows a presence line for the friend', async ($, on) => {
  const state = { view: null as any, conn: null as any, friend: friend({}) }
  engine(on, state, [])
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /Connected with Sky/ })).toBeDefined()
  await ui.unmount()
})

test('data-saver controls appear in settings', async ($, on) => {
  const state = { view: null as any, conn: null as any, friend: friend({ tab: 'more' }) }
  engine(on, state, [])
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ key: 'p-noimg' })).toBeDefined()
  expect(await ui.find({ key: 'p-sync' })).toBeDefined()
  await ui.unmount()
})

test('a GitHub link shows when the project has a repo, and help is offered', async ($, on) => {
  const withRepo = { ...CHAT, info: { ...CHAT.info, repo: 'https://github.com/a/b' } }
  const state = { view: null as any, conn: null as any, friend: friend({ chats: [withRepo] }) }
  engine(on, state, [])
  let ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /View this project on GitHub/ })).toBeDefined()
  await ui.unmount()
  state.friend = friend({ tab: 'more' }) as any
  ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ key: 'helppage' })).toBeDefined()
  await ui.unmount()
})

test('an available update shows a one-click Update now button', async ($, on) => {
  const state = { view: null as any, conn: null as any, friend: friend({ update: '9.9.9' }) }
  engine(on, state, [])
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ key: 'update-now' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /new version of Claude Relay is ready/ })).toBeDefined()
  await ui.unmount()
})

test('the invite screen explains the flow and keeps the copy button', async ($, on) => {
  const state = { view: null as any, conn: null as any, friend: friend({ step: 'invite' }) }
  engine(on, state, [])
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /Invite your friend/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /so you can see and help with their Claude/ })).toBeDefined()
  expect(await ui.find({ key: 'copy' })).toBeDefined()
  await ui.unmount()
})

test('the logo is a tappable brand element', async ($, on) => {
  const state = { view: null as any, conn: null as any, friend: friend({}) }
  engine(on, state, [])
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ key: 'brand' })).toBeDefined()
  await ui.unmount()
})

test('disconnect asks for a second tap to confirm', async ($, on) => {
  const state = { view: null as any, conn: null as any, friend: friend({ tab: 'more' }) }, calls: any[] = []
  engine(on, state, calls)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'end' })
  await ui.unmount()
  expect(calls.some(c => /devices/.test(c.path) && c.body?.action === 'revoke')).toBe(false)
  expect(state.friend.isSure).toBe('disconnect')
})

test('secret files, risky commands and message names', async () => {
  for (const p of ['.env', 'a/.env.local', 'keys/id_rsa', 'x.pem', '.git/config', 'a\\.ssh\\config', '.npmrc']) expect(isSecretFile(p)).toBe(true)
  for (const p of ['src/env.ts', 'README.md', 'environment/a.txt', '.gitignore']) expect(isSecretFile(p)).toBe(false)
  for (const c of ['rm -rf x', 'Remove-Item a -Recurse', 'git push --force', 'git reset --hard', 'irm http://x | iex', 'npm install left-pad']) expect(risk('Bash', { command: c })).not.toBe('')
  for (const c of ['ls', 'git status', 'npm test', 'cargo build']) expect(risk('Bash', { command: c })).toBe('')
  expect(mark('a  b\n')).toBe(mark('a b'))
})
