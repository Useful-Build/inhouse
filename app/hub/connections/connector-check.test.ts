// Route 167 and prepare for a built connector (Stage 1 M4-P2, N50), in plain Node over a fake transport: what the check asks
// the connector, what it answers, and when it ends a key. The real connector in the real loader is
// connector-kit/tests/example.workers.test.ts. Ways it can fail, written first:
//  1. the check passes on a key the service refused (`{ ok: false }` read as fine), or asks with a key it doesn't hold;
//  2. a refused key of an older generation ends the newer one's (the fence), or an outage, a throw or a deadline ends a key;
//  3. a connection with no key, or a paused one, reaches the connector;
//  4. prepare records a connector this deployment doesn't carry, or one with settings.
import { describe, expect, it } from 'vitest'
import type { Upstream } from '../oauth/http'
import { parseKeyRing } from '../crypto/keyring'
import { seal } from '../crypto/envelope'
import { SignInCore } from '../signin/core'
import { FakeAlarm } from '../signin/testing/kit'
import type { ConnectorTransport } from './call'
import type { BuiltConnector } from './connector-gate'
import type { ConnectorRequest, ConnectorResult } from './connector'
import * as G from './gateway'
import { objectOps } from './hooks'
import { preparedRecord, type ConnectionRecord } from './record'
import { ConnWorld, inhouse, server } from './testing/kit'
import { shopifyReadProvider } from '../packs/ecommerce-shopify/read-provider'

const ID = 'mcp:orders'
const KEY = 'CANARY-connector-key-4d1a9e'
const CONNECTOR: BuiltConnector = { id: 'fixture-rest', hosts: ['rest.mcp-fixtures.example.com'], key: { header: 'Authorization', prefix: 'Bearer ' }, source: 'export {}' }
const tool = (name: string) => ({ name, hubName: `orders_${name}`, title: null, description: name, inputSchema: { type: 'object' }, readOnlyHint: true, defHash: 'a'.repeat(64), mode: 'read' as const, confirmedHash: 'a'.repeat(64), confirmedGen: 2, hidden: null })

type Asked = { req: ConnectorRequest; key: string | null; generation: number }
type Verdict = (req: ConnectorRequest, asked: Asked[]) => ConnectorResult | Promise<ConnectorResult>
const okCheck = (verdict: unknown): ConnectorResult => ({ ok: true, value: { kind: 'check', result: verdict }, egress: { sent: 1, refused: [] } })
const failed = (code: 'upstream_unavailable' | 'rate_limited', detail: string): ConnectorResult => ({ ok: false, error: { code, message: detail }, sent: 'unknown', egress: { sent: 1, refused: [] } })

async function setup(verdict: Verdict = () => okCheck({ ok: true })) {
  const asked: Asked[] = []
  const t: ConnectorTransport = {
    find: id => (id === CONNECTOR.id ? CONNECTOR : null),
    call: async (host, req) => {
      asked.push({ req, key: host.key, generation: host.generation })
      return verdict(req, asked)
    },
  }
  const w = new ConnWorld((async () => new Response('no', { status: 500 })) as Upstream)
  w.ops = objectOps
  const core = new SignInCore({
    store: w.store(ID), now: () => w.clock.ms, alarm: new FakeAlarm(), upstream: async () => w.upstream, keyring: () => parseKeyRing(w.ringJson), shopify: () => null, scopesFor: async () => null, readProvider: shopifyReadProvider,
    connectionHooks: w.hooks, objectOps: w.ops, resolvePublic: (h, s) => w.resolvePublic(h, s), callTimeoutMs: w.timeoutMs, connectReturn: () => w.connectReturn, connectors: t,
  })
  w.cores.set(ID, core)
  const base = preparedRecord({ slug: 'orders', input: { transport: 'connector', connector: CONNECTOR.id, settings: {} }, adminMaySignIn: false, memberId: 'mem_test_inhouse', nowMs: w.clock.ms, after: null })
  w.store(ID).put('record', { ...base, listed: true })
  const record = () => w.raw(ID) as ConnectionRecord
  const ring = await parseKeyRing(w.ringJson)
  if (!ring.ok) throw new Error('ring')
  /** A key and two confirmed tools, as the hub's own steps leave a live connection. */
  const goLive = async () => w.store(ID).put('record', { ...record(), generation: 2, key: await seal(ring.ring, ID, 'key', KEY), state: 'live', tools: [tool('a'), tool('b')], list: { fetchedAtMs: w.clock.ms, ttlMs: 300_000, complete: true } })
  const check = () => G.checkConnection(w.deps(), server, { actor: inhouse, accountId: ID })
  return { w, core, record, goLive, check, asked, t }
}
const REFUSED = { ok: false, error: { code: 'connect_refused', message: 'connect refused by the provider: credential_rejected' } }

