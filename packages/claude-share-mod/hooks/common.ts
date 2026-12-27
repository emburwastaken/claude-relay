import type { Room, Rules, Prefs } from '../types'

export const VERSION = '1.0'
// Hidden build number. People only ever see VERSION ("1.0"); this just lets the one-click
// updater and the plugin system tell one release from the next. Bump the last part each ship.
export const BUILD = '1.0.15'
export const ROOM: Room = { rev: 0, items: [], them: null }
export const RULES: Rules = { isAway: false, status: '', isLight: true, hasCursors: true, until: 0, pausedUntil: 0, ownOnly: '', isRiskMine: false, perDay: 0, folders: [], idleDisconnect: 0, noImages: false }
export const PREFS: Prefs = { hasSound: true, hasAlerts: true, isDoneToo: true, hasErrors: true, hasCommands: true, hasCursors: true, isQuiet: false, isCompact: false, status: '', sound: 'chimes', names: {}, stars: [], hidden: [], muted: [], alertLog: [], streak: 0, lastDay: '', seenTour: false, reduceMotion: false, seen: {}, read: {}, following: '', autoReads: false, level: {}, syncSecs: 2, hideImages: false, together: 0 }
export const LISTS = [['todo', 'To-do'], ['note', 'Shared notepad'], ['idea', 'Ideas'], ['decision', 'Decisions'], ['bug', 'Bugs'], ['goal', 'Goals'], ['link', 'Links'], ['read', 'Reading list'], ['prompt', 'Saved messages'], ['pin', 'Pinned messages']] as const
export const SOUNDS = [['chimes', 'Chimes'], ['Windows Notify System Generic', 'Ding'], ['Windows Notify Calendar', 'Calendar'], ['Windows Notify Email', 'Email'], ['tada', 'Tada'], ['Speech On', 'Pop'], ['Windows Navigation Start', 'Swoosh']] as const
export const NEWS = `What's new in ${VERSION}:
• Fixed "Copy the setup message" when a leftover helper was stuck
• Clearer invite screen that explains what each step does
• Little touches: a warm welcome back, a streak flame 🔥
• Milestone cheers at 10 / 100 / 1000 messages together
• Try typing "gg" or "/dance", or tap the logo five times
• One-click "Update now" when a new version is out
• The update notice shows on every screen, for both of you
• A chime when your friend comes online
• "View this project on GitHub" link when there's a repo
• Warns the sharer if a project folder may hold passwords
• An "Open the help page" button when something's wrong
• Data saver: refresh less often and skip loading pictures
• Choose your refresh rate: Live / Balanced / Data saver
• A friend avatar shows who you're connected with
• "Also working" lists your other busy chats
• "Catch me up" summarises a chat you've been away from
• Chats needing an answer open first
• Sharer option: "Don't share pictures" for privacy
• Sharer sees "👀 looking at this chat" when you're here
• A gentle chime when your friend connects
• Search inside files for text, not just by name
• "Edited here" shows which files a chat touched
• Mark any message as a shared To-do
• A shared notepad you both edit
• Send code from your clipboard as a code block
• "Ask them to take over" pings your friend
• Auto-approve safe reads (Read, Grep, Glob) — optional
• Each request shows the folder and branch
• A banner counts requests waiting in your other chats
• Per-chat notifications: Everything / Only approvals / Nothing
• "Try sending now" to retry a queued message
• Unread dots on chats, with "Mark all read"
• "Only ones needing me" filter for the chat list
• Find a chat by name when you have lots
• "Only alert me about this chat" to focus on one
• Long replies collapse with a "Show more" button
• "~N min read" on long replies
• "New since you looked" line when you reopen a chat
• Code blocks highlight in typed messages too
• Jump to the latest message with one tap
• "? Tips" button explains each tab
• Reduce-motion option (turns off animations)
• "Last message" time on the current chat
• Open Tailscale from the panel; Disconnect now confirms
• See what your friend is typing, live, as they type it
• "Show more" on long messages being typed
• Pictures shared in a chat now show up
• Live cursors are on by default
• A quick welcome tour the first time you open /friend
• Weekly and hourly rate limits shown in the chat tab
• Batch approve: allow all safe requests at once
• 10 emoji reactions (was 5)
• Rock paper scissors, quick polls, goodnight
• Timestamps on messages
• Do not disturb / per-chat mute
• Idle auto-disconnect (configurable)
• Settings export, import and reset
• Line counts on file edits
• Copy file paths
• Connection ping display
• Offline message queue
• Alert history
• Streak counter
• Compact view
• Notification sound picker
• Forward and bulk archive`
export const FACES = ['👍', '❤️', '😂', '🎉', '👀', '🔥', '💯', '🤔', '👎', '🙏'] as const

