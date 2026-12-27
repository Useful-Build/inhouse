// A connection in the SignIn core and the gateway's methods. Ways it could go wrong, written
// first: a record put half written or with a field missing; a v1 or v2 record no longer read (Shopify and Slack break),
// or a v1/v2 path overwriting a connection's record; a `run` scope getting past any new method; an Admin preparing,
// changing or removing a connection; key rotation or teardown missing a listed connection.
import { describe, expect, it } from 'vitest'
import { fc, test } from '@fast-check/vitest'
import type { CallerScope } from '../index/contract'
import { createMcpFixtures } from '../../test/upstreams/mcp/index'
import { open, seal } from '../crypto/envelope'
import { parseKeyRing } from '../crypto/keyring'
import type { SignInRecord } from '../signin/core'
import { MemStore, ringJson } from '../signin/testing/kit'
import * as G from './gateway'
import { setPaused as gatewaySetPaused, disconnect as gatewayDisconnect } from '../oauth/gateway'
import { INDEX_OBJECT } from './index'
import { objectOps } from './hooks'
import { checkRecord, checkTransition, ConnectionRecordSchema, ConnectionTombstoneSchema, isStoredConnection, type ConnectionRecord } from './record'
import { admin, binding, ConnWorld, firstAdmin, KEYED, run, server } from './testing/kit'
import { fixtureConnector } from '../registry/testing/fixture-connector'

const ID = 'mcp:helpdesk'
const world = () => new ConnWorld(createMcpFixtures().fetch)
const prep = (w: ConnWorld, slug = 'helpdesk', b = binding()) => G.prepareConnection(w.deps(), server, { actor: firstAdmin, slug, binding: b })

/** A store that keeps every value put under `record`. */
class WatchedStore extends MemStore {
  puts: unknown[] = []
  override put<T>(key: string, value: T): void {
    if (key === 'record') this.puts.push(structuredClone(value))
    super.put(key, value)
  }
}

describe('a record is written whole', () => {
  const OPS = ['prepare', 'prepareKey', 'pause', 'resume', 'settings', 'disconnect', 'remove', 'reencrypt', 'abandon'] as const
  test.prop([fc.array(fc.constantFrom(...OPS), { minLength: 1, maxLength: 25 })], { numRuns: 200 })('every put of a connection\'s record is the whole record or tombstone, every field, checked', async ops => {
    const w = world()
    const store = new WatchedStore()
    w.stores.set(ID, store)
    const core = w.core(ID)
    for (const op of ops) {
      const r = w.raw(ID) as ConnectionRecord | undefined
      switch (op) {
        case 'prepare':
        case 'prepareKey':
          await core.prepareConnection({ accountId: ID, slug: 'helpdesk', binding: binding(op === 'prepare' ? undefined : KEYED, { path: op === 'prepare' ? 'none' : 'key' }), memberId: 'mem_1' })
          break
        case 'pause':
        case 'resume':
          await core.setPaused(ID, op === 'pause')
          break
        case 'settings':
          if (r && !r.removed) await core.updateConnection({ accountId: ID, ifRev: r.policyRev, settings: { plain_tools: String(r.policyRev) } })
          break
        case 'disconnect':
          await core.disconnect(ID)
          break
        case 'remove':
          await core.removeConnection(ID)
          break
        case 'reencrypt':
          await core.reencrypt(ID)
          break
        case 'abandon':
          if (r && !r.removed) await core.abandonConnection(ID, r.generation)
          break
      }
    }
    for (const put of store.puts) {
      expect(isStoredConnection(put)).toBe(true)
      const removed = (put as { removed: boolean }).removed
      const shape = removed ? ConnectionTombstoneSchema.shape : ConnectionRecordSchema.shape
      // Every field, the two a sign-in sets (`workspace` for a pinned server, `signedInAtMs`) only when it has, a
      // personal connection's `owner` only on one, `notStored` only after a list past the snapshot's caps, and `stepUp`
      // only once a server refused a call for a scope, `appClientId` only once a hand-registered app is saved, `clientSource` only once a sign-in is, and `icon` only once an icon's fetch ran.
      const setBySignIn = (k: string) => ['workspace', 'signedInAtMs', 'owner', 'notStored', 'stepUp', 'stepUpGen', 'lastReadAtMs', 'appClientId', 'clientSource', 'icon'].includes(k)
      expect(Object.keys(put as object).filter(k => !setBySignIn(k)).sort()).toEqual(Object.keys(shape).filter(k => !setBySignIn(k)).sort())
      expect(Object.keys(put as object).filter(k => !(k in shape))).toEqual([])
      expect(checkRecord(put as ConnectionRecord)).toEqual({ ok: true })
    }
    // Generations and policy revisions never go back across the puts.
    for (let i = 1; i < store.puts.length; i++) {
      const [a, b] = [store.puts[i - 1] as ConnectionRecord, store.puts[i] as ConnectionRecord]
      expect(b.generation).toBeGreaterThanOrEqual(a.generation)
      expect(b.policyRev).toBeGreaterThanOrEqual(a.policyRev)
    }
  })

  it('a record that fails its check is never put (the core refuses, the object answers internal)', async () => {
    const w = world()
    await prep(w)
    const before = w.raw(ID)
    // A settings value past the schema's bound: withPolicy builds it, the put's check refuses it.
    await expect(w.core(ID).updateConnection({ accountId: ID, ifRev: 1, settings: { plain_tools: 'x'.repeat(201) } })).rejects.toThrow('failed its check')
    expect(w.raw(ID)).toEqual(before)
  })
})

