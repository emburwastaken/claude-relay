export type Person = { id: string; name: string; color: string; where?: string | null; here: boolean; wave?: number | null }
/** Where a friend points: a message in this chat, and how far across and down it. */
export type Spot = { id: string; name: string; color: string; message: string; x: number; y: number }
export type Mark = { id: string; name: string; color: string; x: number; y: number }
/** The draft whose card was closed. */
export type Closed = { text: string; files: number }
export type Talk = { seq: number; by: string; color: string; text: string; mine: boolean; ts: number }
export type Relay = {
  me: string
  people: Person[]
  draft: { text: string; by: string[]; files: number }
  talk: Talk[]
  shared: boolean
  waiting: number
  stop: string | null
  update: string
}

declare module 'claude-code' {
  interface PluginState {
    'relay-link': { relay: Shaped<Relay | null>; approvals: boolean; sending: boolean; asking: string; note: string; lost: boolean; closed: Closed | null; pointing: StateFamily<Mark[]> }
  }
}
