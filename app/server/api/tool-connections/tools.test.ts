// Routes 168 and 169, on the real migrations, with a fake ConnectGateway. Every expected value is
// written by hand. Ways they can fail, written down first:
//  1. a Member confirms a connection's tools (the matrix refuses first; the handler again, before the hub is asked), or
//     can't read them as themselves (the Permissions tab), or an Admin can't do both;
//  2. the answer isn't the hub's stored snapshot as the contract shapes it (a field dropped, renamed or added);
//  3. a confirm the hub refused writes a line, or one it took writes none, or the wrong counts;
//  4. a hub refusal leaks its message, or reads as success.
import { env } from 'cloudflare:workers'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { ApplyDefaultsRequest, ConfirmToolsRequest, ConnectGateway, ConnectionTools, HubResult } from '../../../hub/index/contract.ts'
import { accessMatrix } from '../../access-matrix.ts'
import { checkAccess } from '../../auth/matrix.ts'
import type { Principal } from '../../auth/principal.ts'
import { openStores } from '../../db/stores.ts'
import { ctx, lastLineId, linesSince, person, personPrincipal } from '../../db/test-support.ts'
import { ConnectionToolsAnswerSchema } from '../../../shared/contract/connections.ts'
import { CONFIRM_TOOLS_MAX_BODY_BYTES, confirmConnectionTools, listConnectionTools } from './tools.ts'
import { MAX_BODY_BYTES } from '../../db/handler-kit.ts'
import { CONNECTION_TOOLS_MAX } from '../../../shared/contract/connection-limits.ts'

const db = env.DB
const stores = openStores(env)
const T = 1_800_000_000_000
const H1 = 'a'.repeat(64)
const H2 = 'b'.repeat(64)

type Gateway = Pick<ConnectGateway, 'listConnectionTools' | 'confirmConnectionTools' | 'applyConnectionDefaults'> & Partial<Pick<ConnectGateway, 'listConnections'>>
afterEach(() => vi.restoreAllMocks())
const snapshot: ConnectionTools = {
  generation: 2, policyRev: 5, list: { fetchedAtMs: T - 1000, ttlMs: 60_000, complete: true }, manifest: false,
  tools: [
    { name: 'notes_read', hubName: 'helpdesk_notes_read', title: null, description: 'Read one note by id.', inputSchema: { type: 'object', properties: { id: { type: 'string' } } }, defHash: H1, mode: 'read', confirmedHash: H1, hidden: null, readOnlyHint: true, class: 'read', start: 'read', rejectedWhy: null, added: false },
    { name: 'notes_write', hubName: 'helpdesk_notes_write', title: 'Write', description: 'Add a note.', inputSchema: { type: 'object' }, defHash: H2, mode: 'new', confirmedHash: null, hidden: null, readOnlyHint: null, class: 'write', start: 'off', rejectedWhy: null, added: false },
  ],
  notStored: 0,
}

function fakeHub(init: { tools?: HubResult<ConnectionTools>; confirm?: HubResult<{ policyRev: number }> } = {}) {
  const calls: { method: string; req: unknown }[] = []
  const hub: Gateway = {
    async listConnectionTools(_scope, req) {
      calls.push({ method: 'listConnectionTools', req })
      return init.tools ?? { ok: true, value: snapshot }
    },
    // Route 169's refresh reads the hub's list; this hub names none, so the refresh writes nothing.
    async listConnections() {
      calls.push({ method: 'listConnections', req: null })
      return { ok: true, value: [] }
    },
    async confirmConnectionTools(_scope, req: ConfirmToolsRequest) {
      calls.push({ method: 'confirmConnectionTools', req })
      return init.confirm ?? { ok: true, value: { policyRev: req.ifRev + 1 } }
    },
    async applyConnectionDefaults(_scope, req: ApplyDefaultsRequest) {
      calls.push({ method: 'applyConnectionDefaults', req })
      return init.confirm && !init.confirm.ok ? init.confirm : { ok: true, value: { policyRev: req.ifRev + 1, read: 1, ask: 0, off: 1 } }
    },
  }
  return { hub, calls }
}

