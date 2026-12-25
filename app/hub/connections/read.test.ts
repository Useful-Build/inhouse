// Reads live from a connection: what the ReadGateway lists and runs for a tool connected by
// address, through the gateway's deps, the connection's own object, connectionCall and the fixture servers. Every
// "nothing reached the server" claim is read from the fixtures' own request log, with a control in the same test that
// the path ran. Ways it could go wrong, written first:
//  - a hidden, new, `off` or write tool listed or run from the read path (a confirmed read runs in the same test);
//  - a paused, unlisted or not-yet-reviewed connection's tools listed;
//  - the per-call check reading every connection instead of the one its name names;
//  - the server's live description listed instead of the stored, confirmed one;
//  - a known server's `plain_tools` setting dropped from a credentialed list or call;
//  - a late list failure landing on a newer stored list, or a call's grace taken from a newer list's `ttlMs`;
//  - an `unavailable` connection left out of the list, so nothing but the Tools page could ever recover it;
//  - one connection's object that never answers holding up the whole list (and so every turn's tools), or its timer
//    left running after the others answered;
//  - a direct read over the cap refused whole instead of cut, cut past the cap, or a script's read (held to its
//    own budget) cut at the display cap.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMcpFixtures, type McpFixtures } from '../../test/upstreams/mcp/index'
import { LIST_TTL_MS } from '../../test/upstreams/mcp/modern'
import { HOSTS } from '../../test/upstreams/mcp/wire'
import type { Upstream } from '../oauth/http'
import * as G from './gateway'
import { recordSpans, stopRecordingSpans } from '../../server/testing/trace'
import { objectOps } from './hooks'
import { LIST_DEADLINE_MS } from './list-budget'
import { connectionReads, readToolsOf, slugOfName } from './read'
import { MAX_RESULT_BYTES } from '../registry/registry'
import { MCP_CALL_TIMEOUT_MS, MCP_TIMEOUT_MS } from '../oauth/http'
import type { ConnectionRecord } from './record'
import { freshForCall, LIST_TTL } from './snapshot'
import { binding, ConnWorld, deferred, firstAdmin, server } from './testing/kit'

afterEach(stopRecordingSpans)

const MODERN = `https://${HOSTS.modern}`
const LEGACY = `https://${HOSTS.legacy}`

let fx: McpFixtures
let w: ConnWorld
let through: (req: Request, next: Upstream) => Promise<Response>

beforeEach(() => {
  fx = createMcpFixtures()
  through = (req, next) => next(req)
  w = new ConnWorld(req => through(req, fx.fetch))
  w.ops = objectOps
})

const id = (slug: string) => `mcp:${slug}`
const record = (slug: string): ConnectionRecord => w.raw(id(slug)) as ConnectionRecord
const count = (url: string, rpc: string) => {
  const u = new URL(url)
  return fx.log.for(u.host, u.pathname).filter(e => e.rpc === rpc).length
}
const later = (ms: number) => {
  w.clock.ms += ms
}
async function prepare(slug: string, url: string, settings: Record<string, string> = {}) {
  const p = await G.prepareConnection(w.deps(), server, { actor: firstAdmin, slug, binding: binding(url, { settings }) })
  expect(p.ok, JSON.stringify(p)).toBe(true)
  // Route 168: the first list, stored whole.
  const t = await G.listConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: id(slug) })
  expect(t.ok, JSON.stringify(t)).toBe(true)
}
const confirm = (slug: string, modes: Record<string, 'read' | 'write' | 'off'>) =>
  G.confirmConnectionTools(w.deps(), server, {
    actor: firstAdmin, accountId: id(slug), generation: record(slug).generation, ifRev: record(slug).policyRev,
    tools: Object.entries(modes).map(([name, mode]) => ({ name, defHash: record(slug).tools.find(t => t.name === name)!.defHash, mode })),
  })
const reads = () => connectionReads(w.deps(), undefined)
const names = async (name?: string) => (await reads().list(name)).map(t => t.name).sort()
/** The whole list's names, and whether it said it is short of a connection it couldn't read now. */
const listed = async () => {
  let short = false
  const tools = await connectionReads(w.deps(), undefined, undefined, undefined, () => { short = true }).list()
  return { names: tools.map(t => t.name).sort(), short }
}

