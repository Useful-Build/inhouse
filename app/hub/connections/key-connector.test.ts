// The built-connector branch of connectionCall (Stage 1 M4-B, N50; the carry-in from M4-P1's #778) with the key from
// `credentialFor`, in plain Node over a fake transport: what the branch asks the connector, what it hands it, and what it
// answers. The real code in the real loader is key.workers.test.ts. Ways it can fail, written first:
//  1. a list asks for a key (it must work before one is given), or a read or write runs with none;
//  2. the key is handed over at any place but the connector's own, or reaches the answer;
//  3. a write is sent twice (one send per call), or a read of a tool the snapshot doesn't hold runs;
//  4. the hooks (drift's `beforeCall`, the fence) are skipped, so a stale confirm runs;
//  5. a deployment with no connector transport, or a connector it doesn't carry, answers anything but `not_built`.
import { describe, expect, it } from 'vitest'
import type { Upstream } from '../oauth/http'
import { parseKeyRing } from '../crypto/keyring'
import { seal } from '../crypto/envelope'
import { SignInCore } from '../signin/core'
import { FakeAlarm } from '../signin/testing/kit'
import type { ConnectorTransport } from './call'
import type { BuiltConnector } from './connector-gate'
import type { ConnectorRequest } from './connector'
import * as G from './gateway'
import { objectOps } from './hooks'
import { MIN_CONNECTOR_KEY } from './key'
import { preparedRecord, type ConnectionRecord } from './record'
import { ConnWorld, inhouse, server } from './testing/kit'
import { shopifyReadProvider } from '../packs/ecommerce-shopify/read-provider'

const ID = 'mcp:orders'
const KEY = 'CANARY-connector-key-4d1a9e'
const CONNECTOR: BuiltConnector = { id: 'fixture-rest', hosts: ['rest.mcp-fixtures.example.com'], key: { header: 'Authorization', prefix: 'Bearer ' }, source: 'export {}' }
const TOOLS = [
  { name: 'orders_search', description: 'Search orders', inputSchema: { type: 'object', properties: { query: { type: 'string' } } }, mark: 'read' as const },
  { name: 'order_note', description: 'Add a note to an order', inputSchema: { type: 'object' }, mark: 'write' as const },
  { name: 'odd_tool', description: 'Not an object schema', inputSchema: { type: 'string' }, mark: 'read' as const },
]

type Call = { req: ConnectorRequest; key: string | null; accountId: string; generation: number; connector: string }
function transport(calls: Call[], answer?: (req: ConnectorRequest) => unknown): ConnectorTransport {
  return {
    find: id => (id === CONNECTOR.id ? CONNECTOR : null),
    call: async (host, req) => {
      calls.push({ req, key: host.key, accountId: host.accountId, generation: host.generation, connector: host.connector.id })
      if (req.kind === 'list') return { ok: true, value: { kind: 'list', tools: TOOLS }, egress: { sent: 0, refused: [] } }
      if (req.kind === 'check') return { ok: true, value: { kind: 'check', result: { ok: true } }, egress: { sent: 1, refused: [] } }
      const text = JSON.stringify(answer ? answer(req) : { ok: true })
      return { ok: true, value: { kind: req.kind, result: { content: [{ type: 'text', text }] } }, egress: { sent: 1, refused: [] } }
    },
  }
}

