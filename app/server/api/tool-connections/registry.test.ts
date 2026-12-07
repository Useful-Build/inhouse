// Routes 161 to 171, on the real migrations, with a fake ConnectGateway.
// Every expected value is written by hand. Ways they can fail, written down first:
//  1. a Member prepares, edits or removes a connection (the matrix refuses first; each handler again), or an Admin can't;
//  2. with the kill switch off (`CONNECTIONS_ON` false), a prepare runs in a product build, whatever its env says, or
//     reads its body first; or with it on (its value in the source), a product build still refuses;
//  3. the copy, the hub call or the audit line don't follow each other: a line for a refused call, a second line for a
//     retried prepare, a stale `ifRev` that changes something, a remove of nothing that writes a line;
//  4. (retired: signin.test.ts covers route 165);
//  5. a hub refusal leaks its message, or reads as success.
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { CallerScope, ConnectionView, HubResult, UpdateConnectionRequest } from '../../../hub/index/contract.ts'
import { accessMatrix } from '../../access-matrix.ts'
import { checkAccess } from '../../auth/matrix.ts'
import type { Principal } from '../../auth/principal.ts'
import { openStores } from '../../db/stores.ts'
import { ctx, lastLineId, linesSince, person, personPrincipal, reqId } from '../../db/test-support.ts'
import { ConnectionDetailSchema } from '../../../shared/contract/connections.ts'
import type { ConnectionsGateway } from './kit.ts'
import { registryHandlers } from './registry.ts'
import { CONNECTIONS_ON, compiledConnectionsBuild, connectionsOn } from './switch.ts'

const db = env.DB
const stores = openStores(env)
const T = 1_800_000_000_000
let u = 0
const slug = () => `r${++u}${Math.random().toString(36).slice(2, 7)}`
// The kill switch's paths: `constant: false` stands in for `CONNECTIONS_ON` off (switch.ts), now that it's on.
const ON = { testBuild: true, constant: false }
const OFF = { testBuild: false, constant: false }
const TEST_ENV = { INHOUSE_TEST_BUILD: '1' }

const destinations = (s: string) => ({ mcp: `https://${s}.example.com/mcp`, metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null })
const view = (s: string, over: Partial<ConnectionView> = {}): ConnectionView => ({
  accountId: `mcp:${s}`, slug: s, generation: 1, policyRev: 1, transport: 'https', path: 'none', connector: null, destinations: destinations(s),
  era: null, settings: {}, trusted: false, paused: false, state: 'needs_review', list: null, ...over,
})
const prepareBody = (s: string, over: Record<string, unknown> = {}) => ({
  slug: s, name: 'Help desk', about: 'Tickets and replies',
  binding: { transport: 'https', path: 'none', destinations: destinations(s), settings: {} }, ...over,
})

type Call = { method: string; scope: CallerScope; req: unknown }
/** A hub holding connections by account id, answering as the hub's gateway does for these four methods. */
function fakeHub(init: { refuse?: Partial<Record<keyof ConnectionsGateway, { code: string; message: string }>> } = {}) {
  const calls: Call[] = []
  const held = new Map<string, ConnectionView>()
  const refused = <T>(m: keyof ConnectionsGateway): HubResult<T> | null => {
    const e = init.refuse?.[m]
    return e ? ({ ok: false, error: e } as HubResult<T>) : null
  }
  const hub: ConnectionsGateway = {
    async prepareConnection(scope, req) {
      calls.push({ method: 'prepareConnection', scope, req })
      const r = refused<ConnectionView>('prepareConnection')
      if (r) return r
      const id = `mcp:${req.slug}`
      const v = held.get(id) ?? view(req.slug)
      held.set(id, v)
      return { ok: true, value: v }
    },
    async getConnection(scope, req) {
      calls.push({ method: 'getConnection', scope, req })
      const r = refused<ConnectionView>('getConnection')
      if (r) return r
      const v = held.get(req.accountId)
      return v ? { ok: true, value: v } : { ok: false, error: { code: 'unknown_tool', message: 'unknown tool' } }
    },
    async updateConnection(scope, req: UpdateConnectionRequest) {
      calls.push({ method: 'updateConnection', scope, req })
      const r = refused<ConnectionView>('updateConnection')
      if (r) return r
      const v = held.get(req.accountId)
      if (!v) return { ok: false, error: { code: 'unknown_tool', message: 'unknown tool' } }
      if (v.policyRev !== req.ifRev) return { ok: false, error: { code: 'connect_stale', message: 'stale: ifRev' } }
      const next = { ...v, ...(req.settings !== undefined ? { settings: req.settings } : {}) }
      const changed = JSON.stringify(next) !== JSON.stringify(v)
      const out = changed ? { ...next, policyRev: v.policyRev + 1 } : v
      held.set(req.accountId, out)
      return { ok: true, value: out }
    },
    async removeConnection(scope, req) {
      calls.push({ method: 'removeConnection', scope, req })
      const r = refused<{ revoked: boolean }>('removeConnection')
      if (r) return r
      held.delete(req.accountId)
      return { ok: true, value: { revoked: true } }
    },
    async listConnections(scope) {
      calls.push({ method: 'listConnections', scope, req: null })
      return { ok: true, value: [...held.values()].map(v => ({ ...v, tools: [] })) }
    },
  }
  return { hub, calls, held }
}

