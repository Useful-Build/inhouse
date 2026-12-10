// The root's read of a kept process's tool servers' lists, and its word on them (src/server/kept-tools.ts), and the
// session's check of each server against it (src/session/tool-lists.ts). No processes, no clock but the read's cap.
// Ways it could fail, written first:
// - a list that lost a tool, or changed one (its description, its schema), keeps the kept process: its model would keep
//   the old entry (test/run/kept-tools.test.ts pins that on the real CLI);
// - a list that only gained tools ends it (a fresh start for nothing), or is not said to have gained;
// - a list that can't be read whole (an error, a hang, a page with more to come, a name out of bounds, a name twice)
//   counts as read;
// - a read goes out without the run's token, or the reads wait on each other;
// - the session keeps a server whose CLI holds a tool the root no longer read, or says nothing of its tools.
import { describe, expect, it } from 'vitest'
import type { McpServerStatus } from '@anthropic-ai/claude-agent-sdk'
import { keptLists, keptTurnLists, readLists, type ListReads } from '../../src/server/kept-tools.ts'
import type { PushFetch } from '../../src/server/pusher.ts'
import { serverCheck } from '../../src/session/tool-lists.ts'

const tool = (name: string, description = 'A tool.', inputSchema: object = { type: 'object' }) => ({ name, description, inputSchema })
type Tool = ReturnType<typeof tool>
const ROUTE = { '/mcp/': 'inhouse', '/hub/': 'apps', '/actions/': 'actions' } as const

/** An egress answering each route's list, recording every read's token and how many were in flight together. */
function egress(lists: Partial<Record<keyof typeof ROUTE, Tool[] | (() => Response | Promise<Response>)>>) {
  const seen = { tokens: [] as (string | undefined)[], inFlight: 0, most: 0 }
  const fetch: PushFetch = async (url, init) => {
    seen.tokens.push(init.headers['x-run-token'])
    seen.most = Math.max(seen.most, ++seen.inFlight)
    await new Promise((r) => setImmediate(r))
    seen.inFlight--
    const list = lists[new URL(url).pathname as keyof typeof ROUTE]
    if (list === undefined) return new Response('no route', { status: 404 })
    if (typeof list === 'function') {
      // As a fetch does, an abort ends the wait (or refuses it, when it came first).
      if (init.signal.aborted) throw new Error('aborted')
      return Promise.race([list(), new Promise<never>((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))])
    }
    return Response.json({ jsonrpc: '2.0', id: 1, result: { tools: list } })
  }
  const read = (servers: ('inhouse' | 'apps' | 'actions')[], signal = new AbortController().signal, timeoutMs?: number) =>
    readLists({ fetch, egressUrl: 'http://egress.test/', token: 'tok_run', tokenHeader: 'x-run-token' }, servers, signal, timeoutMs)
  return { seen, read }
}

const ALL = ['inhouse', 'apps', 'actions'] as const

describe('readLists', () => {
  it('reads each server once, side by side, under the run token; each tool hashed on its own', async () => {
    const e = egress({ '/mcp/': [tool('memory_search')], '/hub/': [tool('desk_search'), tool('desk_orders')], '/actions/': [] })
    const reads = await e.read([...ALL])
    expect(e.seen.tokens).toEqual(['tok_run', 'tok_run', 'tok_run'])
    expect(e.seen.most).toBe(3)
    const apps = reads.apps as { tools: Record<string, string> }
    expect(Object.keys(apps.tools)).toEqual(['desk_search', 'desk_orders'])
    expect(apps.tools.desk_search).toMatch(/^[0-9a-f]{64}$/)
    expect(apps.tools.desk_search).not.toBe(apps.tools.desk_orders)
    expect(reads.actions).toEqual({ tools: {} })
  })

  it.each<[string, Tool[] | (() => Response), string]>([
    ['an error status', () => new Response('no', { status: 503 }), 'status 503'],
    ['not JSON', () => new Response('<html>', { status: 200, headers: { 'content-type': 'text/html' } }), 'status 200'],
    ['no list', () => Response.json({ jsonrpc: '2.0', id: 1, error: { code: -1, message: 'x' } }), 'no list'],
    ['a page with more to come', () => Response.json({ jsonrpc: '2.0', id: 1, result: { tools: [tool('a')], nextCursor: '2' } }), 'paged list'],
    ['a name out of bounds', [tool('')], 'a tool name out of bounds'],
    ['a name too long', [tool('x'.repeat(201))], 'a tool name out of bounds'],
    ['a name twice', [tool('a'), tool('a', 'again')], 'a tool listed twice'],
  ])('a list with %s is unread', async (_what, list, unread) => {
    const reads = await egress({ '/hub/': list }).read(['apps'])
    expect(reads.apps).toEqual({ unread })
  })

  it('a hung read is cut at its cap, unread; the others are read', async () => {
    const e = egress({ '/mcp/': [tool('memory_search')], '/hub/': () => new Promise<Response>(() => {}) })
    const reads = await e.read(['inhouse', 'apps'], new AbortController().signal, 20)
    expect(reads.apps).toMatchObject({ unread: expect.any(String) })
    expect(reads.inhouse).toMatchObject({ tools: { memory_search: expect.any(String) } })
  })

  it('a stop cuts the reads: unread, at once', async () => {
    const cut = new AbortController()
    const e = egress({ '/hub/': () => new Promise<Response>(() => {}) })
    const reading = e.read(['apps'], cut.signal)
    cut.abort()
    expect((await reading).apps).toMatchObject({ unread: expect.any(String) })
  })
})

