export type View = { status: 'ask' | 'pending' | 'on' | 'lost'; number: string; host: string; isShown: boolean; isFull: boolean }

declare module 'claude-code' {
  interface PluginState {
    'relay-share': { view: Shaped<View | null> }
  }
}
