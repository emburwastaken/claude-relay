import { expect, test } from 'claude-code/testing'

const ABOVE = { plugin: 'relay-share', component: 'AbovePrompt', props: {} } as const
const S = '11111111-1111-4111-8111-111111111111', LINK = 'http://100.64.0.9:47820/#0123456789abcdef0123'

function engine(on: any, state: { view: any; conn: any }, calls: any[]) {
  on('state.get', () => ({ value: { value: { shape: 'share-1', value: state.view }, version: 1 } }))
  on('state.set', (_: unknown, e: any) => { state.view = e.value.value; return { value: { isSet: true, version: 1 } } })
  on('store.get', () => ({ value: state.conn }))
  on('store.set', (_: unknown, e: any) => { state.conn = e.value; return { value: undefined } })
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
  await $.command.run({ command: 'relay-share', args: LINK })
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
  await $.command.run({ command: 'relay-share', args: LINK })
  const ui = await $.ui.mount({ ...ABOVE, surface: 'desktop' })
  await ui.press({ key: 'watch' })
  await ui.unmount()
  expect([state.conn.isFull, state.conn.isAll, state.conn.shown]).toEqual([false, false, [S]])
})

test('an address on the open internet is refused', async ($, on) => {
  const state = { view: null as any, conn: null as any }, calls: any[] = []
  engine(on, state, calls)
  await $.command.run({ command: 'relay-share', args: LINK.replace('100.64.0.9', '8.8.8.8') })
  expect([state.view, calls.length]).toEqual([null, 0])
})