let firstAdmin: Principal
let admin: Principal
let member: Principal
beforeAll(async () => {
  const s = `ih-${Math.random().toString(36).slice(2, 8)}`
  firstAdmin = personPrincipal(await person(stores, { email: `${s}@example.test`, subject: s, role: 'admin' }), 'admin')
  const k = Math.random().toString(36).slice(2, 8)
  admin = personPrincipal(await person(stores, { email: `a-${k}@example.test`, subject: `a-${k}`, role: 'admin' }), 'admin')
  member = personPrincipal(await person(stores, { email: `m-${k}@example.test`, subject: `m-${k}`, role: 'member' }), 'member')
})

const call = (hub: Gateway, p: Principal, init: { method: string; body?: unknown; id?: string; query?: string }) => {
  const { c } = ctx(stores, p, { method: init.method, path: init.query ?? '', params: { id: init.id ?? 'mcp:helpdesk' }, ...(init.body !== undefined ? { body: init.body } : {}), nowMs: T })
  return { ...c, env: { HUB_CONNECT: hub } } as unknown as Parameters<typeof confirmConnectionTools>[0]
}
const json = async (r: Response) => (await r.json()) as Record<string, any>
const body = (over: Record<string, unknown> = {}) => ({ generation: 2, ifRev: 5, tools: [{ name: 'notes_write', defHash: H2, mode: 'write' }, { name: 'notes_read', defHash: H1, mode: 'off' }], ...over })

describe('who may read and confirm (failure 1)', () => {
  it('the matrix: 168 for a Member and every Admin, 169 for every Admin and never a Member', () => {
    const list = accessMatrix.find(x => x.method === 'GET' && x.pattern === '/api/tools/connections/:id/tools')!
    const confirm = accessMatrix.find(x => x.method === 'PUT' && x.pattern === '/api/tools/connections/:id/tools')!
    expect(checkAccess(member, list, undefined, T)).toEqual({ ok: true })
    expect(checkAccess(admin, list, undefined, T)).toEqual({ ok: true })
    expect(checkAccess(firstAdmin, list, undefined, T)).toEqual({ ok: true })
    expect(checkAccess(member, confirm, undefined, T)).toEqual({ refused: 'forbidden' })
    expect(checkAccess(admin, confirm, undefined, T)).toEqual({ ok: true })
    expect(checkAccess(firstAdmin, confirm, undefined, T)).toEqual({ ok: true })
  })

  it('the confirm refuses a Member again before the hub is asked; a Member reads as themselves; an Admin reads and confirms as an Admin', async () => {
    const f = fakeHub()
    expect((await confirmConnectionTools(call(f.hub, member, { method: 'PUT', body: body() }))).status).toBe(403)
    expect(f.calls).toEqual([])
    expect((await listConnectionTools(call(f.hub, member, { method: 'GET' }))).status).toBe(200)
    expect(f.calls.map(c => [c.method, (c.req as { actor: unknown }).actor])).toEqual([['listConnectionTools', { memberId: 'memberId' in member ? member.memberId : '' }]])
    f.calls.length = 0
    expect((await listConnectionTools(call(f.hub, admin, { method: 'GET' }))).status).toBe(200)
    expect((await confirmConnectionTools(call(f.hub, admin, { method: 'PUT', body: body() }))).status).toBe(200)
    const actor = { memberId: 'memberId' in admin ? admin.memberId : '' }
    expect(f.calls.filter(c => c.req !== null).map(c => [c.method, (c.req as { actor: unknown }).actor])).toEqual([['listConnectionTools', actor], ['confirmConnectionTools', actor]])
  })

  it('an id that names no connection is 404 and asks nothing', async () => {
    const f = fakeHub()
    expect((await listConnectionTools(call(f.hub, firstAdmin, { method: 'GET', id: 'helpdesk' }))).status).toBe(404)
    expect((await confirmConnectionTools(call(f.hub, firstAdmin, { method: 'PUT', id: 'mcp:', body: body() }))).status).toBe(404)
    expect(f.calls).toEqual([])
  })
})