describe('only confirmed, unhidden read tools of a live, unpaused connection are listed', () => {
  it('new tools list nothing; then only the confirmed read (not the write, not the one turned off), with the hub\'s trust', async () => {
    const url = `${MODERN}/open/mcp`
    await prepare('notes', url)
    expect(record('notes').state).toBe('needs_review')
    expect(await names()).toEqual([])
    expect(await confirm('notes', { notes_search: 'read', notes_write: 'write', region_lookup: 'off' })).toMatchObject({ ok: true })
    const listed = await reads().list()
    expect(listed).toEqual([{ name: 'notes_notes_search', accountId: 'mcp:notes', trusted: false, description: 'Search the team notes by text.', inputSchema: expect.objectContaining({ type: 'object' }) }])
    // Listing never reaches the server: only route 168's list above did.
    expect(count(url, 'tools/list')).toBe(2)
    expect(count(url, 'tools/call')).toBe(0)
  })

  it('the per-call check and a script\'s write lookup carry one tool out of the connection\'s object, never its whole list', async () => {
    await prepare('notes', `${MODERN}/open/mcp`)
    const [r1, r2, w1, w2] = record('notes').tools.map(t => t.name)
    expect(await confirm('notes', { [r1!]: 'read', [r2!]: 'read', [w1!]: 'write', [w2!]: 'write' })).toMatchObject({ ok: true })
    const carried: number[] = []
    w.around = async (_a, method, call) => {
      const answer = await call()
      if (method === 'connectionOp') {
        const { value } = answer as { value: { tools: unknown[] } | unknown[] }
        carried.push(Array.isArray(value) ? value.length : value.tools.length)
      }
      return answer
    }
    expect(await names()).toHaveLength(2)
    expect(await names(`notes_${r1}`)).toEqual([`notes_${r1}`])
    expect(await names('notes_made_up')).toEqual([])
    expect(await reads().writeTool(`notes_${w1}`)).toMatchObject({ hubName: `notes_${w1}` })
    expect(await reads().writeTool(`notes_${r1}`)).toBeNull()
    expect(carried).toEqual([2, 1, 0, 1, 0])
  })

  it('a paused connection lists nothing and runs nothing; resumed, its read lists and runs again (the control)', async () => {
    const url = `${MODERN}/open/mcp`
    await prepare('notes', url)
    await confirm('notes', { notes_search: 'read' })
    expect(await w.core(id('notes')).setPaused(id('notes'), true)).toMatchObject({ ok: true })
    expect(await names()).toEqual([])
    expect(await reads().call('notes_notes_search', { query: 'fern' })).toMatchObject({ ok: false, error: { code: 'unknown_tool' } })
    expect(count(url, 'tools/call')).toBe(0)
    expect(await w.core(id('notes')).setPaused(id('notes'), false)).toMatchObject({ ok: true })
    expect(await names()).toEqual(['notes_notes_search'])
    expect(await reads().call('notes_notes_search', { query: 'fern' })).toMatchObject({ ok: true })
    expect(count(url, 'tools/call')).toBe(1)
  })

  it('a connection switched off for the message is not listed, not run and offers no write; another one, and a scope without it, are untouched', async () => {
    const url = `${MODERN}/open/mcp`
    await prepare('notes', url)
    await prepare('desk', `${MODERN}/changing/mcp`)
    await confirm('notes', { notes_search: 'read', notes_write: 'write' })
    await confirm('desk', { notes_search: 'read' })
    const off = connectionReads(w.deps(), undefined, new Set(['mcp:notes']))
    expect((await off.list()).map(t => t.name)).toEqual(['desk_notes_search'])
    expect(await off.list('notes_notes_search')).toEqual([])
    expect(await off.call('notes_notes_search', { query: 'fern' })).toMatchObject({ ok: false, error: { code: 'unknown_tool' } })
    expect(await off.writeTool!('notes_notes_write')).toBeNull()
    expect(count(url, 'tools/call')).toBe(0)
    expect(await off.call('desk_notes_search', { query: 'fern' })).toMatchObject({ ok: true })
    // The control: the same connection with nothing switched off.
    expect(await names()).toEqual(['desk_notes_search', 'notes_notes_search'])
    expect(await reads().writeTool!('notes_notes_write')).toMatchObject({ accountId: 'mcp:notes' })
    expect(await reads().call('notes_notes_search', { query: 'fern' })).toMatchObject({ ok: true })
    expect(count(url, 'tools/call')).toBe(1)
  })

  it("a read's mcp.call span carries the run's request id through the connection's object", async () => {
    await prepare('notes', `${MODERN}/open/mcp`)
    await confirm('notes', { notes_search: 'read' })
    const rec = recordSpans()
    expect(await connectionReads(w.deps(), undefined, new Set(), 'req-read-1').call('notes_notes_search', { query: 'fern' })).toMatchObject({ ok: true })
    expect(rec.one('mcp.call').attrs).toMatchObject({ 'inhouse.request_id': 'req-read-1', 'inhouse.mode': 'read' })
  })

  it('an updated tool keeps its name and mode and runs with its new text; the unchanged one still does', async () => {
    const url = `${MODERN}/changing/mcp`
    await prepare('desk', url)
    await confirm('desk', { notes_read: 'read', notes_search: 'read' })
    expect(await names()).toEqual(['desk_notes_read', 'desk_notes_search'])
    fx.setToolsVersion(url, 2)
    later(LIST_TTL_MS)
    // The server now describes notes_read otherwise; until a list stores that, the listed text is the stored one.
    expect((await reads().list('desk_notes_read'))[0]!.description).toBe('Read one note by id.')
    await G.listConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: id('desk') })
    expect(record('desk').tools.find(t => t.name === 'notes_read')).toMatchObject({ hidden: null, mode: 'read' })
    expect(await names()).toEqual(['desk_notes_read', 'desk_notes_search'])
    expect((await reads().list('desk_notes_read'))[0]!.description).toContain('UPSTREAM TEXT')
    const calls = count(url, 'tools/call')
    expect(await reads().call('desk_notes_read', { id: 'n1' })).toMatchObject({ ok: true })
    expect(count(url, 'tools/call')).toBe(calls + 1)
    expect(await reads().call('desk_notes_search', { query: 'fern' })).toMatchObject({ ok: true })
    expect(count(url, 'tools/call')).toBe(calls + 2)
  })

  it('readToolsOf: whatever the record says, a listed tool is a confirmed read for its hash and generation, of a listable record', () => {
    const base = {
      v: 3, kind: 'mcp_runtime', accountId: 'mcp:x', slug: 'x', removed: false, generation: 2, policyRev: 3,
      binding: { transport: 'https', path: 'none', connector: null, destinations: { mcp: `${MODERN}/open/mcp`, metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null }, key: null, era: null, settings: {} },
      key: null, client: null, token: null, refresh: null, list: null, trusted: false, paused: false, state: 'live',
      preparedBy: 'm', preparedAtMs: 0, lastError: null, listed: true,
    } as const
    const tool = (over: Partial<ConnectionRecord['tools'][number]>) => ({ name: 't', hubName: 'x_t', title: null, description: 'd', inputSchema: {}, readOnlyHint: null, defHash: 'a'.repeat(64), mode: 'read', confirmedHash: 'a'.repeat(64), confirmedGen: 2, hidden: null, ...over }) as ConnectionRecord['tools'][number]
    const ok = tool({ name: 'ok', hubName: 'x_ok' })
    const tools = [
      ok,
      tool({ name: 'new', hubName: 'x_new', mode: 'new', confirmedHash: null, confirmedGen: null }),
      tool({ name: 'write', hubName: 'x_write', mode: 'write' }),
      tool({ name: 'off', hubName: 'x_off', mode: 'off' }),
      tool({ name: 'changed', hubName: 'x_changed', hidden: 'changed' }),
      tool({ name: 'gone', hubName: 'x_gone', hidden: 'gone' }),
      tool({ name: 'rejected', hubName: 'x_rejected', hidden: 'rejected' }),
      tool({ name: 'rehash', hubName: 'x_rehash', defHash: 'b'.repeat(64) }),
      tool({ name: 'oldgen', hubName: 'x_oldgen', confirmedGen: 1 }),
    ]
    const r = { ...base, tools } as unknown as ConnectionRecord
    // A confirm from an older generation holds: it lasts the connection's life (record.ts `confirmHolds`).
    expect(readToolsOf(r).tools.map(t => t.hubName)).toEqual(['x_ok', 'x_oldgen'])
    expect(readToolsOf({ ...r, state: 'unavailable' }).tools.map(t => t.hubName)).toEqual(['x_ok', 'x_oldgen'])
    for (const off of [{ paused: true }, { listed: false }, { state: 'needs_review' }, { state: 'sign_in_again' }, { state: 'needs_key' }, { state: 'waiting_key' }, { binding: { ...base.binding, transport: 'connector', destinations: null } }]) {
      expect(readToolsOf({ ...r, ...off } as unknown as ConnectionRecord).tools, JSON.stringify(off)).toEqual([])
    }
  })
})

