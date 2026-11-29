// The kit's worked example, connected through the real hub in workerd (Stage 1 M4-P2, N50): ConnectGateway (prepare, key,
// check, tools, confirm), the real SignIn object, the hub's own LOADER running the example's real code with no network, and the
// REST fixture behind the test seam (its request log, read through the test-fakes hook, is what reached the "service").
// Nothing under app/hub/ was changed to connect it: the entry is the test seam's catalog line (testing/connectors.ts).
// Ways it can fail, written first:
//  1. prepare answers `not_built` for the built connector, or records one the catalog doesn't carry;
//  2. a wrong key is saved, or the check asks the service nothing; the key is in any answer, record, fixture log or the code the loader holds;
//  3. an unmarked or write-marked tool is confirmed `read`; a read never runs without its confirm; a write goes out twice or before its confirm;
//  4. `check()` passes on a key the service revoked, or the revoked key stays in use (route 167 must turn it `needs_key`).
// Each "nothing reached the service" is read from the fixture's own log, with a control request in the same test.
import { env, exports } from 'cloudflare:workers'
import { REST_KEY } from '../../test/upstreams/rest/server'
import type { CallerScope, ConnectGateway, ConnectionTools, ConnectionView, HubResult } from '../../hub/index/contract'
import { connectorWorkerCode } from '../../hub/connections/connector-gate'
import { EXAMPLE_CONNECTOR } from '../example/entry'

const server: CallerScope = { kind: 'server', job: 'kit', requestId: 'req-p2' }
const gw = exports as unknown as { ConnectGateway: Required<ConnectGateway> }
const connect = gw.ConnectGateway
const actor = { kind: 'inhouse' as const, memberId: 'mem_test_p2' }
const WRONG = 'CANARY-wrong-connector-key-p2-77aa'
const SLUG = 'kitrest'
const ID = `mcp:${SLUG}`
const ref = { actor, accountId: ID }

type RestState = { fixtures: { rest: { requests: { method: string; path: string; query: string; credential: boolean; status: number }[]; notes: { order: string; text: string }[] } } }
const fakes = async <T = Record<string, unknown>>(op: unknown): Promise<T> => {
  const r = await connect.testFakes(server, op)
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`)
  return r.value as T
}
const rest = async () => (await fakes<RestState>({ op: 'state' })).fixtures.rest
type ObjectStub = { connectionCall(accountId: string, req: unknown): Promise<{ ok: boolean; value?: any; error?: { code: string; message: string }; sent?: string }> }
const stub = () => env.SIGNIN.get(env.SIGNIN.idFromName(ID)) as unknown as ObjectStub
const must = <T>(r: HubResult<T>): T => {
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`)
  return r.value
}

/** Everything the gateway answered, for the key scan. */
const outputs: unknown[] = []
const noted = async <T>(p: Promise<HubResult<T>>): Promise<HubResult<T>> => {
  const r = await p
  outputs.push(r)
  return r
}

beforeEach(async () => {
  await fakes({ op: 'reset' })
})
afterEach(async () => {
  await connect.removeConnection(server, ref)
})