describe('a changed binding or credential: a new generation, and the credential dropped', () => {
  it('disconnect drops every credential and moves the generation; pause and settings move only policyRev', async () => {
    const w = world()
    await prep(w, 'helpdesk', binding(KEYED, { path: 'key' }))
    const ring = await parseKeyRing(w.ringJson)
    if (!ring.ok) throw new Error('ring')
    const key = await seal(ring.ring, ID, 'key', 'sk_test_canary')
    w.store(ID).put('record', { ...(w.raw(ID) as ConnectionRecord), key, generation: 2, state: 'needs_review' })
    expect(await w.core(ID).setPaused(ID, true)).toEqual({ ok: true, value: { paused: true } })
    expect(w.raw(ID)).toMatchObject({ generation: 2, policyRev: 2, paused: true, key })
    expect(await w.core(ID).updateConnection({ accountId: ID, ifRev: 2, settings: { plain_tools: 'yes' } })).toMatchObject({ ok: true, value: { generation: 2, policyRev: 3 } })
    expect(await w.core(ID).disconnect(ID)).toMatchObject({ ok: true, value: { generation: 3, revoked: true } })
    expect(w.raw(ID)).toMatchObject({ generation: 3, key: null, client: null, token: null, refresh: null, state: 'waiting_key' })
  })

  it('a stale ifRev changes nothing', async () => {
    const w = world()
    await prep(w)
    expect(await w.core(ID).updateConnection({ accountId: ID, ifRev: 7, settings: { plain_tools: 'on' } })).toMatchObject({ ok: false, error: { code: 'connect_stale' } })
    expect(w.raw(ID)).toMatchObject({ policyRev: 1, binding: { settings: {} } })
  })

  it('a key is sealed under its own field: it opens as nothing else', async () => {
    const ring = await parseKeyRing(ringJson(['k1'], 'k1'))
    if (!ring.ok) throw new Error('ring')
    const key = await seal(ring.ring, ID, 'key', 'sk_test_canary')
    expect(await open(ring.ring, ID, 'key', key)).toMatchObject({ ok: true, plaintext: 'sk_test_canary' })
    for (const other of ['token', 'refresh', 'client', 'pkce'] as const) expect((await open(ring.ring, ID, other, key)).ok).toBe(false)
  })
})