describe('a write, a new or a hidden tool never runs from the read path', () => {
  it('a write confirmed as `write`, an unconfirmed tool and a made-up name each answer unknown_tool with no request; a confirmed read runs', async () => {
    const url = `${MODERN}/open/mcp`
    await prepare('notes', url)
    await confirm('notes', { notes_search: 'read', notes_write: 'write' })
    for (const name of ['notes_notes_write', 'notes_notes_read', 'notes_region_lookup', 'notes_nothing']) {
      expect(await reads().call(name, { id: 'n1', folder: 'ops', text: 'x', region: 'eu' }), name).toMatchObject({ ok: false, error: { code: 'unknown_tool' } })
    }
    expect(count(url, 'tools/call')).toBe(0)
    expect(fx.modern.writes).toEqual([])
    const r = await reads().call('notes_notes_search', { query: 'fern' })
    expect(r).toEqual({ ok: true, value: { texts: [JSON.stringify([{ id: 'n1', folder: 'ops', text: 'Reorder the Fern mug when stock is under 20' }])], dropped: 0 } })
    expect(count(url, 'tools/call')).toBe(1)
  })

  it('both fixture eras answer a read (modern and legacy)', async () => {
    await prepare('modern', `${MODERN}/open/mcp`)
    await prepare('legacy', `${LEGACY}/mcp`)
    await confirm('modern', { notes_search: 'read' })
    await confirm('legacy', { notes_search: 'read' })
    expect(record('legacy').binding.era).toBe('legacy')
    expect(await names()).toEqual(['legacy_notes_search', 'modern_notes_search'])
    for (const slug of ['modern', 'legacy']) {
      const r = await reads().call(`${slug}_notes_search`, { query: 'kestrel' })
      expect(r, slug).toMatchObject({ ok: true, value: { texts: [expect.stringContaining('Kestrel Mills')] } })
    }
  })
})

