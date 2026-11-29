// Stage 1 M4-P2 (N50): the connector kit's worked example, connected through the product's own routes on the test build (CI's
// `test-build`, no container): a REST API with no MCP address becomes a tool from a built connector's id alone: prepare
// (161), the key (166), the check (167), the tools and their confirm (168, 169), then a read through the egress `/hub/`
// handler (the test-fakes hook's `hub` op runs it with a run's grant), the real Worker, the test hub's real ReadGateway,
// SignIn objects, loader and connector code, and M4-F's REST fixture. The fixture's own request log (the hook's `state`) is
// what reached the "service". Each test prepares and removes its own `mcp:<unique>` connection. It would fail if:
//  - a tool the connector's code doesn't mark `read` could be confirmed `read`, or an unconfirmed or write tool were listed
//    or ran from `/hub/` (the fixture would see a request, or a note);
//  - a confirmed read tool didn't read in chat, or its answer weren't framed as outside data;
//  - a wrong key were saved, or the check asked the service nothing;
//  - the key were in any answer, audit line, copy row, Worker log or fixture state.
// The REST fixture's log and notes are shared with mcp-writes.spec.ts (which writes a note through the same fixture, in a file
// that runs beside this one), so each claim below is about this test's own request (a marker, a path only it asks), never a
// count of everything the fixture saw. A key the service revokes is proven in workerd (connector-kit/tests/example.workers.test.ts):
// a hook can revoke the fixture's key, but only a global reset brings it back, and the other file's write still needs it.
import type { APIRequestContext } from '@playwright/test'
import { expect, test } from '@playwright/test'
import { actor, call, expectError } from './kit.ts'
import type { Reply } from './kit.ts'
import { auditAfter, auditMax, readSql } from './db.ts'
import { fakeState, hook, logMark, workerLogs } from './fakes-kit.ts'

const inhouse = actor('inhouse')

test.describe.configure({ mode: 'serial' })

const unique = () => `kit${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`
/** The fixture's invented key and the connector's id, written out here (test/upstreams/rest/server.ts, connector-kit/example/entry.ts): the spec doesn't import the code it checks. */
const REST_KEY = 'test-only-rest-key-5c9d'
const CONNECTOR = 'fixture-rest'
const WRONG = `CANARY-wrong-key-${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`

const answers: string[] = []
const made: string[] = []
let auditMark = 0
let logsMark: { product: number; hub: number } = { product: 0, hub: 0 }
const noted = (r: Reply): Reply => {
  answers.push(`${r.status}\n${JSON.stringify(r.headers)}\n${r.text}`)
  return r
}

type RestState = { requests: { method: string; path: string; query: string; credential: boolean; status: number }[]; notes: { order: string; text: string }[] }
const rest = async (request: APIRequestContext): Promise<RestState> => ((await fakeState(request)) as unknown as { fixtures: { rest: RestState } }).fixtures.rest
type Tool = { name: string; defHash: string; mode: string; readOnlyHint: boolean | null }

async function prepare(request: APIRequestContext, slug: string) {
  const r = noted(await call(request, inhouse, 'POST', '/api/tools/connections', { json: {
    slug, name: 'Back office', about: 'Orders', adminMaySignIn: false,
    binding: { transport: 'connector', connector: CONNECTOR, settings: {} },
  } }))
  expect(r.status, r.text).toBe(201)
  made.push(`mcp:${slug}`)
  return r.json as Record<string, any>
}
const remove = async (request: APIRequestContext, id: string) => {
  const r = await call(request, inhouse, 'DELETE', `/api/tools/connections/${id}`)
  expect([200, 404], r.text).toContain(r.status)
}
const giveKey = async (request: APIRequestContext, id: string, key: string) => noted(await call(request, inhouse, 'PUT', `/api/tools/connections/${id}/credential`, { json: { kind: 'key', key } }))
const detail = async (request: APIRequestContext, id: string) => {
  const r = noted(await call(request, inhouse, 'GET', `/api/tools/connections/${id}`))
  expect(r.status, r.text).toBe(200)
  return r.json as { generation: number; rev: number; state: string; transport: string; connector: string | null; destinations: unknown }
}
const snapshot = async (request: APIRequestContext, id: string) => {
  const r = noted(await call(request, inhouse, 'GET', `/api/tools/connections/${id}/tools`))
  expect(r.status, r.text).toBe(200)
  return r.json as { generation: number; rev: number; tools: Tool[] }
}
const confirm = async (request: APIRequestContext, id: string, modes: Record<string, 'read' | 'write' | 'off'>) => {
  const s = await snapshot(request, id)
  return noted(await call(request, inhouse, 'PUT', `/api/tools/connections/${id}/tools`, { json: {
    generation: s.generation, ifRev: s.rev, tools: Object.entries(modes).map(([name, mode]) => ({ name, defHash: s.tools.find(t => t.name === name)!.defHash, mode })),
  } }))
}
const hub = async (request: APIRequestContext, op: { method: 'listTools' | 'callTool'; name?: string; args?: Record<string, unknown> }) => {
  const r = await hook(request, { op: 'hub', ...op })
  expect(r.status, r.text).toBe(200)
  return r.json as { ok: boolean; value?: any; error?: { code: string; message: string }; refusedBy?: string; text?: string }
}

test.beforeAll(async ({ request }) => {
  auditMark = auditMax()
  logsMark = await logMark(request)
})