async function setup(t: ConnectorTransport | undefined, onKeyring?: () => Promise<void>) {
  const w = new ConnWorld((async () => new Response('no', { status: 500 })) as Upstream)
  w.ops = objectOps
  const core = new SignInCore({
    store: w.store(ID), now: () => w.clock.ms, alarm: new FakeAlarm(), upstream: async () => w.upstream, keyring: async () => { await onKeyring?.(); return parseKeyRing(w.ringJson) }, shopify: () => null, scopesFor: async () => null, readProvider: shopifyReadProvider,
    connectionHooks: w.hooks, objectOps: w.ops, resolvePublic: (h, s) => w.resolvePublic(h, s), callTimeoutMs: w.timeoutMs, connectReturn: () => w.connectReturn, ...(t ? { connectors: t } : {}),
  })
  w.cores.set(ID, core)
  const base = preparedRecord({ slug: 'orders', input: { transport: 'connector', connector: CONNECTOR.id, settings: {} }, adminMaySignIn: false, memberId: 'mem_test_inhouse', nowMs: w.clock.ms, after: null })
  w.store(ID).put('record', { ...base, listed: true })
  const record = () => w.raw(ID) as ConnectionRecord
  const ring = await parseKeyRing(w.ringJson)
  if (!ring.ok) throw new Error('ring')
  /** A key and two confirmed tools, as the hub's own steps leave a live connection (set directly: the check is key.workers.test.ts's). */
  const goLive = async () => {
    const tools = TOOLS.slice(0, 2).map(x => ({ name: x.name, hubName: `orders_${x.name}`, title: null, description: x.description, inputSchema: x.inputSchema, readOnlyHint: x.mark === 'read', defHash: x.name === 'orders_search' ? 'a'.repeat(64) : 'b'.repeat(64), mode: x.mark, confirmedHash: x.name === 'orders_search' ? 'a'.repeat(64) : 'b'.repeat(64), confirmedGen: 2, hidden: null }))
    w.store(ID).put('record', { ...record(), generation: 2, key: await seal(ring.ring, ID, 'key', KEY), state: 'live', tools, list: { fetchedAtMs: w.clock.ms, ttlMs: 300_000, complete: true } })
  }
  return { w, core, record, goLive }
}