describe('route 168 answers the hub\'s stored snapshot (failure 2)', () => {
  it('every field, in the API\'s shape (rev is the policy revision, the fetch time an instant)', async () => {
    const r = await listConnectionTools(call(fakeHub().hub, firstAdmin, { method: 'GET' }))
    expect(r.status).toBe(200)
    const got = await json(r)
    expect(ConnectionToolsAnswerSchema.strict().safeParse(got).success).toBe(true)
    expect(got).toEqual({
      generation: 2, rev: 5, list: { fetchedAt: { iso: new Date(T - 1000).toISOString(), ms: T - 1000 }, ttlMs: 60_000, complete: true },
      manifest: false, tools: snapshot.tools, notStored: 0,
    })
  })

  it('a tool the hub left out carries why, and the tools past what a connection holds are counted', async () => {
    const out = { ...snapshot.tools[1]!, name: 'notes_bulk', hubName: 'helpdesk_notes_bulk', title: null, description: '', inputSchema: {}, hidden: 'rejected' as const, start: null, rejectedWhy: 'schema_too_wide' as const }
    const tools: ConnectionTools = { ...snapshot, tools: [...snapshot.tools, out], notStored: 47 }
    const got = await json(await listConnectionTools(call(fakeHub({ tools: { ok: true, value: tools } }).hub, firstAdmin, { method: 'GET' })))
    expect(got.tools.map((t: { name: string; rejectedWhy: string | null }) => [t.name, t.rejectedWhy])).toEqual([['notes_read', null], ['notes_write', null], ['notes_bulk', 'schema_too_wide']])
    expect(got.notStored).toBe(47)
  })

  it('a tool the hub added after connect says so: Needs approval by no admin\'s word yet', async () => {
    const later = { ...snapshot.tools[1]!, name: 'notes_later', hubName: 'helpdesk_notes_later', mode: 'ask' as const, confirmedHash: H2, start: 'ask' as const, added: true }
    const got = await json(await listConnectionTools(call(fakeHub({ tools: { ok: true, value: { ...snapshot, tools: [...snapshot.tools, later] } } }).hub, firstAdmin, { method: 'GET' })))
    expect(got.tools.map((t: { name: string; mode: string; added: boolean }) => [t.name, t.mode, t.added])).toEqual([['notes_read', 'read', false], ['notes_write', 'new', false], ['notes_later', 'ask', true]])
  })
})

