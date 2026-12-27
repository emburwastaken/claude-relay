import type { EngineInterface } from 'claude-code'

export async function call<T>($: EngineInterface, c: { url: string; token?: string }, method: 'GET' | 'POST', path: string, body?: object, timeoutMs = 15_000): Promise<{ status: number; data: T & { error?: string } }> {
  const got = await $.http.fetch(c.url + path, {
    method,
    headers: { 'content-type': 'application/json', ...(c.token ? { authorization: `Bearer ${c.token}` } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    redirect: 'manual',
    timeoutMs,
  })
  return { status: got.status, data: JSON.parse(got.text || '{}') as T & { error?: string } }
}
