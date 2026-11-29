// Runs a connector module in plain Node against the REST fixture, standing in for the hub's capability (Stage 1 M4-P2). The
// real capability (hub/connections/connector.ts) is tested in workerd by example.workers.test.ts; this one only has to be as
// strict as the rules the connector must already keep: a read-mode capability answers `{ ok: false, refused: 'method' }` to
// anything but GET and HEAD, the host must be the entry's, and the key is attached here, never by the connector.
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { FakeRestApi, REST_KEY } from '../../test/upstreams/rest/server'

export type Out = { fetch(url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }): Promise<unknown> }
export type ConnectorModule = {
  listTools(): unknown
  callTool(name: string, args: unknown, out: Out): Promise<unknown>
  check(out: Out): Promise<unknown>
}

export const KIT_DIR = join(import.meta.dirname, '..')

export async function loadModule(relative: string): Promise<ConnectorModule> {
  return (await import(/* @vite-ignore */ pathToFileURL(join(KIT_DIR, relative)).href)) as ConnectorModule
}

export type Sent = { url: string; method: string; headers: Record<string, string>; body: string | null }

/** A capability over `api`: `mode` as the hub grants it, `key` attached the way the hub's entry places it. */
export function capability(api: FakeRestApi, mode: 'read' | 'write', opts: { host?: string; key?: string } = {}): { out: Out; sent: Sent[] } {
  const sent: Sent[] = []
  const host = opts.host ?? api.host
  const out: Out = {
    async fetch(url, init = {}) {
      const method = (init.method ?? 'GET').toUpperCase()
      const u = new URL(url)
      sent.push({ url, method, headers: { ...(init.headers ?? {}) }, body: init.body ?? null })
      if (u.protocol !== 'https:' || u.host !== host) return { ok: false, refused: 'host_not_listed' }
      if (mode === 'read' && method !== 'GET' && method !== 'HEAD') return { ok: false, refused: 'method' }
      const res = await api.fetch(new Request(url, { method, headers: { ...(init.headers ?? {}), authorization: `Bearer ${opts.key ?? REST_KEY}` }, ...(init.body !== undefined ? { body: init.body } : {}) }))
      return { ok: true, status: res.status, headers: { 'content-type': res.headers.get('content-type') ?? '' }, body: await res.text() }
    },
  }
  return { out, sent }
}