/** A principal's member id. */
const mid = (p: Principal): string => ('memberId' in p ? p.memberId : '')
let inhouse: Principal
let admin: Principal
let member: Principal
beforeAll(async () => {
  const s = `ih-${Math.random().toString(36).slice(2, 8)}`
  const ih = await stores.members.resolveInhouse({ subject: s, email: `${s}@example.test`, requestId: reqId(), nowMs: T })
  inhouse = { kind: 'inhouse', memberId: ih.memberId, subject: ih.subject, grant: null, requestId: reqId(), expMs: 4_102_444_800_000 }
  const k = Math.random().toString(36).slice(2, 8)
  admin = personPrincipal(await person(stores, { email: `a-${k}@example.test`, subject: `a-${k}`, role: 'admin' }), 'admin')
  member = personPrincipal(await person(stores, { email: `m-${k}@example.test`, subject: `m-${k}`, role: 'member' }), 'member')
})

const call = (hub: ConnectionsGateway, p: Principal, init: { method: string; path: string; body?: unknown; params?: Record<string, string> }, envExtra: Record<string, unknown> = TEST_ENV) => {
  const { c } = ctx(stores, p, { ...init, nowMs: T })
  return { ...c, env: { HUB_CONNECT: hub, ...envExtra } } as unknown as Parameters<ReturnType<typeof registryHandlers>['prepareConnection']>[0]
}
const json = async (r: Response) => (await r.json()) as Record<string, any>
const linesFor = async (since: number, id: string) => (await linesSince(db, since)).filter(l => l.target_id === id).map(l => [l.action, l.actor_id, JSON.parse(l.args_json)])
const row = async (id: string) => db.prepare('SELECT * FROM tool_connections WHERE account_id = ?').bind(id).first<Record<string, unknown>>()