describe('keptTurnLists', () => {
  const lists = async (l: Partial<Record<keyof typeof ROUTE, Tool[]>>, servers: ('inhouse' | 'apps' | 'actions')[] = ['inhouse', 'apps']) => egress(l).read(servers)
  const BEFORE = { '/mcp/': [tool('memory_search')], '/hub/': [tool('desk_search')] }

  it.each<[string, Partial<Record<keyof typeof ROUTE, Tool[]>>, ReturnType<typeof keptTurnLists>]>([
    ['the same lists', BEFORE, { lists: { inhouse: { names: ['memory_search'], gained: false }, apps: { names: ['desk_search'], gained: false } } }],
    ['a tool gained', { ...BEFORE, '/hub/': [tool('desk_orders'), tool('desk_search')] }, { lists: { inhouse: { names: ['memory_search'], gained: false }, apps: { names: ['desk_orders', 'desk_search'], gained: true } } }],
    ['a tool lost', { ...BEFORE, '/hub/': [] }, { fresh: 'apps: a tool removed' }],
    ['a tool swapped for another', { ...BEFORE, '/mcp/': [tool('memory_read')] }, { fresh: 'inhouse: a tool removed' }],
    ['a description changed', { ...BEFORE, '/hub/': [tool('desk_search', 'New words.')] }, { fresh: 'apps: a tool changed' }],
    ['a schema changed', { ...BEFORE, '/hub/': [tool('desk_search', 'A tool.', { type: 'object', properties: { q: { type: 'string' } } })] }, { fresh: 'apps: a tool changed' }],
    ['a tool changed beside one gained', { ...BEFORE, '/hub/': [tool('desk_search', 'New words.'), tool('desk_orders')] }, { fresh: 'apps: a tool changed' }],
  ])('%s', async (_what, now, word) => {
    const before = keptLists(await lists(BEFORE))
    expect(keptTurnLists(before, await lists(now), ['inhouse', 'apps'])).toEqual(word)
  })

  it('a list unread now, or with no baseline (its first read failed), ends the kept process', async () => {
    const unread: ListReads = { inhouse: { unread: 'status 503' }, apps: (await lists(BEFORE)).apps! }
    const before = keptLists(await lists(BEFORE))
    expect(keptTurnLists(before, unread, ['inhouse', 'apps'])).toEqual({ fresh: 'inhouse: list unread' })
    const noBaseline = keptLists({ ...(await lists(BEFORE)), apps: { unread: 'status 503' } })
    expect(noBaseline.apps).toBeUndefined()
    expect(keptTurnLists(noBaseline, await lists(BEFORE), ['inhouse', 'apps'])).toEqual({ fresh: 'apps: no baseline' })
    // `actions` switched on since: its server has no baseline either.
    expect(keptTurnLists(before, await lists({ ...BEFORE, '/actions/': [] }, [...ALL]), [...ALL])).toEqual({ fresh: 'actions: no baseline' })
  })
})

describe('serverCheck (the session, against the root\'s word)', () => {
  const connected = (names?: string[]): McpServerStatus => ({ name: 'apps', status: 'connected', ...(names === undefined ? {} : { tools: names.map((name) => ({ name })) }) }) as McpServerStatus
  it.each<[string, McpServerStatus | undefined, { names: string[]; gained: boolean }, ReturnType<typeof serverCheck>]>([
    ['the CLI holds what the root read', connected(['a']), { names: ['a'], gained: false }, { ok: true }],
    ['the list gained a tool', connected(['a']), { names: ['a', 'b'], gained: true }, { reconnect: 'gained' }],
    ['the CLI lacks a tool the root read', connected(['a']), { names: ['a', 'b'], gained: false }, { reconnect: 'names' }],
    ['the CLI says nothing of its tools', connected(), { names: ['a'], gained: false }, { reconnect: 'names' }],
    ['the CLI holds a tool the root no longer read', connected(['a', 'gone']), { names: ['a'], gained: false }, { down: 'a tool removed' }],
    ['the CLI holds one gone, even when the list gained', connected(['gone']), { names: ['b'], gained: true }, { down: 'a tool removed' }],
    ['not connected', { name: 'apps', status: 'failed' } as McpServerStatus, { names: ['a'], gained: false }, { reconnect: 'failed' }],
    ['not listed by the CLI', undefined, { names: ['a'], gained: false }, { reconnect: 'missing' }],
  ])('%s', (_what, status, now, word) => {
    expect(serverCheck(status, now)).toEqual(word)
  })
})
