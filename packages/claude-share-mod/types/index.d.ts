export type View = { status: 'ask' | 'pending' | 'on' | 'lost'; number: string; host: string; isShown: boolean; isFull: boolean }

export type Ask = { id: string; tool: string; detail: string; questions: { question: string; options: string[] }[] }
export type Open = { id: string; friend: string; title: string; state: string; canSend: boolean; live: boolean; rev: number; queued: number; asks: Ask[] }
export type Line = { who: 'person' | 'claude' | 'tool'; text: string }
export type Friend = {
  step: 'start' | 'theirs' | 'mine' | 'tailscale' | 'invite' | 'chat'
  waiting: { id: string; name: string; number: string }[]
  chats: Open[]
  past: { id: string; label: string }[]
  at: string
  lines: Line[] | null
  picked: Record<string, string>
  note: string
}

declare module 'claude-code' {
  interface PluginState {
    'relay-share': { view: Shaped<View | null>; friend: Shaped<Friend> }
  }
}