describe('route 169 confirms through the hub, then one line (failure 3)', () => {
  it('the hub gets the tools by name, hash and generation with ifRev; one line, counts by mode; the answer is the new rev', async () => {
    const f = fakeHub()
    const since = await lastLineId(db)
    const r = await confirmConnectionTools(call(f.hub, firstAdmin, { method: 'PUT', body: body() }))
    expect(r.status).toBe(200)
    expect(await json(r)).toEqual({ rev: 6 })
    expect(f.calls).toEqual([
      { method: 'confirmConnectionTools', req: { actor: { memberId: 'memberId' in firstAdmin ? firstAdmin.memberId : '' }, accountId: 'mcp:helpdesk', ...body() } },
      { method: 'listConnections', req: null },
    ])
    const lines = (await linesSince(db, since)).filter(l => l.target_id === 'mcp:helpdesk')
    expect(lines.map(l => [l.action, JSON.parse(l.args_json)])).toEqual([
      ['connection.tools_confirmed', { accountId: 'mcp:helpdesk', generation: 2, policyRev: 6, read: 0, write: 1, ask: 0, off: 1 }],
    ])
  })

  it('on connect, `defaults` asks the hub to apply them to the tools the page saw; the line counts what the hub set', async () => {
    const f = fakeHub()
    const since = await lastLineId(db)
    const defaults = [{ name: 'notes_read', defHash: H1 }, { name: 'notes_write', defHash: H2 }]
    const r = await confirmConnectionTools(call(f.hub, firstAdmin, { method: 'PUT', body: { generation: 2, ifRev: 5, defaults } }))
    expect(r.status).toBe(200)
    expect(await json(r)).toEqual({ rev: 6 })
    expect(f.calls[0]).toEqual({ method: 'applyConnectionDefaults', req: { actor: { memberId: 'memberId' in firstAdmin ? firstAdmin.memberId : '' }, accountId: 'mcp:helpdesk', generation: 2, ifRev: 5, tools: defaults } })
    expect((await linesSince(db, since)).filter(l => l.target_id === 'mcp:helpdesk').map(l => [l.action, JSON.parse(l.args_json)])).toEqual([
      ['connection.tools_confirmed', { accountId: 'mcp:helpdesk', generation: 2, policyRev: 6, read: 1, write: 0, ask: 0, off: 1 }],
    ])
    // A mode in a defaults body, or both lists at once, is not one of the two shapes.
    for (const b of [{ generation: 2, ifRev: 5, defaults: [{ ...defaults[0], mode: 'read' }] }, { ...body(), defaults }, { generation: 2, ifRev: 5, defaults: [] }]) {
      expect((await confirmConnectionTools(call(f.hub, firstAdmin, { method: 'PUT', body: b }))).status).toBe(400)
    }
    expect(f.calls.filter(c => c.method === 'applyConnectionDefaults')).toHaveLength(1)
  })

  it('a hub without a list (the refresh can\'t read it): the confirm still answers its rev and its line, and the refresh is logged', async () => {
    const f = fakeHub()
    const { listConnections: _l, ...hub } = f.hub
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const since = await lastLineId(db)
    const r = await confirmConnectionTools(call(hub, firstAdmin, { method: 'PUT', body: body() }))
    expect(r.status).toBe(200)
    expect(await json(r)).toEqual({ rev: 6 })
    expect((await linesSince(db, since)).filter(l => l.target_id === 'mcp:helpdesk').map(l => l.action)).toEqual(['connection.tools_confirmed'])
    expect(logged.mock.calls.map(x => x[0]).filter(e => e.event === 'tool_connection_refresh_failed')).toMatchObject([{ job: 'tool_connections.confirm', accountId: 'mcp:helpdesk', code: 'upstream_unavailable' }])
  })

  // A big vendor (Gorgias lists 250 tools) sends every tool on connect: the body is far past the usual 16 KiB. The
  // largest body the schema takes (500 tools, 128-character names, `write`) still fits under the route's own cap.
  it('a confirm naming every tool of a big connection reaches the hub, in both shapes, up to the largest the schema takes', async () => {
    const gorgias = Array.from({ length: 250 }, (_, i) => ({ name: `gorgias_list_ticket_messages_${i}`, defHash: H1 }))
    const longest = Array.from({ length: CONNECTION_TOOLS_MAX }, (_, i) => ({ name: `${String(i).padStart(3, '0')}${'n'.repeat(125)}`, defHash: H2, mode: 'write' as const }))
    const bodies = [
      { generation: 2, ifRev: 999_999_998, defaults: gorgias },
      { generation: 2, ifRev: 999_999_998, tools: gorgias.map(t => ({ ...t, mode: 'ask' as const })) },
      { generation: 999_999_999, ifRev: 999_999_998, tools: longest },
    ]
    expect(new TextEncoder().encode(JSON.stringify(bodies[0])).byteLength).toBeGreaterThan(MAX_BODY_BYTES)
    expect(new TextEncoder().encode(JSON.stringify(bodies[2])).byteLength).toBeLessThanOrEqual(CONFIRM_TOOLS_MAX_BODY_BYTES)
    for (const b of bodies) {
      const f = fakeHub()
      const r = await confirmConnectionTools(call(f.hub, firstAdmin, { method: 'PUT', body: b }))
      expect(r.status).toBe(200)
      expect(f.calls[0]?.method).toBe('defaults' in b ? 'applyConnectionDefaults' : 'confirmConnectionTools')
    }
  })

  it('a malformed body is 400 and asks nothing (a tool twice, a bad hash, a `new` mode)', async () => {
    const f = fakeHub()
    for (const b of [
      body({ tools: [{ name: 'a', defHash: H1, mode: 'read' }, { name: 'a', defHash: H1, mode: 'off' }] }),
      body({ tools: [{ name: 'a', defHash: 'xyz', mode: 'read' }] }),
      body({ tools: [{ name: 'a', defHash: H1, mode: 'new' }] }),
      body({ tools: [] }),
    ]) expect((await confirmConnectionTools(call(f.hub, firstAdmin, { method: 'PUT', body: b }))).status).toBe(400)
    expect(f.calls).toEqual([])
  })
})