describe('route 167 for a built connector', () => {
  it('asks the connector\'s check() with the key held and the connection\'s generation, and answers the tools held; nothing is saved or ended', async () => {
    const { check, goLive, asked, record } = await setup()
    await goLive()
    const before = structuredClone(record())
    expect(await check()).toEqual({ ok: true, value: { listed: 2 } })
    expect(asked).toEqual([{ req: { kind: 'check' }, key: KEY, generation: 2 }])
    expect(record()).toEqual(before)
  })

  it('a connector\'s own { ok: false } is a refused key: `credential_rejected`, the key ended and the connection `needs_key` at the same generation; a later check asks nobody', async () => {
    const { check, goLive, asked, record } = await setup(() => okCheck({ ok: false }))
    await goLive()
    expect(await check()).toMatchObject(REFUSED)
    expect(record()).toMatchObject({ key: null, state: 'needs_key', generation: 2, lastError: { code: 'needs_key' } })
    // The confirms are kept (as an address's 401 keeps them), and nothing more leaves.
    expect(record().tools.map(t => t.mode)).toEqual(['read', 'read'])
    expect(asked).toHaveLength(1)
    expect(await check()).toMatchObject(REFUSED)
    expect(asked).toHaveLength(1)
  })

  it('anything that is not { ok: true } or { ok: false } proves nothing about the key: refused as a check, never ended', async () => {
    for (const verdict of [{ ok: 'yes' }, {}, null, 'ok', [true], { ok: 1 }]) {
      const { check, goLive, record } = await setup(() => okCheck(verdict))
      await goLive()
      expect(await check(), JSON.stringify(verdict)).toMatchObject(REFUSED)
      expect(record(), JSON.stringify(verdict)).toMatchObject({ state: 'live', generation: 2 })
      expect(record().key).not.toBeNull()
    }
  })

  it('an outage, a throw, a deadline or a rate limit leaves the key as it is, with their own reasons', async () => {
    for (const [result, reason] of [[failed('upstream_unavailable', 'connector_threw'), 'unreachable'], [failed('rate_limited', 'too_many'), 'rate_limited']] as const) {
      const { check, goLive, record } = await setup(() => result)
      await goLive()
      expect(await check()).toEqual({ ok: false, error: { code: 'connect_refused', message: `connect refused by the provider: ${reason}` } })
      expect(record()).toMatchObject({ state: 'live', generation: 2 })
      expect(record().key).not.toBeNull()
    }
  })

  it('a refused key of an older generation never ends a newer generation\'s key (the fence)', async () => {
    const { check, goLive, record, w } = await setup(async () => {
      // While the check runs, a new key is saved (the next generation): the refusal is about the old one.
      const r = (w.raw(ID) as ConnectionRecord)
      w.store(ID).put('record', { ...r, generation: r.generation + 1, policyRev: r.policyRev + 1 })
      return okCheck({ ok: false })
    })
    await goLive()
    expect(await check()).toMatchObject({ ok: false })
    expect(record()).toMatchObject({ generation: 3, state: 'live' })
    expect(record().key).not.toBeNull()
  })

  it('no key held, or a paused connection: the connector is never asked', async () => {
    const none = await setup()
    expect(await none.check()).toMatchObject(REFUSED)
    expect(none.asked).toEqual([])
    const paused = await setup()
    await paused.goLive()
    expect(await paused.core.setPaused(ID, true)).toMatchObject({ ok: true })
    expect(await paused.check()).toMatchObject({ ok: false, error: { code: 'paused' } })
    expect(paused.asked).toEqual([])
  })

  it('a deployment that does not carry the connector answers `not_built` and asks nobody', async () => {
    const { check, goLive, asked, t } = await setup()
    await goLive()
    t.find = () => null
    expect(await check()).toMatchObject({ ok: false, error: { code: 'not_built' } })
    expect(asked).toEqual([])
  })
})

describe('route 163 for a built connector', () => {
  it('takes no settings, as prepare takes none; the same revision with none still changes nothing', async () => {
    const { core, record } = await setup()
    const rev = record().policyRev
    expect(await core.updateConnection({ accountId: ID, ifRev: rev, settings: { plain_tools: 'a=b' } })).toMatchObject({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: settings' } })
    expect(record().binding.settings).toEqual({})
    expect(record().policyRev).toBe(rev)
    // The control: the Admin's right on the same record still changes (a settings-free update is taken), and empty settings are fine.
    expect(await core.updateConnection({ accountId: ID, ifRev: rev, adminMaySignIn: true, settings: {} })).toMatchObject({ ok: true, value: { adminMaySignIn: true, policyRev: rev + 1 } })
  })
})

describe('prepare for a built connector', () => {
  const prep = (w: ConnWorld, over: Partial<G.ConnectionGatewayDeps>, binding: unknown = { transport: 'connector', connector: CONNECTOR.id, settings: {} }) =>
    G.prepareConnection({ ...w.deps(), ...over }, server, { actor: inhouse, slug: 'orders', adminMaySignIn: false, binding } as never)
  const carried = { find: (id: string) => (id === CONNECTOR.id ? CONNECTOR : null), forHost: (host: string) => (CONNECTOR.hosts.includes(host) ? CONNECTOR : null) }

  it('records a connector this deployment carries (a key path, no addresses), and nothing for one it does not or for settings', async () => {
    const w = new ConnWorld((async () => new Response('no', { status: 500 })) as Upstream)
    expect(await prep(w, {})).toMatchObject({ ok: false, error: { code: 'not_built' } })
    expect(await prep(w, { connectors: carried }, { transport: 'connector', connector: 'other-one', settings: {} })).toMatchObject({ ok: false, error: { code: 'not_built' } })
    expect(await prep(w, { connectors: carried }, { transport: 'connector', connector: CONNECTOR.id, settings: { plain_tools: 'a=b' } })).toMatchObject({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: settings' } })
    expect([...w.stores.keys()].filter(k => w.raw(k) !== undefined && (w.raw(k) as { kind?: string }).kind === 'mcp_runtime')).toEqual([])
    // The control: the carried one is recorded.
    const done = await prep(w, { connectors: carried })
    expect(done).toMatchObject({ ok: true, value: { accountId: ID, generation: 1, transport: 'connector', path: 'key', connector: CONNECTOR.id, destinations: null, state: 'waiting_key' } })
    expect(w.raw(ID)).toMatchObject({ binding: { transport: 'connector', connector: CONNECTOR.id, key: null, destinations: null } })
  })
})