describe('the worked example, connected through the real hub', () => {
  it('prepare, a wrong key refused, the right key saved, the tools listed with their marks, the floor held at the confirm, a read, one write, and route 167', async () => {
    // 1. Prepare: a built connector by its id only; the hub names its hosts and key place itself.
    const view = must(await noted(connect.prepareConnection(server, { actor, slug: SLUG, adminMaySignIn: false, binding: { transport: 'connector', connector: EXAMPLE_CONNECTOR.id, settings: {} } })))
    expect(view).toMatchObject({ accountId: ID, generation: 1, state: 'waiting_key', transport: 'connector', connector: EXAMPLE_CONNECTOR.id, destinations: null })
    // A connector this deployment doesn't carry, and one with settings, are refused before anything is recorded.
    expect(await connect.prepareConnection(server, { actor, slug: 'kitnone', adminMaySignIn: false, binding: { transport: 'connector', connector: 'not-built-here', settings: {} } })).toMatchObject({ ok: false, error: { code: 'not_built' } })
    expect(await connect.prepareConnection(server, { actor, slug: 'kitsets', adminMaySignIn: false, binding: { transport: 'connector', connector: EXAMPLE_CONNECTOR.id, settings: { plain_tools: 'a=b' } } })).toMatchObject({ ok: false, error: { code: 'invalid_args' } })

    // 2. The tools are the connector's code: a list needs no key and makes no request to the service.
    const code = await stub().connectionCall(ID, { kind: 'list' })
    expect(code.ok, JSON.stringify(code)).toBe(true)
    expect(code.value.tools.map((t: { name: string; annotations: unknown }) => [t.name, t.annotations])).toEqual([['orders_find', { readOnlyHint: true }], ['order_fetch', { readOnlyHint: true }], ['order_note_add', { readOnlyHint: false }]])
    expect((await rest()).requests).toEqual([])

    // 3. A wrong key: the connector's own check() asked the service (one authenticated GET), which refused; nothing was saved.
    const refused = await noted(connect.setConnectionCredential(server, { actor, accountId: ID, credential: { kind: 'key', key: WRONG } }))
    expect(refused).toEqual({ ok: false, error: { code: 'connect_refused', message: 'connect refused by the provider: credential_rejected' } })
    expect(must(await connect.getConnection(server, ref))).toMatchObject({ state: 'waiting_key', generation: 1 })
    expect((await rest()).requests).toEqual([{ method: 'GET', path: '/api/v1/me', query: '', credential: true, status: 401 }])
    // A key under the hub's floor length never reaches the connector.
    expect(await connect.setConnectionCredential(server, { actor, accountId: ID, credential: { kind: 'key', key: 'short' } })).toMatchObject({ ok: false, error: { code: 'connect_refused' } })
    expect((await rest()).requests).toHaveLength(1)

    // 4. The right key: saved after its check, a new generation, the tools still to confirm.
    expect(await noted(connect.setConnectionCredential(server, { actor, accountId: ID, credential: { kind: 'key', key: REST_KEY } }))).toEqual({ ok: true, value: { state: 'needs_review' } })
    expect((await rest()).requests.at(-1)).toEqual({ method: 'GET', path: '/api/v1/me', query: '', credential: true, status: 200 })
    const listed = must((await noted(connect.listConnectionTools(server, ref))) as HubResult<ConnectionTools>)
    expect(listed.generation).toBe(2)
    expect(listed.tools.map(t => [t.name, t.mode, t.readOnlyHint])).toEqual([['orders_find', 'new', true], ['order_fetch', 'new', true], ['order_note_add', 'new', false]])
    const by = (name: string) => listed.tools.find(t => t.name === name)!
    const confirm = (tools: { name: string; mode: 'read' | 'write' | 'off' }[], rev = listed.policyRev) =>
      noted(connect.confirmConnectionTools(server, { ...ref, generation: listed.generation, ifRev: rev, tools: tools.map(t => ({ ...t, defHash: by(t.name).defHash })) }))

    // 5. The floor: a tool its code marks `write` can't be confirmed `read`, and a refused confirm changes nothing.
    expect(await confirm([{ name: 'order_note_add', mode: 'read' }])).toMatchObject({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: mark' } })
    expect(must((await connect.listConnectionTools(server, ref)) as HubResult<ConnectionTools>).tools.map(t => t.mode)).toEqual(['new', 'new', 'new'])
    // Before any confirm nothing runs, and nothing reaches the service (the control is the read below).
    const before = (await rest()).requests.length
    expect(await stub().connectionCall(ID, { kind: 'read', tool: 'orders_find', args: {} })).toMatchObject({ ok: false, sent: 'no' })
    expect((await rest()).requests).toHaveLength(before)

    // 6. A read marked read confirms as read; the write as a write. The connection is live.
    expect(await confirm([{ name: 'orders_find', mode: 'read' }, { name: 'order_note_add', mode: 'write' }])).toEqual({ ok: true, value: { policyRev: listed.policyRev + 1 } })
    expect(must(await connect.getConnection(server, ref))).toMatchObject({ state: 'live' })
    const read = await stub().connectionCall(ID, { kind: 'read', tool: 'orders_find', args: { query: 'shipped' } })
    expect(read.ok, JSON.stringify(read)).toBe(true)
    expect(JSON.stringify(read.value)).toContain('o-1042')
    expect((await rest()).requests.at(-1)).toEqual({ method: 'GET', path: '/api/v1/orders', query: '?query=shipped', credential: true, status: 200 })
    // A write tool run as a read is refused by the hub; the unconfirmed read tool is `unknown_tool`; neither reaches the service.
    const n = (await rest()).requests.length
    expect(await stub().connectionCall(ID, { kind: 'read', tool: 'order_note_add', args: { id: 'o-1042', text: 'x' } })).toMatchObject({ ok: false, sent: 'no' })
    expect(await stub().connectionCall(ID, { kind: 'read', tool: 'order_fetch', args: { id: 'o-1042' } })).toMatchObject({ ok: false, error: { code: 'unknown_tool' }, sent: 'no' })
    expect((await rest()).requests).toHaveLength(n)

    // 7. One write, pinned to the generation, hash and policy revision: one POST, one note.
    const live = must(await connect.getConnection(server, ref)) as ConnectionView
    const pins = { generation: live.generation, defHash: by('order_note_add').defHash, policyRev: live.policyRev }
    const wrote = await stub().connectionCall(ID, { kind: 'write', tool: 'order_note_add', args: { id: 'o-1042', text: 'restock' }, expect: pins })
    expect(wrote.ok, JSON.stringify(wrote)).toBe(true)
    expect((await rest()).notes).toEqual([{ order: 'o-1042', text: 'restock' }])
    expect((await rest()).requests.filter(r => r.method === 'POST')).toHaveLength(1)

    // 8. Route 167 with the key held: `{ ok: true }`. The service then revokes the key: check() says no, the key is ended
    //    ("Needs a new key"), nothing more leaves, and the revoked key is no replacement.
    expect(await noted(connect.checkConnection(server, ref))).toEqual({ ok: true, value: { listed: 3 } })
    await fakes({ op: 'set', fixtures: { revokeKey: 'rest' } })
    expect(await noted(connect.checkConnection(server, ref))).toEqual({ ok: false, error: { code: 'connect_refused', message: 'connect refused by the provider: credential_rejected' } })
    expect(must(await connect.getConnection(server, ref))).toMatchObject({ state: 'needs_key', generation: live.generation })
    const after = (await rest()).requests.length
    expect(await stub().connectionCall(ID, { kind: 'read', tool: 'orders_find', args: {} })).toMatchObject({ ok: false, sent: 'no' })
    expect(await noted(connect.checkConnection(server, ref))).toMatchObject({ ok: false, error: { code: 'connect_refused' } })
    expect((await rest()).requests).toHaveLength(after)
    expect(await noted(connect.setConnectionCredential(server, { actor, accountId: ID, credential: { kind: 'key', key: REST_KEY } }))).toMatchObject({ ok: false, error: { code: 'connect_refused' } })

    // The key is in no answer, no record the hub gave back, no fixture state, and not in the code the loader was handed.
    const dump = JSON.stringify([outputs, listed, live, await fakes({ op: 'state' })])
    expect(dump).toContain('credential_rejected')
    for (const secret of [REST_KEY, WRONG]) {
      expect(dump.includes(secret), secret).toBe(false)
      expect(JSON.stringify(connectorWorkerCode(EXAMPLE_CONNECTOR)).includes(secret), secret).toBe(false)
    }
  })
})
