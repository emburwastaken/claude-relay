import { expect, test } from 'claude-code/testing'

const ABOVE = { plugin: 'relay-share', component: 'AbovePrompt', props: {} } as const
const S = '11111111-1111-4111-8111-111111111111', LINK = 'http://100.64.0.9:47820/#0123456789abcdef0123'

function engine(on: any, state: { view: any; conn: any; friend?: any }, calls: any[]) {
  on('state.get', (_: unknown, e: any) => ({ value: { value: e.key === 'friend' ? (state.friend ? { shape: 'friend-1', value: state.friend } : undefined) : { shape: 'share-1', value: state.view }, version: 1 } }))
  on('state.set', (_: unknown, e: any) => { if (e.key === 'friend') state.friend = e.value.value; else state.view = e.value.value; return { value: { isSet: true, version: 1 } } })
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
const CHAT = { id: 'd~' + S, friend: 'Sky', title: 'Lantern', state: 'waiting', canSend: true, live: true, rev: 1, queued: 0, asks: [{ id: 'a1', tool: 'Bash', detail: 'gradlew build', questions: [] }] }
const friend = (o: object) => ({ step: 'chat', waiting: [], chats: [CHAT], past: [{ id: 'd~x', label: 'Bell' }], at: CHAT.id, lines: [{ who: 'claude', text: 'I can fix it.' }], picked: {}, note: '', ...o })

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