describe('version 1 and 2 records still read, and never mix with a connection\'s', () => {
  async function legacy(v: 1 | 2): Promise<{ w: ConnWorld; accountId: string; record: SignInRecord }> {
    const w = world()
    const ring = await parseKeyRing(w.ringJson)
    if (!ring.ok) throw new Error('ring')
    const accountId = v === 1 ? 'shopify' : 'slack'
    const token = await seal(ring.ring, accountId, 'token', 'tok-legacy')
    const base: SignInRecord = { v, accountId, state: 'active', generation: 4, token, refresh: null, obtainedAtMs: w.clock.ms, expiresAtMs: w.clock.ms + 3_600_000, scopes: ['read_orders'], failures: 0, lastError: null }
    const record: SignInRecord = v === 1 ? base : { ...base, paused: false, connectedBy: 'mem_1', connectedAtMs: w.clock.ms, revokeFailedAtMs: null }
    w.store(accountId).put('record', record)
    return { w, accountId, record }
  }

  for (const v of [1, 2] as const) {
    it(`a v${v} record reads: status, and key rotation re-seals it`, async () => {
      const { w, accountId, record } = await legacy(v)
      expect(w.core(accountId).status(accountId)).toMatchObject({ ok: true, value: { accountId, state: 'active', kid: 'k1', scopes: ['read_orders'] } })
      w.ringJson = ringJson(['k1', 'k2'], 'k2', new Map([['k1', JSON.parse(w.ringJson).keys.k1]]))
      expect(await w.core(accountId).reencrypt(accountId)).toMatchObject({ ok: true, value: { kid: 'k2', changed: true } })
      expect(w.raw(accountId)).toMatchObject({ v, generation: record.generation, state: 'active' })
    })

    it(`a v${v} object refuses every connection method and keeps its record`, async () => {
      const { w, accountId, record } = await legacy(v)
      const core = w.core(accountId)
      expect(await core.prepareConnection({ accountId: ID, slug: 'helpdesk', binding: binding(), memberId: 'm' })).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
      expect(await core.removeConnection(ID)).toMatchObject({ ok: false })
      expect(await core.getConnection(ID)).toMatchObject({ ok: false })
      expect(await core.connectionCall(ID, { kind: 'list' })).toMatchObject({ ok: false, sent: 'no' })
      expect(w.raw(accountId)).toEqual(record)
    })
  }

  it('a connection\'s object refuses every v1 and v2 path, and none of them writes', async () => {
    const w = world()
    await prep(w)
    const before = w.raw(ID)
    const core = w.core(ID)
    expect(await core.query({ accountId: ID, document: '{ shop { currencyCode } }', apiVersion: '2026-10' })).toMatchObject({ ok: false, error: { code: 'not_configured' } })
    expect(await core.warm(ID)).toMatchObject({ ok: false, error: { code: 'not_configured' } })
    expect(await core.slackChannelInfo(ID, 'C123')).toMatchObject({ ok: false, error: { code: 'not_configured' } })
    expect(await core.ready(ID)).toEqual({ ok: true, value: { ready: false, code: 'not_configured' } })
    expect(await core.accountStatus(ID)).toMatchObject({ ok: true, value: { kind: 'mcp_runtime', state: 'active', paused: false, connectedBy: firstAdmin.memberId } })
    expect(w.raw(ID)).toEqual(before)
    // A v1 or v2 path that slipped past its gate fails loud on a v3 record (the object answers internal) and writes nothing.
    w.store('shopify').put('record', before)
    expect(() => w.core('shopify').status('shopify')).toThrow('connection record')
    expect(w.raw('shopify')).toEqual(before)
  })
})