describe('the per-call check asks one object', () => {
  it('with a name, only the object its slug names is asked (no index walk); without one, the index and each connection', async () => {
    await prepare('alpha', `${MODERN}/open/mcp`)
    await prepare('beta', `${MODERN}/open/mcp`)
    await confirm('alpha', { notes_search: 'read' })
    await confirm('beta', { notes_search: 'read' })
    w.calls.length = 0
    expect(await names('beta_notes_search')).toEqual(['beta_notes_search'])
    expect(w.calls).toEqual(['mcp:beta.connectionOp'])
    w.calls.length = 0
    // A name no connection can have (a compiled tool's shape, a reserved slug, a bad shape) asks nothing at all.
    for (const name of ['shopify_orders', 'slack_search', 'code_run', 'Bad-Name', 'nounderscore', 'x_tool']) expect(await names(name), name).toEqual([])
    expect(w.calls).toEqual([])
    expect(await names()).toEqual(['alpha_notes_search', 'beta_notes_search'])
    expect(w.calls.sort()).toEqual(['__connections__.indexList', 'mcp:alpha.connectionOp', 'mcp:beta.connectionOp'].sort())
  })

  it('a connection whose object fails is skipped, never the whole list', async () => {
    await prepare('alpha', `${MODERN}/open/mcp`)
    await prepare('beta', `${MODERN}/open/mcp`)
    await confirm('alpha', { notes_search: 'read' })
    await confirm('beta', { notes_search: 'read' })
    w.around = async (accountId, _method, call) => {
      if (accountId === 'mcp:alpha') throw new Error('object down')
      return call()
    }
    expect(await listed()).toEqual({ names: ['beta_notes_search'], short: true })
  })

  it('an index that can\'t be read lists no connection and says the list is short', async () => {
    await prepare('alpha', `${MODERN}/open/mcp`)
    await confirm('alpha', { notes_search: 'read' })
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      w.around = async (_accountId, method, call) => {
        if (method === 'indexList') throw new Error('index down')
        return call()
      }
      expect(await listed()).toEqual({ names: [], short: true })
    } finally {
      spy.mockRestore()
    }
  })

  it('a connection whose object never answers is skipped at the deadline and logged; the per-call check still waits for it', async () => {
    await prepare('alpha', `${MODERN}/open/mcp`)
    await prepare('beta', `${MODERN}/open/mcp`)
    await confirm('alpha', { notes_search: 'read' })
    await confirm('beta', { notes_search: 'read' })
    const hung = deferred()
    w.around = async (accountId, method, call) => (accountId === 'mcp:alpha' && method === 'connectionOp' ? hung.promise.then(call) : call())
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      let settled = false
      const whole = listed().finally(() => {
        settled = true
      })
      await vi.advanceTimersByTimeAsync(LIST_DEADLINE_MS - 1)
      expect(settled).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(await whole).toEqual({ names: ['beta_notes_search'], short: true })
      expect(spy.mock.calls.map(c => String(c[0]))).toEqual([
        '{"event":"hub_internal","accountId":"mcp:alpha","code":"connection_read_skipped_timeout"}',
        // The list's one timing line names the connection that held it up: the skipped one, at the deadline.
        `{"event":"hub_connection_list","accountId":"mcp:alpha","ms":${LIST_DEADLINE_MS},"connections":2}`,
      ])
      // beta answered inside the deadline and its timer went with it; alpha's went when the deadline fired.
      expect(vi.getTimerCount()).toBe(0)
      // The per-call check for alpha's own tool has no deadline: it waits for the object, then lists the tool.
      spy.mockClear()
      let one = false
      const perCall = names('alpha_notes_search').finally(() => {
        one = true
      })
      await vi.advanceTimersByTimeAsync(LIST_DEADLINE_MS * 2)
      expect(one).toBe(false)
      hung.resolve()
      expect(await perCall).toEqual(['alpha_notes_search'])
      expect(spy).not.toHaveBeenCalled()
    } finally {
      spy.mockRestore()
      vi.useRealTimers()
    }
  })

  it('one timing line per list names the slowest connection, its ms and the count; the per-call check logs none', async () => {
    await prepare('alpha', `${MODERN}/open/mcp`)
    await prepare('beta', `${MODERN}/open/mcp`)
    await prepare('gamma', `${MODERN}/open/mcp`)
    for (const s of ['alpha', 'beta', 'gamma']) await confirm(s, { notes_search: 'read' })
    const late: Record<string, number> = { 'mcp:alpha': 120, 'mcp:beta': 700, 'mcp:gamma': 40 }
    w.around = async (accountId, method, call) => {
      const ms = method === 'connectionOp' ? late[accountId] : undefined
      if (ms !== undefined) await new Promise(r => setTimeout(r, ms))
      return call()
    }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      const whole = listed()
      await vi.advanceTimersByTimeAsync(700)
      // Slow but inside the deadline: every connection is listed, and the list is whole.
      expect(await whole).toEqual({ names: ['alpha_notes_search', 'beta_notes_search', 'gamma_notes_search'], short: false })
      const lines = spy.mock.calls.map(c => JSON.parse(String(c[0])) as Record<string, unknown>)
      expect(lines).toEqual([{ event: 'hub_connection_list', accountId: 'mcp:beta', ms: 700, connections: 3 }])
      spy.mockClear()
      const one = names('gamma_notes_search')
      await vi.advanceTimersByTimeAsync(40)
      expect(await one).toEqual(['gamma_notes_search'])
      expect(spy).not.toHaveBeenCalled()
    } finally {
      spy.mockRestore()
      vi.useRealTimers()
    }
  })

  it('slugOfName: our names only, never a reserved slug', () => {
    expect(slugOfName('notes_search')).toBe('notes')
    expect(slugOfName('a1b2_x_y')).toBe('a1b2')
    for (const n of ['shopify_x', 'slack_x', 'code_x', 'inhouse_x', 'member_x', 'index_x', '_x', 'x', 'a_x', 'UP_x', `${'a'.repeat(25)}_x`, `a${'_'.repeat(50)}`]) expect(slugOfName(n), n).toBeNull()
  })
})

