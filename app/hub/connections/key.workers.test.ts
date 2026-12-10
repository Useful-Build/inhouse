// A built connector's key, in workerd: the connector's real code in the hub's own LOADER, through
// connectionCall's built-connector branch, a connection object and the key's check, against the REST fixture. The
// fixture stands in for the service: its log is what reached it. Ways it can fail, written first:
//  1. a wrong key is saved, or the check asks the service nothing (a key proved by a list alone, which needs none);
//  2. the key reaches any host but the connector's own, or the connector's own code, answer or the record holds it;
//  3. a replacement overwrites the key in use before its own check; a refused one changes anything;
//  4. a read runs before the tools are confirmed, or without the key the capability attaches.
// Every "nothing happened" has a control in the same test (the clean path of the same connection).
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { FakeRestApi, REST_BASE, REST_HOST, REST_KEY } from '../../test/upstreams/rest/server'
import type { HubResult } from '../index/contract'
import { parseKeyRing } from '../crypto/keyring'
import { SignInCore } from '../signin/core'
import { FakeAlarm } from '../signin/testing/kit'
import { builtConnector, connectorCall } from './connector'
import type { BuiltConnector } from './connector-gate'
import * as G from './gateway'
import { objectOps } from './hooks'
import { preparedRecord, type ConnectionRecord } from './record'
import { ConnWorld, firstAdmin, server } from './testing/kit'
import { shopifyReadProvider } from '../packs/ecommerce-shopify/read-provider'

const E = env as unknown as { LOADER: WorkerLoader }
const ID = 'mcp:orders'
const WRONG = 'CANARY-wrong-connector-key-91ab'

const CONNECTOR: BuiltConnector = {
  id: 'fixture-rest',
  hosts: [REST_HOST],
  key: { header: 'Authorization', prefix: 'Bearer ' },
  source: `export async function listTools() {
  return [{ name: 'orders_search', description: 'Search orders', inputSchema: { type: 'object', properties: { query: { type: 'string' } } }, mark: 'read' }]
}
export async function check(out) {
  const r = await out.fetch('${REST_BASE}/me')
  return { ok: r.ok && r.status === 200 }
}
export async function callTool(name, args, out) {
  const r = await out.fetch('${REST_BASE}/orders?query=' + encodeURIComponent(String(args.query ?? '')))
  return JSON.parse(r.body)
}
`,
}

type Seen = { url: string; method: string; auth: string | null }

async function world() {
  const api = new FakeRestApi()
  const seen: Seen[] = []
  const w = new ConnWorld(async req => {
    seen.push({ url: req.url, method: req.method, auth: req.headers.get('authorization') })
    return api.fetch(req)
  })
  w.ops = objectOps
  const core = new SignInCore({
    store: w.store(ID), now: () => w.clock.ms, alarm: new FakeAlarm(), upstream: async () => w.upstream, keyring: () => parseKeyRing(w.ringJson), shopify: () => null, scopesFor: async () => null, readProvider: shopifyReadProvider,
    connectionHooks: w.hooks, objectOps: w.ops, resolvePublic: (h, s) => w.resolvePublic(h, s), callTimeoutMs: w.timeoutMs, connectReturn: () => w.connectReturn,
    connectors: { find: id => builtConnector(id, [CONNECTOR]), call: (host, req) => connectorCall({ ...host, loader: E.LOADER }, req) },
  })
  w.cores.set(ID, core)
  // `prepare` still answers `not_built` for a connector's binding (gateway.ts; the catalog's first entry lifts it),
  // so the record is the one a prepare would write.
  const base = preparedRecord({ slug: 'orders', input: { transport: 'connector', connector: CONNECTOR.id, settings: {} }, memberId: 'mem_test_first_admin', nowMs: w.clock.ms, after: null })
  w.store(ID).put('record', { ...base, listed: true })
  const outputs: unknown[] = []
  const raw = () => w.raw(ID) as ConnectionRecord
  const setKey = async (key: string): Promise<HubResult<{ state: string }>> => {
    const r = await G.setConnectionCredential(w.deps(), server, { actor: firstAdmin, accountId: ID, credential: { kind: 'key', key } })
    outputs.push(r)
    return r
  }
  return { api, seen, w, core, outputs, raw, setKey }
}

const refusedWith = (r: HubResult<unknown>): string => {
  expect(r.ok, JSON.stringify(r)).toBe(false)
  const e = (r as { ok: false; error: { code: string; message: string } }).error
  expect(e.code).toBe('connect_refused')
  return e.message.slice('connect refused by the provider: '.length)
}