describe('the new methods: scope and actor', () => {
  const ref = { actor: firstAdmin, accountId: ID }
  const CALLS: Record<string, (deps: ReturnType<ConnWorld['deps']>, scope: CallerScope) => Promise<unknown>> = {
    detectConnection: (d, s) => G.detectConnection(d, s, { actor: firstAdmin, url: KEYED }),
    prepareConnection: (d, s) => G.prepareConnection(d, s, { actor: firstAdmin, slug: 'helpdesk', binding: binding() }),
    getConnection: (d, s) => G.getConnection(d, s, ref),
    updateConnection: (d, s) => G.updateConnection(d, s, { ...ref, ifRev: 1 }),
    setTrusted: (d, s) => G.setTrusted(d, s, { ...ref, trusted: true, ifRev: 1 }),
    startConnectionSignIn: (d, s) => G.startConnectionSignIn(d, s, ref),
    setConnectionCredential: (d, s) => G.setConnectionCredential(d, s, { ...ref, credential: { kind: 'key', key: 'sk_test_canary' } }),
    checkConnection: (d, s) => G.checkConnection(d, s, ref),
    listConnectionTools: (d, s) => G.listConnectionTools(d, s, ref),
    confirmConnectionTools: (d, s) => G.confirmConnectionTools(d, s, { ...ref, generation: 1, ifRev: 1, tools: [{ name: 'notes_search', defHash: 'a'.repeat(64), mode: 'read' }] }),
    applyConnectionDefaults: (d, s) => G.applyConnectionDefaults(d, s, { ...ref, generation: 1, ifRev: 1, tools: [{ name: 'notes_search', defHash: 'a'.repeat(64) }] }),
    removeConnection: (d, s) => G.removeConnection(d, s, ref),
    listConnections: (d, s) => G.listConnections(d, s),
    listWriteTools: (d, s) => G.listWriteTools(d, s),
    refreshConnectionIcon: (d, s) => G.refreshConnectionIcon(d, s, ref),
    connectionIcon: (d, s) => G.connectionIcon(d, s, { ...ref, hash: '0123456789abcdef' }),
    reencryptConnections: (d, s) => G.reencryptConnections(d, s),
    teardownConnections: (d, s) => G.teardownConnections(d, s),
  }

  it('lists every function connections/gateway.ts exports', () => {
    expect(Object.keys(CALLS).sort()).toEqual(Object.keys(G).filter(k => typeof (G as Record<string, unknown>)[k] === 'function').sort())
  })

  for (const [name, call] of Object.entries(CALLS)) {
    it(`${name}: a run scope is refused before any object is asked`, async () => {
      const w = world()
      expect(await call(w.deps(), run)).toEqual({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: scope' } })
      expect(await call(w.deps(), { kind: 'server' } as CallerScope)).toEqual({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: scope' } })
      expect(w.calls).toEqual([])
    })
  }

  it('with no object operation registered, a credential save answers not_built and echoes nothing', async () => {
    const w = world()
    // In this world no object operations are registered, so the object answers `not_built` for the one it runs as.
    const r = await CALLS.setConnectionCredential!(w.deps(), server)
    expect(r).toEqual({ ok: false, error: { code: 'not_built', message: 'not built yet: credentialSet' } })
    expect(JSON.stringify(r)).not.toContain('sk_test_canary')
    expect(await G.setTrusted(w.deps(), server, { junk: true } as never)).toEqual({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: req' } })
  })

  it('an Admin prepares, reads, changes and removes a connection (who may call is the product\'s matrix)', async () => {
    const w = world()
    const asAdmin = { actor: admin, accountId: 'mcp:other' }
    expect(await G.prepareConnection(w.deps(), server, { actor: admin, slug: 'other', binding: binding() })).toMatchObject({ ok: true, value: { accountId: 'mcp:other' } })
    expect(w.raw('mcp:other')).toMatchObject({ preparedBy: admin.memberId })
    expect(await G.getConnection(w.deps(), server, asAdmin)).toMatchObject({ ok: true, value: { accountId: 'mcp:other' } })
    expect(await G.updateConnection(w.deps(), server, { ...asAdmin, ifRev: 1, settings: { plain_tools: 'on' } })).toMatchObject({ ok: true, value: { policyRev: 2 } })
    expect(await G.removeConnection(w.deps(), server, asAdmin)).toMatchObject({ ok: true })
    expect(w.raw('mcp:other')).toMatchObject({ removed: true })
  })

  it('an actor of no known kind is refused before anything is read', async () => {
    const w = world()
    await prep(w)
    const refused = { ok: false, error: { code: 'invalid_args', message: 'invalid arguments: req' } }
    expect(await G.getConnection(w.deps(), server, { actor: { kind: 'member', memberId: 'mem_1' }, accountId: ID } as never)).toEqual(refused)
    expect(await G.removeConnection(w.deps(), server, { actor: { kind: 'member', memberId: 'mem_1' }, accountId: ID } as never)).toEqual(refused)
    expect(w.raw(ID)).toMatchObject({ removed: false })
  })

  it('prepare refuses a compiled connector\'s name, a private address, a connector transport and a key path with no key place', async () => {
    const w = world()
    // A compiled connector named `notes` (the hub's own names are the schema's reserved slugs).
    w.modules = [...w.modules, { ...fixtureConnector, id: 'notes', accountId: 'notes:space', tools: [] }]
    expect(await G.prepareConnection(w.deps(), server, { actor: firstAdmin, slug: 'notes', binding: binding() })).toEqual({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: slug' } })
    expect(w.stores.has('mcp:notes')).toBe(false)
    expect(await G.prepareConnection(w.deps(), server, { actor: firstAdmin, slug: 'helpdesk', binding: binding('https://10.0.0.7/mcp') })).toMatchObject({ ok: false, error: { message: 'invalid arguments: destination_address' } })
    expect(await G.prepareConnection(w.deps(), server, { actor: firstAdmin, slug: 'helpdesk', binding: { transport: 'connector', connector: 'rest-fixture', settings: {} } })).toMatchObject({ ok: false, error: { code: 'not_built' } })
    expect(await G.prepareConnection(w.deps(), server, { actor: firstAdmin, slug: 'helpdesk', binding: { ...binding(KEYED, { path: 'key' }), key: undefined } as never })).toMatchObject({ ok: false, error: { message: 'invalid arguments: key' } })
    expect(w.stores.has(ID)).toBe(false)
  })
})

describe('pause and disconnect (routes 71, 72) take a connection\'s account id', () => {
  it('pause bumps policyRev; disconnect drops the credential; both through the existing gateway functions', async () => {
    const w = world()
    await prep(w)
    const legacyDeps = { registry: w.deps().registry, isConfigured: () => true, signIn: (id: string) => w.core(id) as never }
    expect(await gatewaySetPaused(legacyDeps, server, ID, true)).toEqual({ ok: true, value: { paused: true } })
    expect(w.raw(ID)).toMatchObject({ paused: true, policyRev: 2 })
    expect(await gatewayDisconnect(legacyDeps, server, ID)).toEqual({ ok: true, value: { revoked: true } })
    expect(w.raw(ID)).toMatchObject({ generation: 2 })
    expect(await gatewaySetPaused(legacyDeps, run, ID, false)).toMatchObject({ ok: false, error: { message: 'invalid arguments: scope' } })
  })
})

describe('key rotation and teardown walk the index', () => {
  it('rotation re-seals every listed connection\'s envelopes; teardown removes every listed connection', async () => {
    const w = world()
    const ring1 = await parseKeyRing(w.ringJson)
    if (!ring1.ok) throw new Error('ring')
    for (const slug of ['alpha', 'beta']) {
      await prep(w, slug, binding(KEYED, { path: 'key' }))
      const id = `mcp:${slug}`
      w.store(id).put('record', { ...(w.raw(id) as ConnectionRecord), key: await seal(ring1.ring, id, 'key', `sk_${slug}`) })
    }
    w.ringJson = ringJson(['k1', 'k2'], 'k2', new Map([['k1', JSON.parse(w.ringJson).keys.k1]]))
    const rotated = await G.reencryptConnections(w.deps(), server)
    expect(rotated).toEqual({ ok: true, value: [{ accountId: 'mcp:alpha', kid: 'k2', changed: true, code: null }, { accountId: 'mcp:beta', kid: 'k2', changed: true, code: null }] })
    const ring2 = await parseKeyRing(w.ringJson)
    if (!ring2.ok) throw new Error('ring')
    expect(await open(ring2.ring, 'mcp:alpha', 'key', (w.raw('mcp:alpha') as ConnectionRecord).key!)).toMatchObject({ ok: true, plaintext: 'sk_alpha', kid: 'k2' })
    // Re-sealing isn't a credential change: the generation stays.
    expect(w.raw('mcp:alpha')).toMatchObject({ generation: 1 })

    const torn = await G.teardownConnections(w.deps(), server)
    expect(torn).toEqual({ ok: true, value: [{ accountId: 'mcp:alpha', revoked: true, code: null }, { accountId: 'mcp:beta', revoked: true, code: null }] })
    expect((await w.core(INDEX_OBJECT).indexList())).toEqual({ ok: true, value: [] })
    expect(w.raw('mcp:alpha')).toMatchObject({ removed: true })
    expect(w.raw('mcp:beta')).toMatchObject({ removed: true })
  })
})

describe('prepare and the compiled tools\' names', () => {
  it('a slug that starts a compiled tool\'s name is refused; one that only begins like it is taken', async () => {
    const w = world()
    expect(await prep(w, 'orders')).toEqual({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: slug' } })
    expect(await prep(w, 'ordersdesk')).toMatchObject({ ok: true })
  })
})

describe('remove of a lost object', () => {
  it('a prepare that lands between the object\'s answer and the unlisting stays listed, whoever removes', async () => {
    const w = world()
    await prep(w)
    w.stores.delete(ID)
    w.evict(ID)
    let landed = false
    w.around = async (_a, method, call) => {
      if (method === 'indexRemove' && !landed) {
        landed = true
        expect(await G.prepareConnection(w.deps(), server, { actor: firstAdmin, slug: 'helpdesk', binding: binding(), personal: true })).toMatchObject({ ok: true })
      }
      return call()
    }
    expect(await G.removeConnection(w.deps(), server, { actor: admin, accountId: ID })).toEqual({ ok: true, value: { revoked: true, generation: 0 } })
    expect(landed).toBe(true)
    expect(await w.core(INDEX_OBJECT).indexList()).toMatchObject({ ok: true, value: [{ accountId: ID, generation: 1 }] })
  })
})

describe('round 1 fixes', () => {
  const ENV = (kid = 'k1') => ({ kid, iv: 'aaaaaaaaaaaaaaaa', ct: 'bbbbbbbbbbbbbbbbbbbbbbbb' })

  it('Neon #3: an operation on a paused connection works; a call\'s own commit on it is refused', async () => {
    const w = world()
    w.ops = {
      trust: async ctx => {
        const r = ctx.read()!
        const next = ctx.commit({ generation: r.generation, policyRev: r.policyRev, state: r.state }, x => ({ ...x, trusted: true, policyRev: x.policyRev + 1 }))
        return next ? { ok: true, value: { trusted: next.trusted } } : { ok: false, error: { code: 'connect_stale', message: 'connect superseded by a newer change' } }
      },
    }
    await prep(w)
    await w.core(ID).setPaused(ID, true)
    expect(await w.core(ID).connectionOp(ID, 'trust', {})).toEqual({ ok: true, value: { trusted: true } })
    expect(w.raw(ID)).toMatchObject({ paused: true, trusted: true })
    // A call's commit (afterCall) still stops on pause: the list runs unpaused, the pause lands before afterCall commits.
    await w.core(ID).setPaused(ID, false)
    let committed: unknown = 'not asked'
    w.hooks.afterCall = async ctx => {
      await w.core(ID).setPaused(ID, true)
      committed = ctx.commit(x => ({ ...x, lastError: null }))
      return ctx.result
    }
    await w.core(ID).connectionCall(ID, { kind: 'list' })
    expect(committed).toBeNull()
  })

  it('an operation on a record its prepare never listed is refused, and works once listed', async () => {
    const w = world()
    w.ops = { echo: async () => ({ ok: true, value: 'ran' }) }
    await w.core(ID).prepareConnection({ accountId: ID, slug: 'helpdesk', binding: binding(), memberId: 'm' })
    expect(await w.core(ID).connectionOp(ID, 'echo', {})).toEqual({ ok: false, error: { code: 'not_configured', message: 'connector not configured: unlisted' } })
    await prep(w)
    expect(await w.core(ID).connectionOp(ID, 'echo', {})).toEqual({ ok: true, value: 'ran' })
  })

  it('an operation\'s sender is the guarded hop over the record\'s binding, never the raw upstream', async () => {
    const w = world()
    const sent: string[] = []
    w.upstream = async req => (sent.push(req.url), new Response('{}'))
    w.ops = {
      probe: async ctx => {
        const out = []
        out.push(await ctx.send({ purpose: 'mcp', url: KEYED, cls: 'key', method: 'POST', body: '{}' }))
        out.push(await ctx.send({ purpose: 'metadata', url: KEYED, cls: 'key', method: 'GET' }))
        out.push(await ctx.send({ purpose: 'mcp', url: 'https://evil.example.net/mcp', cls: 'none', method: 'GET' }))
        out.push(await ctx.send({ purpose: 'mcp', url: KEYED, cls: 'key', method: 'POST', headers: { 'X-Forwarded-For': '1.2.3.4' } }))
        return { ok: true, value: out.map(o => (o.ok ? 'sent' : o.refusal)) }
      },
    }
    await prep(w, 'helpdesk', binding(KEYED, { path: 'key' }))
    expect(await w.core(ID).connectionOp(ID, 'probe', {})).toEqual({ ok: true, value: ['sent', 'class', 'not_listed', 'never_sent'] })
    expect(sent).toEqual([KEYED])
  })

  it('Neon #4: the walks visit every connection, report a thrown or refused one in its row, and never stop early', async () => {
    const w = world()
    for (const slug of ['alpha', 'beta', 'gamma']) await prep(w, slug)
    w.around = async (accountId, method, call) => {
      if (accountId === 'mcp:beta' && (method === 'reencrypt' || method === 'removeConnection')) throw new Error('object down')
      return call()
    }
    const rotated = await G.reencryptConnections(w.deps(), server)
    expect(rotated.ok && rotated.value.map(r => [r.accountId, r.code])).toEqual([['mcp:alpha', null], ['mcp:beta', 'internal'], ['mcp:gamma', null]])
    const torn = await G.teardownConnections(w.deps(), server)
    expect(torn.ok && torn.value.map(r => [r.accountId, r.code])).toEqual([['mcp:alpha', null], ['mcp:beta', 'internal'], ['mcp:gamma', null]])
    expect(w.raw('mcp:gamma')).toMatchObject({ removed: true })
    expect(w.raw('mcp:beta')).toMatchObject({ removed: false })
  })

  it('a request for another account never reads or replaces this object\'s record; a write that goes back is refused', async () => {
    const w = world()
    await prep(w)
    const before = w.raw(ID)
    const core = w.core(ID)
    await expect(core.prepareConnection({ accountId: 'mcp:other', slug: 'other', binding: binding(), memberId: 'm' })).rejects.toThrow('another account')
    await expect(core.removeConnection('mcp:other')).rejects.toThrow('another account')
    await expect(core.connectionCall('mcp:other', { kind: 'list' })).rejects.toThrow('another account')
    expect(w.raw(ID)).toEqual(before)
    // The change, not only the shape: a generation going back, a removed slug coming back in its tombstone's generation,
    // a listed record unlisted. A removed slug comes back only past its tombstone.
    const r = before as ConnectionRecord
    expect(checkTransition(r, { ...r, generation: r.generation - 1 }).ok).toBe(false)
    expect(checkTransition({ ...r, removed: true, reason: 'removed', removedAtMs: 0, revoked: true } as never, { ...r }).ok).toBe(false)
    expect(checkTransition({ ...r, removed: true, reason: 'removed', removedAtMs: 0, revoked: true } as never, { ...r, generation: r.generation + 1 }).ok).toBe(true)
    expect(checkTransition(r, { ...r, listed: false }).ok).toBe(false)
    expect(checkTransition(r, { ...r, accountId: 'mcp:other', slug: 'other' }).ok).toBe(false)
    expect(checkTransition(r, { ...r, policyRev: r.policyRev + 1 }).ok).toBe(true)
    // And through the core: an operation that writes a generation back is refused, the record kept.
    await w.core(ID).updateConnection({ accountId: ID, ifRev: r.policyRev, settings: { plain_tools: 'on' } })
    const now = w.raw(ID) as ConnectionRecord
    w.ops = { back: async ctx => ({ ok: true, value: ctx.commit({ generation: now.generation, policyRev: now.policyRev, state: now.state }, x => ({ ...x, policyRev: 1 })) }) }
    w.evict(ID) // a core built after the change takes the new ops
    await expect(w.core(ID).connectionOp(ID, 'back', {})).rejects.toThrow('failed its check')
    expect(w.raw(ID)).toEqual(now)
  })

  it('rotation re-seals every envelope (refresh included); disconnect drops all four; status names a refresh-only kid', async () => {
    const w = world()
    await prep(w, 'helpdesk', binding(KEYED, { path: 'key' }))
    const ring1 = await parseKeyRing(w.ringJson)
    if (!ring1.ok) throw new Error('ring')
    const sealed = { key: await seal(ring1.ring, ID, 'key', 'k'), client: await seal(ring1.ring, ID, 'client', 'c'), token: await seal(ring1.ring, ID, 'token', 't'), refresh: await seal(ring1.ring, ID, 'refresh', 'r') }
    w.store(ID).put('record', { ...(w.raw(ID) as ConnectionRecord), ...sealed })
    w.ringJson = ringJson(['k1', 'k2'], 'k2', new Map([['k1', JSON.parse(w.ringJson).keys.k1]]))
    expect(await w.core(ID).reencrypt(ID)).toEqual({ ok: true, value: { kid: 'k2', changed: true } })
    const after = w.raw(ID) as ConnectionRecord
    for (const f of ['key', 'client', 'token', 'refresh'] as const) expect(after[f]!.kid, f).toBe('k2')
    w.store(ID).put('record', { ...after, key: null, client: null, token: null, refresh: ENV('k9') })
    expect(w.core(ID).status(ID)).toMatchObject({ ok: true, value: { kid: 'k9' } })
    w.store(ID).put('record', { ...after })
    expect(await w.core(ID).disconnect(ID)).toMatchObject({ ok: true })
    expect(w.raw(ID)).toMatchObject({ key: null, client: null, token: null, refresh: null })
  })

  it('abandon never takes a record that holds a credential', async () => {
    const w = world()
    await w.core(ID).prepareConnection({ accountId: ID, slug: 'helpdesk', binding: binding(KEYED, { path: 'key' }), memberId: 'm' })
    for (const f of ['key', 'client', 'token', 'refresh'] as const) {
      const base = w.raw(ID) as ConnectionRecord
      w.store(ID).put('record', { ...base, key: null, client: null, token: null, refresh: null, [f]: ENV() })
      expect(await w.core(ID).abandonConnection(ID, base.generation), f).toEqual({ ok: true, value: { abandoned: false } })
      expect(w.raw(ID)).toMatchObject({ removed: false })
    }
  })

  it('a v1 record for a connection account is never written by a v1 path (the alarm\'s grant included)', async () => {
    const w = world()
    const v1: SignInRecord = { v: 1, accountId: ID, state: 'active', generation: 1, token: null, refresh: null, obtainedAtMs: null, expiresAtMs: null, scopes: [], failures: 0, lastError: null }
    w.store(ID).put('record', v1)
    await w.core(ID).alarm()
    expect(w.raw(ID)).toEqual(v1)
  })
})

describe('a record stored before the Admin\'s hand-off went (it holds `adminMaySignIn`) still loads and writes', () => {
  /** A prepared record, then stored again with one extra key, as an older hub wrote it. */
  async function withExtra(extra: Record<string, unknown>): Promise<ConnWorld> {
    const w = world()
    w.ops = { ...objectOps }
    await prep(w)
    w.store(ID).put('record', { ...(w.raw(ID) as ConnectionRecord), ...extra })
    return w
  }
  const reseed = (w: ConnWorld) => w.store(ID).put('record', { ...(w.raw(ID) as ConnectionRecord), adminMaySignIn: true })

  it('the view omits it; pause, settings, trust and remove succeed, policyRev moves, and the key is gone once written', async () => {
    const w = await withExtra({ adminMaySignIn: true })
    const view = await G.getConnection(w.deps(), server, { actor: firstAdmin, accountId: ID })
    expect(view).toMatchObject({ ok: true, value: { accountId: ID, policyRev: 1 } })
    expect(view.ok && view.value).not.toHaveProperty('adminMaySignIn')

    expect(await w.core(ID).setPaused(ID, true)).toEqual({ ok: true, value: { paused: true } })
    expect(w.raw(ID)).toMatchObject({ paused: true, policyRev: 2 })
    expect(w.raw(ID)).not.toHaveProperty('adminMaySignIn')

    reseed(w)
    expect(await w.core(ID).updateConnection({ accountId: ID, ifRev: 2, settings: { plain_tools: 'yes' } })).toMatchObject({ ok: true, value: { policyRev: 3 } })
    expect(w.raw(ID)).not.toHaveProperty('adminMaySignIn')

    reseed(w)
    expect(await G.setTrusted(w.deps(), server, { actor: firstAdmin, accountId: ID, trusted: true, ifRev: 3 })).toEqual({ ok: true, value: { trusted: true, policyRev: 4 } })
    expect(w.raw(ID)).toMatchObject({ trusted: true, policyRev: 4 })
    expect(w.raw(ID)).not.toHaveProperty('adminMaySignIn')

    reseed(w)
    expect(await w.core(ID).removeConnection(ID)).toMatchObject({ ok: true, value: { revoked: true, generation: 2 } })
    expect(w.raw(ID)).toMatchObject({ removed: true, reason: 'removed', policyRev: 5 })
    expect(checkRecord(w.raw(ID) as ConnectionRecord)).toEqual({ ok: true })
  })

  it('any other unexpected key is still refused on write, the stored record untouched', async () => {
    const w = await withExtra({ adminMayDelete: true })
    const before = w.raw(ID)
    await expect(w.core(ID).setPaused(ID, true)).rejects.toThrow('failed its check')
    await expect(w.core(ID).updateConnection({ accountId: ID, ifRev: 1, settings: { plain_tools: 'yes' } })).rejects.toThrow('failed its check')
    expect(w.raw(ID)).toEqual(before)
  })
})
