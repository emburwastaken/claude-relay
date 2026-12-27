export type View = { status: 'ask' | 'pending' | 'on' | 'lost'; number: string; host: string; isShown: boolean; isFull: boolean; isPaused?: boolean }

/** What the person sharing their Claude chose. */
export type Rules = { isAway: boolean; status: string; isLight: boolean; hasCursors: boolean; until: number; pausedUntil: number; ownOnly: string; isRiskMine: boolean; perDay: number; folders: string[]; idleDisconnect: number; noImages: boolean }

export type Ask = { id: string; tool: string; detail: string; diff: string; path: string; command: string; why: string; risk: string; canKeep: boolean; questions: { question: string; options: string[] }[] }
export type Info = { model?: string; context?: number; limits?: { kind: string; used: number }[]; branch?: string; folder?: string; changed?: number; since?: number; isLight?: boolean; version?: string; repo?: string }
export type Open = { id: string; friend: string; title: string; state: string; canSend: boolean; live: boolean; rev: number; queued: number; info: Info | null; asks: Ask[] }
export type Line = { who: 'person' | 'claude' | 'tool'; text: string; k: string; ts?: number; png?: string }
export type Item = { id: string; by: string; host: boolean; kind: string; text: string; data?: any; done: boolean; ts: number }
export type Point = { k: string; x: number; y: number } | null
export type Here = { isAway?: boolean; status?: string; typing?: number; chat?: string; point?: Point; tz?: number; name?: string; draft?: string } | null
export type Room = { rev: number; items: Item[]; them: Here }
export type Prefs = { hasSound: boolean; hasAlerts: boolean; isDoneToo: boolean; hasErrors: boolean; hasCommands: boolean; hasCursors: boolean; isQuiet: boolean; isCompact: boolean; status: string; sound: string; names: Record<string, string>; stars: string[]; hidden: string[]; muted: string[]; alertLog: string[]; streak: number; lastDay: string; seenTour: boolean; reduceMotion: boolean; seen: Record<string, number>; read: Record<string, number>; following: string; autoReads: boolean; level: Record<string, string>; syncSecs: number; hideImages: boolean; together: number }
export type Files = { kind: 'changes' | 'folder' | 'file' | 'diff' | 'history' | 'find' | 'grep'; path: string; list: { name: string; path: string; isFolder?: boolean; note?: string }[]; text: string; png: string; note: string }
export type Friend = {
  step: 'start' | 'theirs' | 'mine' | 'tailscale' | 'invite' | 'chat'
  tab: 'chat' | 'together' | 'files' | 'more'
  waiting: { id: string; name: string; number: string }[]
  chats: Open[]
  past: { id: string; label: string }[]
  at: string
  lines: Line[] | null
  picked: Record<string, string>
  note: string
  chosen: string
  find: string
  list: string
  files: Files | null
  checks: { isFine: boolean; text: string }[] | null
  isSure: string
  update: string
  queue: string[]
  ping: number
  openDraft: boolean
  showHelp: boolean
  openKeys: string[]
  onlyAsks: boolean
  chatFind: string
}

declare module 'claude-code' {
  interface PluginState {
    'relay-share': { view: Shaped<View | null>; friend: Shaped<Friend>; room: Shaped<Room>; prefs: Shaped<Prefs>; rules: Shaped<Rules>; points: StateFamily<Mark[]> }
  }
}
export type Mark = { name: string; color: string; x: number; y: number; faces: string }