describe('a Member never prepares, edits or removes; an Admin does, as the Inhouse team (failure 1)', () => {
  const writes = [
    ['POST', '/api/tools/connections'], ['PUT', '/api/tools/connections/:id'], ['DELETE', '/api/tools/connections/:id'],
  ] as const
  it('the matrix refuses a Member first and lets an Admin through as the Inhouse team', () => {
    for (const [method, pattern] of writes) {
      const r = accessMatrix.find(x => x.method === method && x.pattern === pattern)!
      expect(checkAccess(member, r, undefined, T), `${method} ${pattern}`).toEqual({ refused: 'forbidden' })
      expect(checkAccess(admin, r, undefined, T), `${method} ${pattern}`).toEqual({ ok: true })
      expect(checkAccess(inhouse, r, undefined, T), `${method} ${pattern}`).toEqual({ ok: true })
    }
  })
  it('and each handler refuses a Member again: 403, no hub call, nothing written', async () => {
    const h = registryHandlers(ON)
    const f = fakeHub()
    const s = slug()
    f.held.set(`mcp:${s}`, view(s))
    const since = await lastLineId(db)
    for (const p of [member]) {
      const responses = [
        await h.prepareConnection(call(f.hub, p, { method: 'POST', path: '/api/tools/connections', body: prepareBody(slug()) })),
        await h.updateConnection(call(f.hub, p, { method: 'PUT', path: `/api/tools/connections/mcp:${s}`, params: { id: `mcp:${s}` }, body: { ifRev: 1, name: 'Mine now' } })),
        await h.removeConnection(call(f.hub, p, { method: 'DELETE', path: `/api/tools/connections/mcp:${s}`, params: { id: `mcp:${s}` } })),
      ]
      for (const r of responses) {
        expect(r.status).toBe(403)
        expect(await json(r)).toEqual({ error: { code: 'forbidden' } })
      }
    }
    expect(f.calls).toEqual([])
    expect(await linesSince(db, since)).toEqual([])
    expect(await row(`mcp:${s}`)).toBeNull()
  })
  it('an Admin prepares, renames and removes one: the hub is told an Admin acts, and each line names them', async () => {
    const h = registryHandlers(ON)
    const f = fakeHub()
    const s = slug()
    const id = `mcp:${s}`
    const since = await lastLineId(db)
    expect((await h.prepareConnection(call(f.hub, admin, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s) }))).status).toBe(201)
    expect((await h.updateConnection(call(f.hub, admin, { method: 'PUT', path: '', params: { id }, body: { ifRev: 1, name: 'Desk', settings: { region: 'eu' } } }))).status).toBe(200)
    expect((await h.removeConnection(call(f.hub, admin, { method: 'DELETE', path: '', params: { id } }))).status).toBe(200)
    const actor = { kind: 'admin', memberId: mid(admin) }
    expect(f.calls.map(c => [c.method, (c.req as { actor: unknown }).actor])).toEqual([
      ['prepareConnection', actor], ['getConnection', actor], ['updateConnection', actor], ['getConnection', actor], ['removeConnection', actor],
    ])
    expect((await linesFor(since, id)).map(([action, who]) => [action, who])).toEqual([
      ['connection.prepared', mid(admin)], ['connection.changed', mid(admin)], ['connection.removed', mid(admin)],
    ])
    expect(await row(id)).toMatchObject({ name: 'Desk', admin_may_sign_in: 0 })
  })
  it('a Member can\'t read one; an Admin reads it as the Inhouse team does', async () => {
    const h = registryHandlers(ON)
    const f = fakeHub()
    const s = slug()
    f.held.set(`mcp:${s}`, view(s))
    const r162 = accessMatrix.find(x => x.method === 'GET' && x.pattern === '/api/tools/connections/:id')!
    expect(checkAccess(member, r162, undefined, T)).toEqual({ refused: 'forbidden' })
    expect((await h.getConnection(call(f.hub, member, { method: 'GET', path: '', params: { id: `mcp:${s}` } }))).status).toBe(403)
    const read = await h.getConnection(call(f.hub, admin, { method: 'GET', path: '', params: { id: `mcp:${s}` } }))
    expect(read.status).toBe(200)
    expect(f.calls.map(c => [c.method, (c.req as { actor: unknown }).actor])).toEqual([['getConnection', { kind: 'admin', memberId: mid(admin) }]])
  })
})

