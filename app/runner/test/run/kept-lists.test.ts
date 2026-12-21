// The root's read of a kept process's tool servers' lists, and its word on them (src/server/kept-tools.ts), and the
// session's check of each server against it (src/session/tool-lists.ts). No processes, no clock but the read's cap.
// Ways it could fail, written first:
// - a list that lost a tool, or changed one (its description, its schema), keeps the kept process: its model would keep
//   the old entry (test/run/kept-tools.test.ts pins that on the real CLI);
// - a list that only gained tools ends it (a fresh start for nothing), or is not said to have gained;
// - a list that can't be read whole (an error, a hang, a page with more to come, a name out of bounds, a name twice)
//   counts as read;
// - a list the egress marked short (a connection the hub couldn't read now) is taken as a stamp's whole list, so the
//   turn goes on without that connection's tools, or loses its kept process when the connection comes back;
// - a short list (read twice) ends a kept process for a tool it only left out, or hides a tool it did change, or
//   becomes the next baseline so the connection's tools look gained or lost later;
// - a read goes out without the run's token, or the reads wait on each other;
// - the session keeps a server whose CLI holds a tool the root no longer read, or says nothing of its tools.
import { describe, expect, it } from 'vitest'
import type { McpServerStatus } from '@anthropic-ai/claude-agent-sdk'
import { keptLists, keptTurnLists, readLists, RunLists, type ListReads } from '../../src/server/kept-tools.ts'
import { PARTIAL_LIST_META } from '../../../shared/list-cut.ts'
import type { PushFetch } from '../../src/server/pusher.ts'
import { serverCheck } from '../../src/session/tool-lists.ts'
import { countGuard } from '../../../shared/testing/count-guard.ts'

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
  return { seen, read, fetch }
}

const ALL = ['inhouse', 'apps', 'actions'] as const
/** A `tools/list` answer the egress marked short. */
const short = (tools: Tool[]) => () => Response.json({ jsonrpc: '2.0', id: 1, result: { tools, _meta: { [PARTIAL_LIST_META]: true } } })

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

  it('a list the egress marked short is read, and says so', async () => {
    const reads = await egress({ '/hub/': short([tool('desk_search')]), '/mcp/': [tool('memory_search')] }).read(['inhouse', 'apps'])
    expect(reads.apps).toEqual({ tools: { desk_search: expect.stringMatching(/^[0-9a-f]{64}$/) }, partial: true })
    expect(reads.inhouse).not.toHaveProperty('partial')
  })

  it('a short list is read once more: a whole second answer counts; short twice stays short; a failed second keeps the first', async () => {
    let calls = 0
    const back = egress({ '/hub/': () => (++calls === 1 ? short([tool('desk_search')])() : Response.json({ jsonrpc: '2.0', id: 1, result: { tools: [tool('desk_search'), tool('klav_profiles')] } })) })
    expect((await back.read(['apps'])).apps).toEqual({ tools: { desk_search: expect.any(String), klav_profiles: expect.any(String) } })
    expect(calls).toBe(2)
    const slow = egress({ '/hub/': short([tool('desk_search')]) })
    expect((await slow.read(['apps'])).apps).toMatchObject({ partial: true })
    expect(slow.seen.tokens).toHaveLength(2)
    let tries = 0
    const failing = egress({ '/hub/': () => (++tries === 1 ? short([tool('desk_search')])() : new Response('no', { status: 503 })) })
    expect((await failing.read(['apps'])).apps).toEqual({ tools: { desk_search: expect.any(String) }, partial: true })
  })

  it('a hung read is cut at its cap, unread; the others are read', async () => {
    const e = egress({ '/mcp/': [tool('memory_search')], '/hub/': () => new Promise<Response>(() => {}) })
    const reads = await e.read(['inhouse', 'apps'], new AbortController().signal, 20)
    expect(reads.apps).toMatchObject({ unread: expect.any(String) })
    expect(reads.inhouse).toMatchObject({ tools: { memory_search: expect.any(String) } })
  })

  it('a stop cuts the reads: unread, at once, not read again', async () => {
    const cut = new AbortController()
    const e = egress({ '/hub/': () => new Promise<Response>(() => {}) })
    const reading = e.read(['apps'], cut.signal)
    cut.abort()
    expect((await reading).apps).toMatchObject({ unread: expect.any(String) })
    expect(e.seen.tokens).toHaveLength(1)
  })

  it('a list unread once is read again at once: a second answer that is whole counts; two failures are unread', async () => {
    let calls = 0
    const flaky = egress({ '/hub/': () => (++calls === 1 ? new Response('no', { status: 503 }) : Response.json({ jsonrpc: '2.0', id: 1, result: { tools: [tool('desk_search')] } })) })
    expect((await flaky.read(['apps'])).apps).toMatchObject({ tools: { desk_search: expect.any(String) } })
    expect(calls).toBe(2)
    let fails = 0
    const down = egress({ '/hub/': () => (fails++, new Response('no', { status: 503 })) })
    expect((await down.read(['apps'])).apps).toEqual({ unread: 'status 503' })
    expect(fails).toBe(2)
  })

  it('a tool nested 20,000 deep (a connector\'s schema) is unread, not a stack overflow', async () => {
    const N = 20_000
    const deep = `{"jsonrpc":"2.0","id":1,"result":{"tools":[{"name":"deep","inputSchema":${'{"a":'.repeat(N)}1${'}'.repeat(N)}}]}}`
    const reads = await egress({ '/hub/': () => new Response(deep, { headers: { 'content-type': 'application/json' } }) }).read(['apps'])
    expect(reads.apps).toMatchObject({ unread: expect.any(String) })
  })

  it('a body whose cancel rejects is unread, not a rejection', async () => {
    const body = () => new ReadableStream({ cancel: () => Promise.reject(new Error('the body would not cancel')) })
    const reads = await egress({ '/hub/': () => new Response(body(), { status: 503 }) }).read(['apps'])
    // The cancel's throw, not the status it was answering: the read ended there, unread.
    expect(reads.apps).toEqual({ unread: expect.any(String) })
    expect(reads.apps).not.toEqual({ unread: 'status 503' })
  })
})

