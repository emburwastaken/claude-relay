import { expect, test } from 'claude-code/testing'

const SEEN = {
  me: 'Robin', mark: 'm1', shared: true, waiting: 0, stop: null,
  people: [{ id: 'g', name: 'Sky', color: '#2f7f86', where: 'Lantern', here: true }],
  draft: { text: 'try ten ticks', by: ['Sky'], files: 0 },
  talk: [{ seq: 4, by: 'Sky', color: '#2f7f86', text: 'looks good', mine: false, ts: 1 }],
}
const PANE = {
  plugin: 'relay-link', component: 'Pane', requestId: 'relay-link',
  props: { title: 'Relay', isFocused: false, bodyColumns: 50, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const
const SURFACES = ['terminal', 'desktop', 'vscode', 'mobile'] as const

function engine(on: any, state: Record<string, unknown>, calls: any[] = [], reply: (path: string, body: any) => unknown = () => ({ ok: true })) {
  on('state.get', (_: unknown, e: any) => ({ value: { value: e.key === 'pointing' ? (state.pointing as any)?.[e.id] ?? [] : e.key === 'relay' ? { shape: 'relay-1', value: state.relay } : state[e.key], version: 1 } }))
  on('state.set', (_: unknown, e: any) => {
    state[e.key] = e.key === 'relay' ? e.value.value : e.value
    return { value: { isSet: true, version: 1 } }
  })
  on('env.get', (_: unknown, e: any) => ({ value: e.name === 'CLAUDE_RELAY_LINK' ? 'C:/link.json' : undefined }))
  on('fs.read', () => ({ value: '{"url":"http://127.0.0.1:47831","key":"k"}' }))
  on('session.id', () => ({ value: '11111111-1111-4111-8111-111111111111' }))
  on('ui.toast', () => ({ value: undefined }))
  on('http.fetch', (_: unknown, e: any) => {
    const path = e.url.replace('http://127.0.0.1:47831', ''), body = JSON.parse(e.init.body)
    calls.push({ path, body, key: e.init.headers['x-relay-key'] })
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(reply(path, body)) } }
  })
}

test('the pane says so when Relay is not running, on every surface', async ($, on) => {
  engine(on, { relay: null })
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ type: 'Text', text: /isn't connected/ })).toBeDefined()
    await ui.unmount()
  }
})

test('people, the draft and the discussion show, and typing goes to Relay', async ($, on) => {
  const calls: any[] = []
  engine(on, { relay: SEEN, approvals: false, note: '', asking: '' }, calls)
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    for (const text of [/Sky/, /try ten ticks/, /looks good/, /Only you can answer/]) expect(await ui.find({ type: 'Text', text })).toBeDefined()
    await ui.input({ key: 'say', text: 'thanks' })
    expect(calls.at(-1)).toEqual({ path: '/api/desk/do', key: 'k', body: { session: '11111111-1111-4111-8111-111111111111', action: 'say', text: 'thanks' } })
    await ui.unmount()
  }
})

test('the draft goes in the message box and is not submitted', async ($, on) => {
  const fills: any[] = [], sent: any[] = []
  engine(on, { relay: SEEN, approvals: false, note: '', asking: '' }, [], () => ({ text: 'try ten ticks', files: ['C:\\x\\a.png'] }))
  on('prompt.read', () => ({ value: { text: 'Hello', cursor: 5 } }))
  on('prompt.fill', (_: unknown, e: any) => { fills.push(e); return { isFilled: true } })
  on('prompt.submit', (_: unknown, e: any) => { sent.push(e); return { text: e.text } })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'use' })
  expect(fills.length).toBe(1)
  expect(fills[0].text).toBe('\ntry ten ticks\n@"C:\\x\\a.png"')
  expect(fills[0].mode).toBe('append')
  expect(sent.length).toBe(0)
  await ui.unmount()
})

test('a friend answers only when the host turned that on, questions included', async ($, on) => {
  const calls: any[] = [], state: Record<string, unknown> = { relay: SEEN, approvals: false, note: '', asking: '' }
  engine(on, state, calls, () => ({ id: 'a', allow: true, by: 'Sky' }))
  on('classic.PermissionRequest', () => ({}))
  const ask = (tool_name: string) => $.classic.PermissionRequest({ tool_name, tool_input: { command: 'ls' } })
  expect((await ask('Bash')).decision).toBeUndefined()
  state.approvals = true
  expect(calls.length).toBe(0)
  expect((await ask('AskUserQuestion')).decision).toEqual({ behavior: 'allow' })
  expect((await ask('Bash')).decision).toEqual({ behavior: 'allow' })
})