describe("a built connector's key", () => {
  it('a list needs none, a read waits for one; a wrong key is refused by the connector\'s own check and saved nowhere; the right one is saved, the tools confirmed, and a read reaches the service with it', async () => {
    const { api, seen, w, core, outputs, raw, setKey } = await world()
    // Before a key: the connector lists its tools (no network), a read is `needs_key`, nothing reached the service.
    expect(await core.connectionCall(ID, { kind: 'list' })).toMatchObject({ ok: true, value: { kind: 'list', tools: [expect.objectContaining({ name: 'orders_search' })] } })
    expect(await core.connectionCall(ID, { kind: 'read', tool: 'orders_search', args: {} })).toMatchObject({ ok: false, error: { code: 'needs_key' }, sent: 'no' })
    expect(api.requests).toEqual([])

    // A wrong key: the check asked the service (one authenticated GET), the service said no, nothing was saved.
    const before = structuredClone(raw())
    expect(refusedWith(await setKey(WRONG))).toBe('credential_rejected')
    expect(raw()).toEqual(before)
    expect(api.requests).toEqual([{ method: 'GET', path: '/api/v1/me', query: '', credential: true, status: 401 }])

    // The right key: saved after its check, as one sealed envelope; a new generation, `needs_review`.
    expect(await setKey(REST_KEY)).toEqual({ ok: true, value: { state: 'needs_review' } })
    expect(raw()).toMatchObject({ state: 'needs_review', generation: 2, binding: { key: null } })
    expect(JSON.stringify(raw())).not.toContain(REST_KEY)
    expect(api.requests.at(-1)).toEqual({ method: 'GET', path: '/api/v1/me', query: '', credential: true, status: 200 })

    // Snapshot and confirm through the hub's own steps, then a read: the capability attaches the key at the connector's place.
    const listed = await G.listConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: ID })
    expect(listed.ok, JSON.stringify(listed)).toBe(true)
    const t = raw().tools.find(x => x.name === 'orders_search')!
    expect(await G.confirmConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: ID, generation: raw().generation, ifRev: raw().policyRev, tools: [{ name: 'orders_search', defHash: t.defHash, mode: 'read' }] })).toMatchObject({ ok: true })
    expect(raw().state).toBe('live')
    const read = await core.connectionCall(ID, { kind: 'read', tool: 'orders_search', args: { query: 'shipped' } })
    expect(read).toMatchObject({ ok: true, value: { kind: 'read' } })
    expect(JSON.stringify(read)).toContain('o-1042')
    expect(api.requests.at(-1)).toMatchObject({ method: 'GET', path: '/api/v1/orders', query: '?query=shipped', credential: true, status: 200 })

    // The key left only as the connector's header, to the connector's host: the stand-in internet saw it nowhere else.
    expect(seen.every(s => new URL(s.url).host === REST_HOST)).toBe(true)
    expect(seen.filter(s => s.auth !== null && s.auth.includes(REST_KEY)).every(s => s.auth === `Bearer ${REST_KEY}` && !s.url.includes(REST_KEY))).toBe(true)
    expect(seen.filter(s => s.auth !== null && s.auth.includes(REST_KEY)).length).toBeGreaterThan(0)
    for (const needle of [REST_KEY, WRONG]) {
      expect(JSON.stringify(outputs), needle).not.toContain(needle)
      expect(JSON.stringify(read), needle).not.toContain(needle)
      expect(JSON.stringify(raw()), needle).not.toContain(needle)
    }
  })

  it('a replacement is saved only after its own check: a refused one leaves the key in use, and the tool still reads', async () => {
    const { api, w, core, raw, setKey } = await world()
    expect(await setKey(REST_KEY)).toMatchObject({ ok: true })
    await G.listConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: ID })
    const t = raw().tools.find(x => x.name === 'orders_search')!
    expect(await G.confirmConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: ID, generation: raw().generation, ifRev: raw().policyRev, tools: [{ name: 'orders_search', defHash: t.defHash, mode: 'read' }] })).toMatchObject({ ok: true })
    const before = structuredClone(raw())
    expect(refusedWith(await setKey(WRONG))).toBe('credential_rejected')
    expect(raw()).toEqual(before)
    expect(await core.connectionCall(ID, { kind: 'read', tool: 'orders_search', args: {} })).toMatchObject({ ok: true })
    const afterRead = structuredClone(raw()) // the read stamps when the tool was last read
    // A revoked key is no replacement either (the service refuses its check).
    api.revokeKey()
    expect(refusedWith(await setKey(REST_KEY))).toBe('credential_rejected')
    expect(raw()).toEqual(afterRead)
  })
})