describe('the build switch (failure 2)', () => {
  it('is on in the source since M4-J\'s switch PR: a product build prepares, whatever its env says', async () => {
    expect(CONNECTIONS_ON).toBe(true)
    expect(connectionsOn(compiledConnectionsBuild(), {})).toBe(true)
    expect(connectionsOn({ testBuild: false }, {})).toBe(true)
    expect(connectionsOn({ testBuild: false }, TEST_ENV)).toBe(true)
    const f = fakeHub()
    const ok = await registryHandlers({ testBuild: false }).prepareConnection(call(f.hub, inhouse, { method: 'POST', path: '/api/tools/connections', body: prepareBody(slug()) }, {}))
    expect(ok.status).toBe(201)
  })
  it('with the kill switch off, a product-shaped build refuses a prepare `connections_off` whatever its env says, before the body is read', async () => {
    expect(connectionsOn(OFF, TEST_ENV)).toBe(false)
    expect(connectionsOn(OFF, {})).toBe(false)
    expect(connectionsOn(ON, {})).toBe(false)
    expect(connectionsOn(ON, { INHOUSE_TEST_BUILD: 'true' })).toBe(false)
    expect(connectionsOn(ON, TEST_ENV)).toBe(true)
    const f = fakeHub()
    const since = await lastLineId(db)
    const s = slug()
    for (const [build, envExtra] of [[OFF, TEST_ENV], [OFF, {}], [ON, {}]] as const) {
      const r = await registryHandlers(build).prepareConnection(call(f.hub, inhouse, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s) }, envExtra))
      expect(r.status).toBe(403)
      expect(await json(r)).toEqual({ error: { code: 'forbidden', reason: 'connections_off' } })
      // A body that isn't JSON at all gets the same answer: the switch is checked first.
      const bad = await registryHandlers(build).prepareConnection(call(f.hub, inhouse, { method: 'POST', path: '/api/tools/connections', body: 'nope' }, envExtra))
      expect(await json(bad)).toEqual({ error: { code: 'forbidden', reason: 'connections_off' } })
    }
    expect(f.calls).toEqual([])
    expect(await linesSince(db, since)).toEqual([])
    expect(await row(`mcp:${s}`)).toBeNull()
    // The control: the test build, switched on, prepares.
    const ok = await registryHandlers(ON).prepareConnection(call(f.hub, inhouse, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s) }))
    expect(ok.status).toBe(201)
  })
})