/** Ready-made messages for Claude. */
export const QUICK = [
  ['Continue', 'Please continue.'],
  ['Explain it simpler', 'Explain that again in simpler words.'],
  ['Make it shorter', 'Give me a shorter version of that.'],
  ['Check your work', 'Check your last work carefully and fix any mistakes you find.'],
  ['Try another way', 'That approach is not right. Try a different one, and say briefly what is different.'],
  ['Undo your last change', 'Undo only the last change you made, and tell me which files you put back.'],
  ['What did you change?', 'List the files you changed in this chat and what changed in each, in plain words.'],
  ['Catch me up', 'Summarize this chat so far for someone who was away: what was asked, what is done, what is left.'],
  ['Make a plan first', 'Before changing anything, write a short plan and wait for a yes.'],
  ['Run it', 'Run the project and tell me what happens.'],
  ['Build it', 'Build the project and fix any errors.'],
  ['Run the tests', 'Run the tests and fix what fails.'],
  ['Check code style', 'Run the linter and formatter if the project has them, and fix what they find.'],
  ['Review the changes', 'Review the uncommitted changes for bugs and tell me the most important problems first.'],
  ['Write a commit message', 'Write a commit message for the current changes. Do not commit yet.'],
  ['Save a commit', 'Commit the current changes with a clear message. Do not push.'],
  ['Back up first', 'Make a safe copy of the files you are about to change, outside the project folder, and tell me where it is.'],
  ['Find leftover to-dos', 'List the TODO and FIXME comments in this project, most important first.'],
  ['Check for updates', 'Check which dependencies are out of date and which updates are safe. Do not change anything yet.'],
  ['Look for slow parts', 'Find the slowest parts of this project and suggest the easiest improvements.'],
  ['Release checklist', 'Make a short checklist of what is left before this can be released.'],
  ['Help with merge conflicts', 'Look at the merge conflicts and explain the choices before changing anything.'],
  ['Summarize the changes', 'Summarize all the changes made in this chat so far in a list.'],
  ['Check for security issues', 'Review the code for any security issues, following the OWASP top 10.'],
  ['Explain the error', 'Explain the last error message in simple words and suggest a fix.'],
  ['List open ports', 'List any servers or ports currently listening on this machine.'],
  ['What needs testing?', 'List what should be tested before this can be released, with the riskiest parts first.'],
] as const

const RISKS: [RegExp, string][] = [
  [/\brm\s+-[a-z]*[rf]|\bdel\s+\/|\brmdir\s+\/s|Remove-Item\b[^\n]*-(Recurse|Force)|\bformat\s+[a-z]:|\bdiskpart\b|\bshred\b/i, 'This deletes files.'],
  [/git\s+(reset\s+--hard|clean\s+-|push\b[^\n]*(--force|\s-f\b)|checkout\s+--|branch\s+-D)/i, 'This can throw away work or history.'],
  [/\breg(\.exe)?\s+(add|delete)|Set-ItemProperty\s+['"]?HK|\bbcdedit\b|Set-ExecutionPolicy|\bnetsh\b|Set-MpPreference|\bschtasks\b|\bsc(\.exe)?\s+(config|delete)/i, 'This changes Windows settings.'],
  [/(curl|wget|iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b[^\n]*\|\s*(ba|z)?sh\b|\b(iex|Invoke-Expression)\b|-enc(odedcommand)?\s/i, 'This downloads and runs something, or hides what it runs.'],
  [/\bsudo\b|RunAs\b/i, 'This runs as administrator.'],
  [/\.env\b|id_rsa|\.pem\b|\.ssh\b|credentials|\.pfx\b/i, 'This touches a file that may hold passwords or keys.'],
  [/\b(shutdown|Restart-Computer|Stop-Computer)\b/i, 'This turns the PC off or restarts it.'],
  [/\b(npm|pnpm|yarn|pip|pip3|cargo|winget|choco|gem)\s+(i|install|add)\b/i, 'This installs something.'],
  [/\bgit\s+push\b|\b(npm|cargo)\s+publish\b|\bgh\s+(release|pr)\b/i, 'This sends work out to the internet.'],
]
/** A plain warning for the riskiest commands. It is a hint, not a guarantee: no warning doesn't mean it's safe. */
export function risk(tool: string, input: any): string {
  const text = /^(Bash|PowerShell)$/.test(tool) ? String(input?.command ?? '') : String(input?.file_path ?? '')
  return RISKS.find(([r]) => r.test(text))?.[1] ?? ''
}

/** The same short name for a message on both PCs, so a pointer or a reaction lands on the right one. */
export function mark(text: string): string {
  let h = 5381
  const t = text.replace(/\s+/g, ' ').trim().slice(0, 300)
  for (let i = 0; i < t.length; i++) h = ((h * 33) ^ t.charCodeAt(i)) >>> 0
  return h.toString(36)
}

export function ago(ms: number): string {
  const m = Math.floor(ms / 60_000)
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.floor(m / 60)} h ago` : `${Math.floor(m / 1440)} d ago`
}

/** Files that usually hold passwords or keys are never opened or sent. */
export const isSecretFile = (path: string): boolean => /(^|[\\/])(\.env[^\\/]*|id_[a-z0-9]+|[^\\/]*\.(pem|key|pfx|p12|kdbx|jks)|\.npmrc|\.netrc|credentials[^\\/]*|\.credentials[^\\/]*|\.git-credentials)$|(^|[\\/])(\.ssh|\.aws|\.gnupg|\.git)([\\/]|$)/i.test(path)

/** Rock, paper, scissors: 0 = rock, 1 = paper, 2 = scissors. Returns 'win', 'lose' or 'draw'. */
export function rps(a: number, b: number): 'win' | 'lose' | 'draw' {
  if (a === b) return 'draw'
  return (a + 1) % 3 === b ? 'lose' : 'win'
}

/** Formats a timestamp for display: "12:34" or "yesterday 09:15". */
export function timeOf(ms: number, now: number): string {
  const d = new Date(ms), n = new Date(now)
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  if (d.toDateString() === n.toDateString()) return hm
  const yesterday = new Date(now - 86_400_000)
  if (d.toDateString() === yesterday.toDateString()) return `yesterday ${hm}`
  return `${d.getMonth() + 1}/${d.getDate()} ${hm}`
}