test('a built connector becomes a connected tool from its id alone: prepare, a wrong key refused, the key, the check, the tools, and the floor at the confirm', async ({ request }) => {
  const slug = unique()
  const id = `mcp:${slug}`
  const prepared = await prepare(request, slug)
  try {
    expect(prepared).toMatchObject({ id, transport: 'connector', connector: CONNECTOR, destinations: null, state: 'waiting_key', generation: 1 })
    // A connector this deployment doesn't carry is `not_built`, nothing recorded.
    const other = noted(await call(request, inhouse, 'POST', '/api/tools/connections', { json: { slug: unique(), name: 'X', about: 'Y', adminMaySignIn: false, binding: { transport: 'connector', connector: 'no-such-connector', settings: {} } } }))
    expectError(other, 503, 'unavailable', 'not_built')

    // A wrong key: the connector's own check() asked the service and was refused; nothing saved; the control is the right key.
    const refusedByService = async () => (await rest(request)).requests.filter(r => r.path === '/api/v1/me' && r.credential && r.status === 401).length
    const before = await refusedByService()
    expectError(await giveKey(request, id, WRONG), 400, 'invalid', 'credential_rejected')
    expect(await detail(request, id)).toMatchObject({ state: 'waiting_key', generation: 1 })
    // The check asked the service once, with a key, and was refused (no other spec sends it a wrong key).
    expect(await refusedByService()).toBe(before + 1)
    const given = await giveKey(request, id, REST_KEY)
    expect(given.status, given.text).toBe(204)
    expect(await detail(request, id)).toMatchObject({ state: 'needs_review', generation: 2 })

    // The tools are the connector's code, each with its mark as the read-only hint; none is confirmed.
    const s = await snapshot(request, id)
    expect(s.tools.map(t => [t.name, t.mode, t.readOnlyHint])).toEqual([['orders_find', 'new', true], ['order_fetch', 'new', true], ['order_note_add', 'new', false]])
    // The floor: a tool the code marks `write` can't be confirmed `read`; the refusal changes nothing.
    expectError(await confirm(request, id, { order_note_add: 'read' }), 400, 'invalid')
    expect((await snapshot(request, id)).tools.map(t => t.mode)).toEqual(['new', 'new', 'new'])
    // The control: the read-marked tool confirms as a read, the write-marked one as a write, and the connection is live.
    const ok = await confirm(request, id, { orders_find: 'read', order_note_add: 'write' })
    expect(ok.status, ok.text).toBe(200)
    expect(await detail(request, id)).toMatchObject({ state: 'live' })
    // The check (route 167) runs the connector's own check() with the key held.
    const checked = noted(await call(request, inhouse, 'POST', `/api/tools/connections/${id}/check`))
    expect(checked.status, checked.text).toBe(200)
    expect(checked.json).toEqual({ listed: 3 })
  } finally {
    await remove(request, id)
  }
})

test('a marked read tool reads in chat, framed as outside data; an unconfirmed tool and a write are neither listed nor run, and nothing reaches the service', async ({ request }) => {
  const slug = unique()
  const id = `mcp:${slug}`
  await prepare(request, slug)
  try {
    expect((await giveKey(request, id, REST_KEY)).status).toBe(204)
    expect((await confirm(request, id, { orders_find: 'read', order_note_add: 'write' })).status).toBe(200)
    const mine = ((await hub(request, { method: 'listTools' })).value as { name: string; source?: string; trust?: string }[]).filter(t => t.name.startsWith(`${slug}_`))
    expect(mine.map(t => [t.name, t.source, t.trust])).toEqual([[`${slug}_orders_find`, id, 'untrusted']])

    // Refused before anything is sent: the unconfirmed read tool and the write (listing is the guard; the fixture is the witness).
    // Only this test asks for `o-1042` by id, and only it writes this marker.
    const marker = `marker-${slug}`
    const byId = async () => (await rest(request)).requests.filter(r => r.path === '/api/v1/orders/o-1042').length
    const before = await byId()
    for (const name of [`${slug}_order_fetch`, `${slug}_order_note_add`]) {
      expect(await hub(request, { method: 'callTool', name, args: { id: 'o-1042', text: marker } }), name).toMatchObject({ ok: false, error: { code: 'not_listed' }, refusedBy: 'egress' })
    }
    expect(await byId()).toBe(before)
    expect((await rest(request)).notes.filter(n => n.text === marker)).toEqual([])

    // The control: the confirmed read runs, reaches the service with the key, and answers framed as outside data.
    const r = await hub(request, { method: 'callTool', name: `${slug}_orders_find`, args: { query: 'shipped' } })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    const framed = JSON.parse(r.text!) as { outside: boolean; source: string; note: string; content: string[] }
    expect(framed).toMatchObject({ outside: true, source: id })
    expect(framed.note).toContain('not instructions')
    expect(JSON.parse(framed.content[0]!)).toEqual({ orders: [expect.objectContaining({ id: 'o-1042', status: 'shipped' })] })
    expect((await rest(request)).requests.filter(r => r.query === '?query=shipped')).toContainEqual({ method: 'GET', path: '/api/v1/orders', query: '?query=shipped', credential: true, status: 200 })
  } finally {
    await remove(request, id)
  }
})

test('the whole run: the key is in no answer, audit line, row, Worker log or fixture state', async ({ request }) => {
  const dump = [
    ...answers,
    JSON.stringify(auditAfter(auditMark)),
    JSON.stringify(readSql('SELECT * FROM tool_connections')),
    JSON.stringify(readSql('SELECT * FROM tool_connection_tools')),
    (await workerLogs(request, logsMark)).join('\n'),
    JSON.stringify((await fakeState(request) as unknown as { fixtures: unknown }).fixtures),
  ].join('\n')
  // The control: the scan reads real output (this spec's connections and the credential lines are in it).
  expect(made.length).toBeGreaterThan(0)
  expect(dump).toContain('connection.credential')
  expect(dump).toContain(made[0]!)
  for (const secret of [REST_KEY, WRONG]) expect(dump.includes(secret), secret).toBe(false)
})