describe('keptTurnLists', () => {
  const lists = async (l: Partial<Record<keyof typeof ROUTE, Tool[]>>, servers: ('inhouse' | 'apps' | 'actions')[] = ['inhouse', 'apps']) => egress(l).read(servers)
  const BEFORE = { '/mcp/': [tool('memory_search')], '/hub/': [tool('desk_search')] }

  it.each<[string, Partial<Record<keyof typeof ROUTE, Tool[]>>, ReturnType<typeof keptTurnLists>]>([
    ['the same lists', BEFORE, { lists: { inhouse: { names: ['memory_search'], gained: false }, apps: { names: ['desk_search'], gained: false } } }],
    ['a tool gained', { ...BEFORE, '/hub/': [tool('desk_orders'), tool('desk_search')] }, { lists: { inhouse: { names: ['memory_search'], gained: false }, apps: { names: ['desk_orders', 'desk_search'], gained: true } } }],
    ['a tool lost', { ...BEFORE, '/hub/': [] }, { fresh: 'apps: tool_removed', why: 'tool_removed' }],
    ['a tool swapped for another', { ...BEFORE, '/mcp/': [tool('memory_read')] }, { fresh: 'inhouse: tool_removed', why: 'tool_removed' }],
    ['a description changed', { ...BEFORE, '/hub/': [tool('desk_search', 'New words.')] }, { fresh: 'apps: tool_changed', why: 'tool_changed' }],
    ['a schema changed', { ...BEFORE, '/hub/': [tool('desk_search', 'A tool.', { type: 'object', properties: { q: { type: 'string' } } })] }, { fresh: 'apps: tool_changed', why: 'tool_changed' }],
    ['a tool changed beside one gained', { ...BEFORE, '/hub/': [tool('desk_search', 'New words.'), tool('desk_orders')] }, { fresh: 'apps: tool_changed', why: 'tool_changed' }],
  ])('%s', async (_what, now, word) => {
    const before = keptLists(await lists(BEFORE))
    expect(keptTurnLists(before, await lists(now), ['inhouse', 'apps'])).toEqual(word)
  })

  it("a short list's missing tools are unknown, not removed: the turn goes on with every name the CLI was given or held", async () => {
    const before = keptLists(await lists({ ...BEFORE, '/hub/': [tool('desk_search'), tool('klav_profiles')] }))
    const held = { ...before, apps: { ...before.apps!, held: ['desk_search', 'klav_profiles', 'klav_lists'] } }
    const now = await egress({ ...BEFORE, '/hub/': short([tool('desk_search')]) }).read(['inhouse', 'apps'])
    expect(keptTurnLists(held, now, ['inhouse', 'apps'])).toEqual({ lists: { inhouse: { names: ['memory_search'], gained: false }, apps: { names: ['desk_search', 'klav_profiles', 'klav_lists'], gained: false } } })
    // A tool the short list did read that changed still ends it, and one it gained still connects again.
    const changed = await egress({ ...BEFORE, '/hub/': short([tool('desk_search', 'New words.')]) }).read(['inhouse', 'apps'])
    expect(keptTurnLists(held, changed, ['inhouse', 'apps'])).toEqual({ fresh: 'apps: tool_changed', why: 'tool_changed' })
    const gained = await egress({ ...BEFORE, '/hub/': short([tool('desk_search'), tool('desk_orders')]) }).read(['inhouse', 'apps'])
    expect(keptTurnLists(before, gained, ['inhouse', 'apps'])).toMatchObject({ lists: { apps: { names: ['desk_search', 'desk_orders', 'klav_profiles'], gained: true } } })
    // The same list read whole, without a tool, did remove it.
    const whole = await lists({ ...BEFORE, '/hub/': [tool('desk_search')] })
    expect(keptTurnLists(before, whole, ['inhouse', 'apps'])).toEqual({ fresh: 'apps: tool_removed', why: 'tool_removed' })
    expect(keptTurnLists(held, await lists({ ...BEFORE, '/hub/': [tool('desk_search'), tool('klav_profiles')] }), ['inhouse', 'apps'])).toEqual({ fresh: 'apps: tool_removed', why: 'tool_removed' })
  })

  it('a list unread now, or with no baseline (its first read failed), ends the kept process', async () => {
    const unread: ListReads = { inhouse: { unread: 'status 503' }, apps: (await lists(BEFORE)).apps! }
    const before = keptLists(await lists(BEFORE))
    expect(keptTurnLists(before, unread, ['inhouse', 'apps'])).toEqual({ fresh: 'inhouse: list_unread', why: 'list_unread' })
    const noBaseline = keptLists({ ...(await lists(BEFORE)), apps: { unread: 'status 503' } })
    expect(noBaseline.apps).toBeUndefined()
    expect(keptTurnLists(noBaseline, await lists(BEFORE), ['inhouse', 'apps'])).toEqual({ fresh: 'apps: no_baseline', why: 'no_baseline' })
    // `actions` switched on since: its server has no baseline either.
    expect(keptTurnLists(before, await lists({ ...BEFORE, '/actions/': [] }, [...ALL]), [...ALL])).toEqual({ fresh: 'actions: no_baseline', why: 'no_baseline' })
  })
})