describe('a built connector through connectionCall', () => {
  it('a list needs no key: the connector answers its tools, an object schema is a tool and any other is left out whole', async () => {
    const calls: Call[] = []
    const { core } = await setup(transport(calls))
    const r = await core.connectionCall(ID, { kind: 'list' })
    expect(r).toMatchObject({ ok: true, value: { kind: 'list', excluded: [expect.objectContaining({ name: 'odd_tool' })], ttlMs: 300_000 } })
    expect((r as { value: { tools: { name: string; annotations?: unknown }[] } }).value.tools.map(t => [t.name, t.annotations])).toEqual([['orders_search', { readOnlyHint: true }], ['order_note', { readOnlyHint: false }]])
    expect(calls).toEqual([{ req: { kind: 'list' }, key: null, accountId: ID, generation: 1, connector: 'fixture-rest' }])
  })

  it('a read or a write with no key held answers `needs_key` and the connector is never asked', async () => {
    const calls: Call[] = []
    const { core } = await setup(transport(calls))
    expect(await core.connectionCall(ID, { kind: 'read', tool: 'orders_search', args: {} })).toMatchObject({ ok: false, error: { code: 'needs_key' }, sent: 'no' })
    expect(calls).toEqual([])
  })

  it('a confirmed read hands the connector the key and the connection\'s generation, and answers its result; the key is in no answer', async () => {
    const calls: Call[] = []
    const { core, goLive } = await setup(transport(calls))
    await goLive()
    const r = await core.connectionCall(ID, { kind: 'read', tool: 'orders_search', args: { query: 'x' } })
    expect(r).toMatchObject({ ok: true, value: { kind: 'read', result: { content: [{ type: 'text', text: '{"ok":true}' }] } } })
    expect(calls).toEqual([{ req: { kind: 'read', tool: 'orders_search', args: { query: 'x' } }, key: KEY, accountId: ID, generation: 2, connector: 'fixture-rest' }])
    expect(JSON.stringify(r)).not.toContain(KEY)
  })

  it('a tool the snapshot does not hold is `unknown_tool`, a tool not confirmed for this hash is `definition_changed`; neither reaches the connector', async () => {
    const calls: Call[] = []
    const { core, goLive, w, record } = await setup(transport(calls))
    await goLive()
    expect(await core.connectionCall(ID, { kind: 'read', tool: 'nothing_here', args: {} })).toMatchObject({ ok: false, error: { code: 'unknown_tool' }, sent: 'no' })
    w.store(ID).put('record', { ...record(), tools: record().tools.map(t => ({ ...t, confirmedGen: 1 })) })
    expect(await core.connectionCall(ID, { kind: 'read', tool: 'orders_search', args: {} })).toMatchObject({ ok: false, error: { code: 'definition_changed' }, sent: 'no' })
    expect(calls).toEqual([])
  })

  it('a write is exactly one send, pinned to the generation, the hash and the policy revision', async () => {
    const calls: Call[] = []
    const { core, goLive, record } = await setup(transport(calls))
    await goLive()
    const expectPins = { generation: record().generation, defHash: 'b'.repeat(64), policyRev: record().policyRev }
    const r = await core.connectionCall(ID, { kind: 'write', tool: 'order_note', args: { id: 'o-1' }, expect: expectPins })
    expect(r).toMatchObject({ ok: true, value: { kind: 'write' } })
    expect(calls.map(c => c.req.kind)).toEqual(['write'])
    // A stale pin: nothing is sent.
    expect(await core.connectionCall(ID, { kind: 'write', tool: 'order_note', args: {}, expect: { ...expectPins, policyRev: expectPins.policyRev + 1 } })).toMatchObject({ ok: false, error: { code: 'definition_changed' }, sent: 'no' })
    expect(calls).toHaveLength(1)
  })

  it('a connector answering `needs_key` does not end its key: a call never turns a built connector\'s key off (the connector decides)', async () => {
    const calls: Call[] = []
    const t = transport(calls)
    const { core, goLive, record } = await setup({ ...t, call: async (h, r) => (r.kind === 'read' ? { ok: false, error: { code: 'needs_key', message: 'the connection needs a new key' }, sent: 'unknown', egress: { sent: 1, refused: [] } } : t.call(h, r)) })
    await goLive()
    const before = structuredClone(record())
    expect(await core.connectionCall(ID, { kind: 'read', tool: 'orders_search', args: {} })).toMatchObject({ ok: false, error: { code: 'needs_key' } })
    expect(record().key).toEqual(before.key)
    expect(record().state).toBe('live')
  })

  it('a key too short for the connector transport\'s echo check (#782) is refused `credential_rejected` before the connector is asked', async () => {
    const calls: Call[] = []
    const { w } = await setup(transport(calls))
    const short = await G.setConnectionCredential(w.deps(), server, { actor: inhouse, accountId: ID, credential: { kind: 'key', key: 'k'.repeat(MIN_CONNECTOR_KEY - 1) } })
    expect(short).toEqual({ ok: false, error: { code: 'connect_refused', message: 'connect refused by the provider: credential_rejected' } })
    // The control: the shortest accepted key goes through the connector's own check and is saved.
    const exact = await G.setConnectionCredential(w.deps(), server, { actor: inhouse, accountId: ID, credential: { kind: 'key', key: 'k'.repeat(MIN_CONNECTOR_KEY) } })
    expect(exact).toEqual({ ok: true, value: { state: 'needs_review' } })
    expect(calls.map(c => [c.req.kind, c.key])).toEqual([['check', 'k'.repeat(MIN_CONNECTOR_KEY)]])
  })

  it('a remove that lands while the key is being sealed for is `connect_stale`, not `not_built`; nothing is asked of the connector', async () => {
    const calls: Call[] = []
    let remove: (() => Promise<unknown>) | null = null
    const { w } = await setup(transport(calls), async () => {
      const go = remove
      remove = null
      await go?.()
    })
    remove = () => G.removeConnection(w.deps(), server, { actor: inhouse, accountId: ID })
    const r = await G.setConnectionCredential(w.deps(), server, { actor: inhouse, accountId: ID, credential: { kind: 'key', key: 'k'.repeat(MIN_CONNECTOR_KEY) } })
    expect(r).toMatchObject({ ok: false, error: { code: 'connect_stale' } })
    expect(calls).toEqual([])
  })

  it('a deployment with no connector transport, or one that does not carry this connector, answers `not_built` for every call and sends nothing', async () => {
    const calls: Call[] = []
    for (const t of [undefined, { ...transport(calls), find: () => null }] as const) {
      const { core, goLive } = await setup(t)
      await goLive()
      for (const req of [{ kind: 'list' }, { kind: 'read', tool: 'orders_search', args: {} }] as const) expect(await core.connectionCall(ID, req)).toMatchObject({ ok: false, error: { code: 'not_built' }, sent: 'no' })
    }
    expect(calls).toEqual([])
  })

  it('a paused connection is refused before the connector is asked', async () => {
    const calls: Call[] = []
    const { core, goLive } = await setup(transport(calls))
    await goLive()
    expect(await core.setPaused(ID, true)).toMatchObject({ ok: true })
    expect(await core.connectionCall(ID, { kind: 'list' })).toMatchObject({ ok: false, error: { code: 'paused' } })
    expect(calls).toEqual([])
  })
})