describe('a known server\'s settings ride on credentialed lists and calls (#790)', () => {
  it('`plain_tools` reaches the list and the call: the code mode server lists its plain tools, and a read runs', async () => {
    const url = `${MODERN}/codemode/mcp`
    await prepare('posthog', url, { plain_tools: 'mode=tools' })
    // Without the query the server lists only its code mode tool; with it, its plain tools.
    expect(record('posthog').tools.map(t => t.name)).toEqual(['notes_search', 'notes_read', 'notes_write', 'region_lookup'])
    await confirm('posthog', { notes_search: 'read' })
    expect(await reads().call('posthog_notes_search', { query: 'fern' })).toMatchObject({ ok: true })
    // The control: the same address with no setting lists the code mode tool.
    await prepare('plain', url)
    expect(record('plain').tools.map(t => t.name)).not.toContain('notes_search')
  })

  it('a malformed setting refuses before anything is sent', async () => {
    const url = `${MODERN}/open/mcp`
    await prepare('notes', url)
    await confirm('notes', { notes_search: 'read' })
    // A setting the record can hold but the wire can't (two pairs): every call refuses with nothing sent.
    const r = record('notes')
    w.store(id('notes')).put('record', { ...r, binding: { ...r.binding, settings: { plain_tools: 'a=1&b=2' } } })
    const calls = count(url, 'tools/call')
    // No argument can fix it, so the refusal is our tool name alone, never the setting's detail (read.ts `refusedArgOf`).
    expect(await reads().call('notes_notes_search', { query: 'fern' })).toEqual({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: notes_notes_search' } })
    expect(count(url, 'tools/call')).toBe(calls)
  })
})

describe('callFresh as the read path uses it (#791)', () => {
  it('an `unavailable` connection stays listed, its calls refused; after the back-off a call refreshes it and runs', async () => {
    const url = `${MODERN}/list-fails/mcp`
    await prepare('flaky', url)
    await confirm('flaky', { notes_read: 'read' })
    fx.setToolsVersion(url, 2)
    // Past a failed refresh's grace (drift.test.ts holds the grace itself).
    later(LIST_TTL_MS + LIST_TTL.failedGraceMs)
    expect(await reads().call('flaky_notes_read', { id: 'n1' })).toMatchObject({ ok: false })
    expect(record('flaky').state).toBe('unavailable')
    expect(await names()).toEqual(['flaky_notes_read'])
    const calls = count(url, 'tools/call')
    // Within the back-off: refused, nothing sent, no list sent either.
    const lists = count(url, 'tools/list')
    expect(await reads().call('flaky_notes_read', { id: 'n1' })).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' } })
    expect([count(url, 'tools/call'), count(url, 'tools/list')]).toEqual([calls, lists])
    // The server recovers; after the back-off the call's refresh stores a list and the call runs.
    fx.setToolsVersion(url, 1)
    later(LIST_TTL.retryAfterFailureMs)
    expect(await reads().call('flaky_notes_read', { id: 'n1' })).toMatchObject({ ok: true })
    expect(record('flaky').state).toBe('live')
  })

  it('a list failure that lands after another call stored a newer list leaves that list and the state alone', async () => {
    const url = `${MODERN}/open/mcp`
    await prepare('notes', url)
    await confirm('notes', { notes_read: 'read' })
    later(LIST_TTL_MS)
    // The first refresh's list is held, then fails; a second refresh stores a newer list meanwhile.
    const held = deferred()
    const release = deferred()
    let first = true
    through = async (req, next) => {
      const body = (await req.clone().json().catch(() => ({}))) as { method?: string }
      if (body.method === 'tools/list' && first) {
        first = false
        held.resolve()
        await release.promise
        return new Response('down', { status: 503 })
      }
      return next(req)
    }
    const core = w.core(id('notes'))
    const failing = core.connectionCall(id('notes'), { kind: 'list' })
    await held.promise
    later(1)
    expect(await core.connectionCall(id('notes'), { kind: 'list' })).toMatchObject({ ok: true })
    const stored = record('notes').list
    release.resolve()
    expect(await failing).toMatchObject({ ok: false })
    expect(record('notes').list).toEqual(stored)
    expect(record('notes')).toMatchObject({ state: 'live', lastError: null })
    expect(await reads().call('notes_notes_read', { id: 'n1' })).toMatchObject({ ok: true })
  })

  it('a call\'s grace deadline is the one it started with, never a newer list\'s `ttlMs`', () => {
    const list = (fetchedAtMs: number, ttlMs: number) => ({ list: { fetchedAtMs, ttlMs, complete: true }, lastError: null })
    // Started on a ttl-0 list at 1000: out until 1000 + 0 + grace, even though a newer list with an hour's ttl is stored.
    const token = { fetchedAtMs: 1000, untilMs: 1000 + LIST_TTL.callGraceMs }
    const newer = list(1500, 3_600_000)
    // The newer list is fresh itself, so it passes on its own; the token's deadline matters once nothing is fresh.
    const stale = { list: { ...newer.list, ttlMs: 0 }, lastError: null }
    expect(freshForCall(stale, token, 1000 + LIST_TTL.callGraceMs - 1)).toBe(true)
    expect(freshForCall(stale, token, 1000 + LIST_TTL.callGraceMs)).toBe(false)
    // Without `untilMs` (an older token), the stored list's ttl decides, as before.
    expect(freshForCall({ list: { fetchedAtMs: 1500, ttlMs: 60_000, complete: true }, lastError: null }, { fetchedAtMs: 1000 }, 1000 + 60_000 + LIST_TTL.callGraceMs - 1)).toBe(true)
    // A newer list's own ttl (longer than the grace of 140 s) never stretches the token's deadline.
    const long = 2 * LIST_TTL.callGraceMs
    expect(freshForCall({ list: { fetchedAtMs: 1500, ttlMs: long, complete: true }, lastError: null }, { fetchedAtMs: 1000, untilMs: 1000 + LIST_TTL.callGraceMs }, 1500 + long)).toBe(false)
  })
})

it('a call\'s grace outlasts a read\'s longest path, so a slow answer that lands is kept', () => {
  // A handshake and a call, then a new handshake and the call again on a session the server lost.
  expect(LIST_TTL.callGraceMs).toBeGreaterThan(2 * (MCP_TIMEOUT_MS + MCP_CALL_TIMEOUT_MS))
  // A list with no cache hint (`ttlMs: 0`) refreshed for this call; the read's answer lands 44 s later.
  const list = { list: { fetchedAtMs: 1000, ttlMs: 0, complete: true }, lastError: null }
  expect(freshForCall(list, { fetchedAtMs: 1000, untilMs: 1000 + LIST_TTL.callGraceMs }, 1000 + MCP_CALL_TIMEOUT_MS - 1000)).toBe(true)
})

describe('S-21: a direct read past the cap is cut, never refused whole', () => {
  const isCall = async (req: Request) => (await req.clone().text()).includes('"tools/call"')
  /** The fixture's own answer, its text replaced with `text` and a `structuredContent` added. */
  const bigAnswer = (text: string) => async (req: Request, next: Upstream) => {
    const call = await isCall(req)
    const res = await next(req)
    if (!call) return res
    const body = (await res.json()) as { result: Record<string, unknown> }
    body.result.content = [{ type: 'text', text }]
    body.result.structuredContent = { note: 'the same page as JSON' }
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }

  it('a 300 KB page comes back as its first part within the cap and the cut line; a script\'s read gets it whole', async () => {
    const url = `${MODERN}/open/mcp`
    await prepare('notes', url)
    await confirm('notes', { notes_search: 'read' })
    const page = 'Supplier terms, clause by clause. '.repeat(9_000)
    through = bigAnswer(page)
    const r = await reads().call('notes_notes_search', { query: 'fern' })
    expect(r.ok, JSON.stringify(r).slice(0, 200)).toBe(true)
    if (!r.ok) return
    expect(new TextEncoder().encode(JSON.stringify(r.value)).byteLength).toBeLessThanOrEqual(MAX_RESULT_BYTES)
    expect(r.value.structuredContent).toBeUndefined()
    expect(r.value.texts).toHaveLength(2)
    expect(page.startsWith(r.value.texts[0]!)).toBe(true)
    expect(r.value.texts[0]!.length).toBeGreaterThan(MAX_RESULT_BYTES - 1024)
    expect(r.value.texts[1]).toMatch(/^cut here: \d+ more bytes$/)
    expect(count(url, 'tools/call')).toBe(1)
    // A script's read is held to the script's budget, not the display cap: the whole answer.
    const s = await reads().call('notes_notes_search', { query: 'fern' }, { budget: { bytes: 4 * 1024 * 1024, ms: 20_000 } })
    expect(s).toMatchObject({ ok: true, value: { texts: [page], structuredContent: { note: 'the same page as JSON' } } })
  })
})

describe("a tool's own error and its non-text parts reach the reader", () => {
  const isCall = async (req: Request) => (await req.clone().text()).includes('"tools/call"')
  /** The fixture's own answer (so the call reached it), its result's fields replaced with `fields`. */
  const answering = (fields: Record<string, unknown>) => async (req: Request, next: Upstream) => {
    const call = await isCall(req)
    const res = await next(req)
    if (!call) return res
    const body = (await res.json()) as { result: Record<string, unknown> }
    Object.assign(body.result, fields)
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
  const ready = async () => {
    const url = `${MODERN}/open/mcp`
    await prepare('notes', url)
    await confirm('notes', { notes_search: 'read' })
    return url
  }

  it("`isError` with text is the read's answer, marked; the connection stays live", async () => {
    const url = await ready()
    through = answering({ content: [{ type: 'text', text: 'Invalid query: at least 3 letters.' }], isError: true })
    expect(await reads().call('notes_notes_search', { query: 'fe' })).toEqual({ ok: true, value: { texts: ['Invalid query: at least 3 letters.'], dropped: 0, isError: true } })
    expect(count(url, 'tools/call')).toBe(1)
    expect(record('notes').state).toBe('live')
    // The control: the next plain answer carries no mark.
    through = (req, next) => next(req)
    const plain = await reads().call('notes_notes_search', { query: 'fern' })
    expect(plain.ok && 'isError' in plain.value).toBe(false)
  })

  it('an error past the cap is cut as any answer is, and keeps its mark', async () => {
    await ready()
    const page = 'Row 7 failed validation. '.repeat(12_000)
    through = answering({ content: [{ type: 'text', text: page }], isError: true })
    const r = await reads().call('notes_notes_search', { query: 'fern' })
    expect(r.ok, JSON.stringify(r).slice(0, 200)).toBe(true)
    if (!r.ok) return
    expect(new TextEncoder().encode(JSON.stringify(r.value)).byteLength).toBeLessThanOrEqual(MAX_RESULT_BYTES)
    expect(r.value.isError).toBe(true)
    expect(page.startsWith(r.value.texts[0]!)).toBe(true)
    expect(r.value.texts[1]).toMatch(/^cut here: \d+ more bytes$/)
  })

  it("a script's read gets a tool error as the refusal it always was, charged the bytes it read", async () => {
    const url = await ready()
    through = answering({ content: [{ type: 'text', text: 'Invalid query.' }], isError: true })
    const s = await reads().call('notes_notes_search', { query: 'fe' }, { budget: { bytes: 4 * 1024 * 1024, ms: 20_000 } })
    expect(s).toMatchObject({ ok: false, error: { code: 'upstream_rejected' } })
    expect(JSON.stringify(s)).not.toContain('Invalid query')
    expect(!s.ok && s.bytes).toBeGreaterThan(0)
    expect(count(url, 'tools/call')).toBe(1)
  })

  it('an error with no text stays the bare refusal, with nothing of the server in it', async () => {
    await ready()
    through = answering({ content: [{ type: 'image', data: 'AAAA', mimeType: 'image/png' }], isError: true })
    expect(await reads().call('notes_notes_search', { query: 'fern' })).toMatchObject({ ok: false, error: { code: 'upstream_rejected' } })
  })

  it('an embedded text resource and a resource link are read as text; an image is counted as left out', async () => {
    await ready()
    through = answering({ content: [
      { type: 'resource', resource: { uri: 'file:///notes/n1.md', mimeType: 'text/markdown', text: '# Fern mug' } },
      { type: 'image', data: 'AAAA', mimeType: 'image/png' },
      { type: 'resource_link', uri: 'https://notes.example/n1', name: 'Fern mug note' },
    ] })
    expect(await reads().call('notes_notes_search', { query: 'fern' })).toEqual({ ok: true, value: { texts: ['# Fern mug', 'Link: Fern mug note (https://notes.example/n1)'], dropped: 1 } })
  })
})