describe('a hub refusal (failure 3 and 4)', () => {
  it.each([
    ['connect_stale', 409, 'conflict'],
    ['invalid_args', 400, 'invalid'],
    ['unknown_tool', 404, 'not_found'],
    ['upstream_unavailable', 503, 'unavailable'],
    ['internal', 500, 'unknown'],
  ] as const)('%s: %i, no message echoed, no line', async (code, status, apiCode) => {
    const refusal = { ok: false as const, error: { code, message: 'secret upstream text sk_test_canary' } }
    const f = fakeHub({ tools: refusal, confirm: refusal })
    const since = await lastLineId(db)
    for (const r of [await listConnectionTools(call(f.hub, firstAdmin, { method: 'GET' })), await confirmConnectionTools(call(f.hub, firstAdmin, { method: 'PUT', body: body() }))]) {
      expect(r.status).toBe(status)
      const text = await r.text()
      expect(JSON.parse(text)).toMatchObject({ error: { code: apiCode } })
      expect(text).not.toContain('sk_test_canary')
    }
    expect((await linesSince(db, since)).filter(l => l.target_id === 'mcp:helpdesk')).toEqual([])
  })

  it('a snapshot never listed whole whose list failed: 168 answers its listed reason, and an unlisted one is unknown', async () => {
    const reasonOf = async (message: string) => {
      const r = await listConnectionTools(call(fakeHub({ tools: { ok: false, error: { code: 'connect_refused', message } } }).hub, firstAdmin, { method: 'GET' }))
      return [r.status, await r.json()]
    }
    expect(await reasonOf('connect refused by the provider: list_unreadable')).toEqual([400, { error: { code: 'invalid', reason: 'list_unreadable' } }])
    expect(await reasonOf('connect refused by the provider: sk_test_canary')).toEqual([500, { error: { code: 'unknown' } }])
  })
})

describe('route 168 read as stored, brief, or one tool', () => {
  const asked = (f: ReturnType<typeof fakeHub>) => f.calls.map(c => { const { actor: _actor, ...rest } = c.req as Record<string, unknown>; return rest })

  it('`stored` asks the hub for the stored snapshot and answers its `stale`; without it neither is there', async () => {
    const f = fakeHub({ tools: { ok: true, value: { ...snapshot, stale: true } } })
    const r = await listConnectionTools(call(f.hub, member, { method: 'GET', query: '?stored=1' }))
    expect(r.status).toBe(200)
    expect((await json(r)).stale).toBe(true)
    expect(asked(f)).toEqual([{ accountId: 'mcp:helpdesk', stored: true }])
    const plain = fakeHub()
    expect(await json(await listConnectionTools(call(plain.hub, member, { method: 'GET' })))).not.toHaveProperty('stale')
    expect(asked(plain)).toEqual([{ accountId: 'mcp:helpdesk' }])
  })

  it('`brief` leaves every input schema out and nothing else; the plain answer keeps them', async () => {
    const whole = await json(await listConnectionTools(call(fakeHub().hub, member, { method: 'GET' })))
    const brief = await json(await listConnectionTools(call(fakeHub().hub, member, { method: 'GET', query: '?brief=1' })))
    expect(brief.tools.every((t: object) => !('inputSchema' in t))).toBe(true)
    expect(brief).toEqual({ ...whole, tools: whole.tools.map(({ inputSchema: _schema, ...t }: { inputSchema: unknown }) => t) })
    expect(ConnectionToolsAnswerSchema.safeParse(brief).success).toBe(true)
  })

  it('`tool` asks the hub for that one tool, whole', async () => {
    const f = fakeHub({ tools: { ok: true, value: { ...snapshot, tools: [snapshot.tools[0]!], stale: false } } })
    const r = await json(await listConnectionTools(call(f.hub, member, { method: 'GET', query: '?stored=1&tool=notes_read' })))
    expect(asked(f)).toEqual([{ accountId: 'mcp:helpdesk', stored: true, tool: 'notes_read' }])
    expect(r.tools).toHaveLength(1)
    expect(r.tools[0].inputSchema).toEqual(snapshot.tools[0]!.inputSchema)
  })

  it('a query it does not know, or a value it does not take, is refused before the hub is asked', async () => {
    const f = fakeHub()
    for (const query of ['?stored=0', '?brief=true', '?tool=', '?tool=bad%20name', '?fresh=1', '?stored=1&other=1']) {
      expect((await listConnectionTools(call(f.hub, member, { method: 'GET', query }))).status, query).toBe(400)
    }
    expect(f.calls).toEqual([])
  })
})
