import type { EngineInterface } from 'claude-code'

import { isSecretFile } from './common'

// What a friend with full control may look up on this PC: this chat's project folder, and nothing outside it.
type $ = EngineInterface
const MAX = 3_000_000
const seen = new Map<string, string>()

/** Passwords, keys and tokens Claude Code can recognize are covered before anything leaves this PC. */
export async function hide($: $, text: string): Promise<string> {
  if (text.length < 8) return text
  const had = seen.get(text)
  if (had !== undefined) return had
  let out = ''
  for (let i = 0; i < text.length; i += 90_000) out += await $.session.redact(text.slice(i, i + 90_000)).catch(() => '[hidden: this part could not be checked]')
  if (seen.size > 1500) seen.clear()
  seen.set(text, out)
  return out
}
export async function hideAll($: $, value: unknown): Promise<any> {
  if (typeof value === 'string') return hide($, value)
  if (Array.isArray(value)) {
    const out: unknown[] = []
    for (const v of value) out.push(await hideAll($, v))
    return out
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) out[k] = await hideAll($, v)
    return out
  }
  return value
}

async function git($: $, args: string[]): Promise<string> {
  const got = await $.process.run(['git', '--literal-pathspecs', '-c', 'core.quotepath=off', ...args], { timeoutMs: 15_000 }).catch(() => null)
  return got?.exitCode === 0 ? got.stdout : ''
}
/** The real place of a path, or nothing when it leaves the project, even through a link. */
async function inside($: $, path: string): Promise<string | null> {
  if (/^([\\/]|[a-z]:)/i.test(path) || path.split(/[\\/]/).includes('..') || isSecretFile(path)) return null
  const root = (await $.fs.stat(await $.session.cwd(), { resolve: true })).realPath
  const real = (await $.fs.stat(path || '.', { resolve: true }).catch(() => null))?.realPath
  if (!root || !real || isSecretFile(real)) return null
  const flat = (p: string): string => p.replaceAll('\\', '/').toLowerCase().replace(/\/$/, '')
  return flat(real) === flat(root) || flat(real).startsWith(`${flat(root)}/`) ? real : null
}
const NO = { error: "That isn't in this chat's project folder, or it may hold passwords." }

export async function status($: $): Promise<{ branch: string; changed: number; repo: string }> {
  const l = (await git($, ['status', '--porcelain', '-b'])).split('\n').filter(Boolean)
  const remote = (await git($, ['remote', 'get-url', 'origin']).catch(() => '')).trim()
  const slug = /github\.com[:/]+([^/\s]+\/[^/\s]+?)(?:\.git)?$/.exec(remote)?.[1]
  return { branch: /^## (?:No commits yet on )?([^.\s]+)/.exec(l[0] ?? '')?.[1] ?? '', changed: Math.max(0, l.length - 1), repo: slug ? `https://github.com/${slug}` : '' }
}

export async function lookUp($: $, want: any): Promise<unknown> {
  const path = String(want?.path ?? '')
  if (want?.kind === 'changes') {
    const l = (await git($, ['status', '--porcelain', '-uall'])).split('\n').filter(Boolean)
    const word: Record<string, string> = { M: 'changed', A: 'new', '?': 'new', D: 'deleted', R: 'renamed' }
    return { list: l.slice(0, 200).map(x => { const p = x.slice(3).split(' -> ').pop()!.replaceAll('"', ''); return { name: p, path: p, note: word[x.trim()[0]!] ?? 'changed' } }) }
  }
  if (want?.kind === 'history') return { text: await hide($, (await git($, ['log', '-30', '--date=relative', '--format=%s%n    %an, %ad'])) || 'No saved history here.') }
  if (want?.kind === 'find') {
    const q = String(want.text ?? '').toLowerCase()
    return { list: (await git($, ['ls-files', '--cached', '--others', '--exclude-standard'])).split('\n').filter(p => p.toLowerCase().includes(q) && !isSecretFile(p)).slice(0, 80).map(p => ({ name: p, path: p })) }
  }
  if (want?.kind === 'grep') {
    const q = String(want.text ?? '').trim()
    if (q.length < 2) return { list: [] }
    const raw = await git($, ['grep', '-n', '-I', '-F', '-i', '-e', q]).catch(() => '')
    const safe = await hide($, raw)
    const list: { name: string; path: string; note?: string }[] = []
    for (const r of safe.split('\n')) {
      const m = /^([^:]+):(\d+):(.*)$/.exec(r)
      if (!m || isSecretFile(m[1]!)) continue
      list.push({ name: `${m[1]}:${m[2]}`, path: m[1]!, note: m[3]!.trim().slice(0, 100) })
      if (list.length >= 80) break
    }
    return { list }
  }
  if (want?.kind === 'diff') {
    if (isSecretFile(path) || /^([\\/]|[a-z]:)/i.test(path) || path.split(/[\\/]/).includes('..')) return NO
    const text = await git($, ['diff', 'HEAD', '--', path])
    if (text) return { text: (await hide($, text)).slice(0, 80_000) }
    const real = await inside($, path)
    return real ? { text: await hide($, (await $.fs.read(real, { length: 60_000 })).split('\n').map((l, i, a) => (i ? '+' : `@@ -0,0 +1,${a.length} @@\n+`) + l).join('\n')) } : NO
  }
  if (want?.kind === 'tree') {
    const real = await inside($, path)
    if (!real) return NO
    const l = (await $.fs.list(real)).filter(f => f.kind !== 'other' && !isSecretFile(f.name) && f.name !== 'node_modules')
    return { list: l.sort((a, b) => Number(b.kind === 'dir') - Number(a.kind === 'dir') || a.name.localeCompare(b.name)).slice(0, 200).map(f => ({ name: f.name, path: path ? `${path}/${f.name}` : f.name, isFolder: f.kind === 'dir', note: f.kind === 'dir' ? '' : `${Math.max(1, Math.round(f.size / 1024))} KB` })) }
  }
  if (want?.kind === 'read' || want?.kind === 'get') {
    const real = await inside($, path)
    if (!real) return NO
    const is = await $.fs.stat(real)
    if (is.kind !== 'file') return NO
    if (want.kind === 'get' || /\.png$/i.test(path)) return is.size > MAX ? { error: 'That file is too big. The most is 3 MB.' } : { bytes: (await $.fs.read(real, { as: 'bytes' })).base64 }
    const text = await $.fs.read(real, { length: 150_000 }).catch(() => '\0')
    return text.includes('\0') || text.includes('\uFFFD') ? { error: "That file isn't text. You can still save it to your PC." } : { text: (await hide($, text)) + (is.size > 150_000 ? '\n[There is more. This is only the start.]' : '') }
  }
  if (want?.kind === 'put') {
    const name = String(want.name ?? '').replace(/[^\p{L}\p{N}._ -]/gu, '_').replace(/^\.+/, '').slice(0, 100)
    const bytes = String(want.bytes ?? '')
    if (!name || bytes.length > (MAX * 4) / 3 + 8) return { error: 'That file is too big. The most is 3 MB.' }
    // Always a new file in its own folder: nothing here is ever replaced or run.
    for (let i = 0; i < 50; i++) {
      const to = `from-friend/${i ? `${i}-` : ''}${name}`
      if (await $.fs.exists(to)) continue
      await $.fs.write(to, { base64: bytes })
      return { path: to }
    }
    return { error: 'There are too many files with that name already.' }
  }
  return { error: "Your friend's add-on doesn't know how to do that. Ask them to update it." }
}