describe('RunLists', () => {
  const io = (fetch: PushFetch) => ({ fetch, egressUrl: 'http://egress.test/', tokenHeader: 'x-run-token' })
  it('a fetch that throws is every server unread, never a rejection: a kept turn goes fresh, a baseline keeps nothing', async () => {
    const throwing: PushFetch = () => {
      throw new Error('refused')
    }
    const lists = new RunLists(io(throwing), false)
    await expect(lists.kept('tok', {})).resolves.toEqual({ fresh: 'inhouse: list_unread', why: 'list_unread' })
    const baseline = new RunLists(io(throwing), false)
    baseline.baseline('tok')
    await expect(baseline.settled()).resolves.toEqual({})
  })

  describe("the start's tool stamp against the kept process's", () => {
    const BEFORE = { '/mcp/': [tool('memory_search')], '/hub/': [tool('desk_search')] }
    const STAMP = 'a'.repeat(64)
    /** A kept process's lists as its last turn read them, and a run reading from `now` (its reads counted). */
    async function kept(now: Partial<Record<keyof typeof ROUTE, Tool[]>>) {
      const before = keptLists(await egress(BEFORE).read(['inhouse', 'apps']))
      const live = egress(now)
      return { before, live, lists: new RunLists(io(live.fetch), false) }
    }

    it('an equal stamp reads nothing: the turn takes the lists its process holds, and keeps them', async () => {
      const { before, live, lists } = await kept(BEFORE)
      await expect(lists.kept('tok', before, { was: STAMP, now: STAMP })).resolves.toEqual({ lists: { inhouse: { names: ['memory_search'], gained: false }, apps: { names: ['desk_search'], gained: false } } })
      lists.baseline('tok')
      expect(await lists.settled()).toEqual(before)
      expect(live.seen.tokens).toEqual([])
    })

    it.each<[string, { was?: string; now?: string }]>([
      ['no stamp on the start', { was: STAMP }],
      ['no stamp on the kept process', { now: STAMP }],
      ['neither', {}],
      ['a different stamp', { was: STAMP, now: 'b'.repeat(64) }],
    ])('%s reads every list, as before', async (_what, stamp) => {
      const { before, live, lists } = await kept(BEFORE)
      await expect(lists.kept('tok', before, stamp)).resolves.toMatchObject({ lists: { apps: { names: ['desk_search'], gained: false } } })
      expect(live.seen.tokens).toEqual(['tok', 'tok'])
    })

    it('a removed tool (a new stamp) reads the lists and goes fresh', async () => {
      const { before, lists } = await kept({ ...BEFORE, '/hub/': [] })
      await expect(lists.kept('tok', before, { was: STAMP, now: 'b'.repeat(64) })).resolves.toEqual({ fresh: 'apps: tool_removed', why: 'tool_removed' })
    })

    it('an equal stamp still reads when a baseline list was short: the connection back now is gained, and the whole list kept', async () => {
      const before = keptLists(await egress({ ...BEFORE, '/hub/': short([tool('desk_search')]) }).read(['inhouse', 'apps']))
      const live = egress({ ...BEFORE, '/hub/': [tool('desk_search'), tool('klav_profiles')] })
      const lists = new RunLists(io(live.fetch), false)
      await expect(lists.kept('tok', before, { was: STAMP, now: STAMP })).resolves.toEqual({ lists: { inhouse: { names: ['memory_search'], gained: false }, apps: { names: ['desk_search', 'klav_profiles'], gained: true } } })
      expect(live.seen.tokens).toEqual(['tok', 'tok'])
      expect(await lists.settled()).not.toHaveProperty('apps.partial')
    })

    it('a different stamp whose read is short of a connection (twice) goes on kept; the next baseline keeps the missing tools and stays short', async () => {
      const before = keptLists(await egress({ ...BEFORE, '/hub/': [tool('desk_search'), tool('klav_profiles')] }).read(['inhouse', 'apps']))
      const live = egress({ ...BEFORE, '/hub/': short([tool('desk_search')]) })
      const lists = new RunLists(io(live.fetch), false)
      await expect(lists.kept('tok', before, { was: STAMP, now: 'b'.repeat(64) })).resolves.toEqual({ lists: { inhouse: { names: ['memory_search'], gained: false }, apps: { names: ['desk_search', 'klav_profiles'], gained: false } } })
      expect(live.seen.tokens).toEqual(['tok', 'tok', 'tok'])
      const next = await lists.settled()
      expect(next.apps).toEqual({ tools: before.apps!.tools, partial: true })
      // The connection back and whole next turn: nothing gained or lost against what the CLI was given.
      const whole = new RunLists(io(egress({ ...BEFORE, '/hub/': [tool('desk_search'), tool('klav_profiles')] }).fetch), false)
      await expect(whole.kept('tok', next, { was: STAMP, now: STAMP })).resolves.toMatchObject({ lists: { apps: { names: ['desk_search', 'klav_profiles'], gained: false } } })
      expect(await whole.settled()).toEqual(before)
    })

    it("an equal stamp still reads when the process's own lists would end it: a tool its CLI holds that its list lacks", async () => {
      const { before, live, lists } = await kept(BEFORE)
      const held = { ...before, apps: { ...before.apps!, held: ['desk_search', 'desk_old'] } }
      await expect(lists.kept('tok', held, { was: STAMP, now: STAMP })).resolves.toEqual({ fresh: 'apps: tool_removed', why: 'tool_removed' })
      expect(live.seen.tokens).toEqual(['tok', 'tok'])
    })
  })

  describe("the start's tool stamp against the spare's (the Worker's when it asked for the spare)", () => {
    const THEN = { '/mcp/': [tool('memory_search')], '/hub/': [tool('desk_search')] }
    const STAMP = 'a'.repeat(64)
    const SAME = { lists: { inhouse: { names: ['memory_search'], gained: false }, apps: { names: ['desk_search'], gained: false } } }
    /** A spare's lists as read under its prestart token, and its first run reading from `now` (its reads counted). */
    async function spare(now: Partial<Record<keyof typeof ROUTE, Tool[]>>, then: Partial<Record<keyof typeof ROUTE, Tool[]>> = THEN) {
      const before = keptLists(await egress(then).read(['inhouse', 'apps']))
      const live = egress(now)
      return { before, live, lists: new RunLists(io(live.fetch), false) }
    }

    it('an equal stamp reads nothing: the first turn takes the lists read at the start-up, none differing, and its process keeps them', async () => {
      const { before, live, lists } = await spare(THEN)
      await expect(lists.spare('tok', before, { was: STAMP, now: STAMP })).resolves.toEqual(SAME)
      lists.baseline('tok')
      expect(await lists.settled()).toEqual(before)
      expect(live.seen.tokens, countGuard("on a spare's first turn whose tool stamp is the spare's", 'list reads (the start-up read each server once already)', 'runner/test/run/kept-lists.test.ts')).toEqual([])
    })

    it.each<[string, { was?: string; now?: string }]>([
      ['no stamp on the start', { was: STAMP }],
      ['no stamp on the spare (an older Worker)', { now: STAMP }],
      ['neither', {}],
      ['a different stamp', { was: STAMP, now: 'b'.repeat(64) }],
    ])('%s reads every list, as before, and says which differs', async (_what, stamp) => {
      const { before, live, lists } = await spare({ ...THEN, '/hub/': [tool('desk_search'), tool('desk_orders')] })
      await expect(lists.spare('tok', before, stamp)).resolves.toEqual({ lists: { inhouse: { names: ['memory_search'], gained: false }, apps: { names: ['desk_search', 'desk_orders'], gained: true } } })
      expect(live.seen.tokens).toEqual(['tok', 'tok'])
    })

    it("an equal stamp still reads when a server's list was short at the start-up: the connection back now is connected again", async () => {
      const { before, live, lists } = await spare({ ...THEN, '/hub/': [tool('desk_search'), tool('klav_profiles')] }, { ...THEN, '/hub/': [] })
      const shortBefore = { ...before, apps: { ...before.apps!, partial: true as const } }
      await expect(lists.spare('tok', shortBefore, { was: STAMP, now: STAMP })).resolves.toEqual({ lists: { inhouse: { names: ['memory_search'], gained: false }, apps: { names: ['desk_search', 'klav_profiles'], gained: true } } })
      expect(live.seen.tokens).toEqual(['tok', 'tok'])
    })

    it("an equal stamp still reads when a server's list wasn't read at the start-up: that one has nothing to take", async () => {
      const { before, live, lists } = await spare(THEN, { '/mcp/': THEN['/mcp/'] })
      expect(Object.keys(before)).toEqual(['inhouse'])
      await expect(lists.spare('tok', before, { was: STAMP, now: STAMP })).resolves.toEqual({ lists: { inhouse: { names: ['memory_search'], gained: false }, apps: { names: ['desk_search'], gained: true } } })
      expect(live.seen.tokens).toEqual(['tok', 'tok'])
    })
  })

  it("what the process keeps: the lists read, with the names its CLI said it held; a CLI holding a tool the list lost goes fresh", async () => {
    const answer = (url: string) => Response.json({ jsonrpc: '2.0', id: 1, result: { tools: url.endsWith('/hub/') ? [tool('desk_search')] : [tool('memory_search')] } })
    const reads = await egress({ '/mcp/': [tool('memory_search')], '/hub/': [tool('desk_search')] }).read(['inhouse', 'apps'])
    const lists = new RunLists(io(async (url) => answer(url)), false)
    lists.baseline('tok')
    lists.held({ apps: ['desk_search', 'desk_old'] })
    const kept = await lists.settled()
    expect(kept.apps?.held).toEqual(['desk_search', 'desk_old'])
    expect(kept.inhouse?.held).toBeUndefined()
    expect(keptTurnLists(kept, reads, ['inhouse', 'apps'])).toEqual({ fresh: 'apps: tool_removed', why: 'tool_removed' })
    lists.held({ apps: ['desk_search'] })
    expect(keptTurnLists(await lists.settled(), reads, ['inhouse', 'apps'])).toMatchObject({ lists: { apps: { names: ['desk_search'], gained: false } } })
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