describe('the routes (failure 3)', () => {
  it('161: the hub prepares (Inhouse actor, the binding as typed), then the copy and one line; 201 with the detail', async () => {
    const h = registryHandlers(ON)
    const f = fakeHub()
    const s = slug()
    const since = await lastLineId(db)
    const r = await h.prepareConnection(call(f.hub, inhouse, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s) }))
    expect(r.status).toBe(201)
    const body = await json(r)
    expect(ConnectionDetailSchema.parse(body)).toEqual({
      id: `mcp:${s}`, slug: s, name: 'Help desk', about: 'Tickets and replies', generation: 1, rev: 1, transport: 'https', path: 'none', connector: null,
      destinations: destinations(s), era: null, settings: {}, trusted: false, paused: false, state: 'needs_review', list: null,
    })
    expect(f.calls).toEqual([{
      method: 'prepareConnection', scope: { kind: 'server', job: 'tool_connections.prepare', requestId: expect.any(String) },
      req: { actor: { kind: 'inhouse', memberId: mid(inhouse) }, slug: s, binding: prepareBody(s).binding },
    }])
    expect(await linesFor(since, `mcp:${s}`)).toEqual([['connection.prepared', mid(inhouse), { accountId: `mcp:${s}`, transport: 'https', path: 'none', generation: 1 }]])
    expect(await row(`mcp:${s}`)).toMatchObject({ name: 'Help desk', about: 'Tickets and replies', admin_may_sign_in: 0, prepared_generation: 1, removed: null })

    // A retry (the hub answers its same record again): 201 again, no second line.
    const again = await h.prepareConnection(call(f.hub, inhouse, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s) }))
    expect(again.status).toBe(201)
    expect(await linesFor(since, `mcp:${s}`)).toHaveLength(1)
  })

  it('161: a body off the schema is 400 before the hub; a hub refusal is answered by its code alone, nothing written', async () => {
    const h = registryHandlers(ON)
    const since = await lastLineId(db)
    const f = fakeHub()
    for (const body of [{}, prepareBody('shopify'), prepareBody(slug(), { name: '<b>x</b>' }), { ...prepareBody(slug()), extra: 1 }]) {
      const r = await h.prepareConnection(call(f.hub, inhouse, { method: 'POST', path: '/api/tools/connections', body }))
      expect(r.status).toBe(400)
    }
    expect(f.calls).toEqual([])
    const cases: [string, string, number, Record<string, unknown>][] = [
      ['invalid_args', 'invalid arguments: slug_removed', 400, { code: 'invalid' }],
      ['invalid_args', 'invalid arguments: destination_private', 400, { code: 'invalid' }],
      ['not_built', 'not built yet: connector', 503, { code: 'unavailable', reason: 'not_built' }],
      ['connect_stale', 'stale: generation', 409, { code: 'conflict' }],
      ['upstream_unavailable', 'x', 503, { code: 'unavailable' }],
      ['internal', 'secret detail', 500, { code: 'unknown' }],
    ]
    for (const [code, message, status, error] of cases) {
      const s = slug()
      const r = await h.prepareConnection(call(fakeHub({ refuse: { prepareConnection: { code, message } } }).hub, inhouse, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s) }))
      expect(r.status, code).toBe(status)
      expect(await json(r), message).toEqual({ error })
      expect(await row(`mcp:${s}`)).toBeNull()
    }
    expect(await linesSince(db, since)).toEqual([])
  })

  it('162: the hub\'s word with the copy\'s text; the slug and an empty about line without a copy; 404 for nothing', async () => {
    const h = registryHandlers(ON)
    const f = fakeHub()
    const s = slug()
    await h.prepareConnection(call(f.hub, inhouse, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s) }))
    f.held.set(`mcp:${s}`, view(s, { state: 'live', policyRev: 3, trusted: true }))
    const read = await json(await h.getConnection(call(f.hub, inhouse, { method: 'GET', path: '', params: { id: `mcp:${s}` } })))
    expect(read).toMatchObject({ id: `mcp:${s}`, name: 'Help desk', about: 'Tickets and replies', state: 'live', rev: 3, trusted: true })
    const bare = slug()
    f.held.set(`mcp:${bare}`, view(bare))
    expect(await json(await h.getConnection(call(f.hub, inhouse, { method: 'GET', path: '', params: { id: `mcp:${bare}` } })))).toMatchObject({ name: bare, about: '' })
    for (const id of ['mcp:nobodyhere', 'slack:workspace', 'mcp:Bad', 'mcp:shopify:x']) {
      const r = await h.getConnection(call(f.hub, inhouse, { method: 'GET', path: '', params: { id } }))
      expect(r.status, id).toBe(404)
    }
  })

  it('163: the text in D1, the settings through the hub at `ifRev`; one line naming what changed; a stale ifRev changes nothing', async () => {
    const h = registryHandlers(ON)
    const f = fakeHub()
    const s = slug()
    const id = `mcp:${s}`
    await h.prepareConnection(call(f.hub, inhouse, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s) }))
    const since = await lastLineId(db)
    const put = (body: unknown) => h.updateConnection(call(f.hub, inhouse, { method: 'PUT', path: '', params: { id }, body }))

    // The name alone: checked against the hub's revision, the hub isn't asked to change anything.
    const named = await put({ ifRev: 1, name: 'Desk' })
    expect(named.status).toBe(200)
    expect(await json(named)).toMatchObject({ name: 'Desk', about: 'Tickets and replies', rev: 1 })
    expect(f.calls.filter(c => c.method === 'updateConnection')).toEqual([])
    // The settings: through the hub, which bumps the revision.
    const right = await put({ ifRev: 1, settings: { region: 'eu' }, about: 'Tickets and replies' })
    expect(await json(right)).toMatchObject({ settings: { region: 'eu' }, rev: 2 })
    expect(f.calls.filter(c => c.method === 'updateConnection').map(c => c.req)).toEqual([
      { actor: { kind: 'inhouse', memberId: mid(inhouse) }, accountId: id, ifRev: 1, settings: { region: 'eu' } },
    ])
    // Nothing that differs: no line.
    expect((await put({ ifRev: 2, name: 'Desk' })).status).toBe(200)
    // A stale ifRev: 409 with the current connection, nothing changed.
    const stale = await put({ ifRev: 1, name: 'Late' })
    expect(stale.status).toBe(409)
    expect((await json(stale)).error).toMatchObject({ code: 'conflict', current: { name: 'Desk', rev: 2 } })
    expect(await linesFor(since, id)).toEqual([
      ['connection.changed', mid(inhouse), { accountId: id, changed: ['name'] }],
      ['connection.changed', mid(inhouse), { accountId: id, changed: ['settings'] }],
    ])
    expect(await row(id)).toMatchObject({ name: 'Desk', about: 'Tickets and replies', admin_may_sign_in: 0, policy_rev: 2 })
    // An empty or unknown body, or a connection nobody has.
    expect((await put({})).status).toBe(400)
    expect((await put({ ifRev: 2, trusted: true })).status).toBe(400)
    expect((await h.updateConnection(call(f.hub, inhouse, { method: 'PUT', path: '', params: { id: 'mcp:nobodyhere' }, body: { ifRev: 1, name: 'x' } }))).status).toBe(404)
  })

  it('163: the hub refusing a stale revision between the read and the change answers 409, nothing written', async () => {
    const h = registryHandlers(ON)
    const f = fakeHub()
    const s = slug()
    await h.prepareConnection(call(f.hub, inhouse, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s) }))
    const since = await lastLineId(db)
    const racing: ConnectionsGateway = { ...f.hub, updateConnection: async () => ({ ok: false, error: { code: 'connect_stale', message: 'stale: ifRev' } }) }
    const r = await h.updateConnection(call(racing, inhouse, { method: 'PUT', path: '', params: { id: `mcp:${s}` }, body: { ifRev: 1, settings: { region: 'eu' }, name: 'Lost' } }))
    expect(r.status).toBe(409)
    expect(await linesSince(db, since)).toEqual([])
    expect(await row(`mcp:${s}`)).toMatchObject({ name: 'Help desk' })
  })

  it('171: the hub removes it, the copy keeps a tombstone and one line; then 404; nothing held anywhere is 404 with nothing written', async () => {
    const h = registryHandlers(ON)
    const f = fakeHub()
    const s = slug()
    const id = `mcp:${s}`
    await h.prepareConnection(call(f.hub, inhouse, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s) }))
    const since = await lastLineId(db)
    const del = () => h.removeConnection(call(f.hub, inhouse, { method: 'DELETE', path: '', params: { id } }))
    const r = await del()
    expect(r.status).toBe(200)
    expect(await json(r)).toEqual({ revoked: true })
    expect(await row(id)).toMatchObject({ removed: 'removed', removed_at_ms: T })
    expect(await linesFor(since, id)).toEqual([['connection.removed', mid(inhouse), { accountId: id, revoked: true }]])
    expect((await del()).status).toBe(404)
    expect((await h.getConnection(call(f.hub, inhouse, { method: 'GET', path: '', params: { id } }))).status).toBe(404)
    // A connection the hub and the copy never held: the hub's remove still runs (a lost record's index entry goes), 404.
    const before = f.calls.length
    const none = await h.removeConnection(call(f.hub, inhouse, { method: 'DELETE', path: '', params: { id: 'mcp:nobodyhere' } }))
    expect(none.status).toBe(404)
    expect(f.calls.slice(before).map(c => c.method)).toEqual(['getConnection', 'removeConnection'])
    expect(await linesFor(since, 'mcp:nobodyhere')).toEqual([])
    expect(await linesFor(since, id)).toHaveLength(1)
  })

  it('171: a remove whose copy write failed is finished by a retry (the hub no longer holds it, the copy does)', async () => {
    const h = registryHandlers(ON)
    const f = fakeHub()
    const s = slug()
    const id = `mcp:${s}`
    await h.prepareConnection(call(f.hub, inhouse, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s) }))
    // The hub removed it; the copy's write never landed.
    f.held.delete(id)
    const since = await lastLineId(db)
    const r = await h.removeConnection(call(f.hub, inhouse, { method: 'DELETE', path: '', params: { id } }))
    expect(r.status).toBe(200)
    expect(await row(id)).toMatchObject({ removed: 'removed' })
    expect(await linesFor(since, id)).toHaveLength(1)
  })
})

describe('the routes stamp their rows with the clock after the hub answered (#788)', () => {
  it('route 161\'s row: its synced_at_ms is the time the hub answered, not the request\'s start', async () => {
    const s = slug()
    const f = fakeHub()
    const prepare = f.hub.prepareConnection.bind(f.hub)
    let answeredAt = 0
    f.hub.prepareConnection = async (scope, req) => {
      const r = await prepare(scope, req)
      answeredAt = T + 60_000
      vi.spyOn(Date, 'now').mockReturnValue(answeredAt)
      return r
    }
    try {
      const r = await registryHandlers(ON).prepareConnection(call(f.hub, inhouse, { method: 'POST', path: '/api/tools/connections', body: prepareBody(s) }))
      expect(r.status).toBe(201)
    } finally {
      vi.restoreAllMocks()
    }
    expect(await row(`mcp:${s}`)).toMatchObject({ synced_at_ms: answeredAt })
  })
})