test('a lost connection decides nothing', async ($, on) => {
  engine(on, { relay: SEEN, approvals: true, note: '', asking: '' }, [], () => { throw new Error('gone') })
  on('classic.PermissionRequest', () => ({}))
  expect((await $.classic.PermissionRequest({ tool_name: 'Bash', tool_input: {} })).decision).toBeUndefined()
})

test("a friend's pointer is drawn on the message it points at, and touching it is reported", async ($, on) => {
  const calls: any[] = [], mark = { id: 'g', name: 'Sky', color: '#2f7f86', x: 0.5, y: 0.5 }
  engine(on, { relay: SEEN, approvals: false, note: '', asking: '', pointing: { 'msg-1': [mark] } }, calls)
  on('ui.render', ($: any, e: any) => { const { Text } = $.ui.resolve(e); return <Text>{e.props.text}</Text> })
  const row = (requestId: string) => ({ plugin: 'relay-link', component: 'AssistantMessage', requestId, surface: 'desktop', props: { text: 'hello there', isFirstOfReply: true, onScreen: { first: 0, last: 3, of: 4 } } }) as const
  const other = await $.ui.mount(row('msg-2'))
  expect(await other.find({ type: 'Client' })).toBeUndefined()
  await other.unmount()
  const ui = await $.ui.mount(row('msg-1'))
  expect(await ui.find({ type: 'Text', text: /hello there/ })).toBeDefined()
  expect(await ui.find({ type: 'Client' })).toBeDefined()
  await ui.pointer({ type: 'enter', x: 0, y: 0 })
  expect(calls.at(-1).body.action).toBe('touch')
  expect(calls.at(-1).body.text).toBe('g')
  await ui.unmount()
})

const BAND = { plugin: 'relay-link', component: 'AbovePrompt', requestId: 'band', surface: 'desktop', props: { hasSurvey: false } } as any

test('closing a draft hides it until something new is shared', async ($, on) => {
  const state: Record<string, unknown> = { relay: { ...SEEN, update: '' }, closed: null, lost: false, approvals: false, note: '', asking: '' }
  engine(on, state)
  on('ui.render', ($: any, e: any) => { const { Text } = $.ui.resolve(e); return <Text>-</Text> })
  const shows = async () => {
    const ui = await $.ui.mount(BAND)
    const is = (await ui.find({ key: 'use' })) !== undefined
    await ui.unmount()
    return is
  }
  const share = (text: string) => { state.relay = { ...SEEN, update: '', draft: { text, by: ['Sky'], files: 0 } } }
  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'close' })
  await ui.unmount()
  expect(await shows()).toBe(false)
  share('try ten ticks please')
  expect(await shows()).toBe(false)
  share('try ten ticks please\nand a warm glow')
  expect(await shows()).toBe(true)
  share('something else')
  expect(await shows()).toBe(true)
})

test('a lost connection says so, and can be hidden', async ($, on) => {
  const state: Record<string, unknown> = { relay: null, lost: true, closed: null, approvals: false, note: '', asking: '' }
  engine(on, state)
  on('ui.render', ($: any, e: any) => { const { Text } = $.ui.resolve(e); return <Text>-</Text> })
  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Text', text: /Relay is disconnected/ })).toBeDefined()
  expect(await ui.find({ key: 'start' })).toBeDefined()
  await ui.press({ key: 'hide' })
  expect(state.lost).toBe(false)
  await ui.unmount()
})

test("a friend's message goes to Claude only when the host turned that on, marked as theirs", async ($, on) => {
  const sent: any[] = [], state: Record<string, unknown> = { relay: SEEN, approvals: false, sending: false, note: '', asking: '' }
  const calls: any[] = []
  engine(on, state, calls, path => (path === '/api/desk/poll' ? { ...SEEN, spots: [], send: [{ id: 'm1', by: 'Sky', text: 'try blue' }] } : { ok: true }))
  on('prompt.submit', (_: unknown, e: any) => { sent.push(e.text); return { text: e.text } })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /Only you can send messages/ })).toBeDefined()
  await ui.press({ key: 'sending' })
  expect(state.sending).toBe(true)
  await ui.unmount()
  expect(sent.length).toBe(0)
})
