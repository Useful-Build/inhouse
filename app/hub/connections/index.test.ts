// The connections index and the gateway's prepare, list and remove, over in-memory objects.
// Ways it could go wrong, written first: the index written before the record (a crash between them lists an id whose
// object holds nothing); parallel prepares passing the cap of 20; a prepare racing a remove leaving a
// removed connection listed for good; a crash leaving something listed that a remove can't clear; a removed slug
// prepared again with its generation starting over (a plant: "a generation reused after remove and prepare"), so a write
// approved for the removed connection would still hold on the new one; a late remove's unlisting taking out the newer
// prepare's entry.
import { describe, expect, it, vi } from 'vitest'
import { fc, test } from '@fast-check/vitest'
import { CONNECTION_CAPS, type ConnectionBindingInput } from '../index/contract'
import { createMcpFixtures } from '../../test/upstreams/mcp/index'
import { getConnection, listConnections, prepareConnection, removeConnection } from './gateway'
import { INDEX_OBJECT } from './index'
import { isStoredConnection, type StoredConnection } from './record'
import { writeTool } from './write'
import { binding, ConnWorld, deferred, firstAdmin, KEYED, OPEN, server } from './testing/kit'
import { signinDestinations } from '../oauth/testing/flow-kit'

const world = () => new ConnWorld(createMcpFixtures().fetch)
const prep = (w: ConnWorld, slug: string, b = binding()) => prepareConnection(w.deps(), server, { actor: firstAdmin, slug, binding: b })
const remove = (w: ConnWorld, slug: string) => removeConnection(w.deps(), server, { actor: firstAdmin, accountId: `mcp:${slug}` })
const listedIds = (w: ConnWorld) => (w.core(INDEX_OBJECT).indexList() as Promise<{ ok: true; value: { accountId: string }[] }>).then(r => r.value.map(e => e.accountId))
const liveIds = (w: ConnWorld) => [...w.stores.keys()].filter(id => id !== INDEX_OBJECT).filter(id => {
  const raw = w.raw(id)
  return isStoredConnection(raw) && !raw.removed
}).sort()

/** The index's invariant at any moment: every listed id's object holds a v3 record (live, or a tombstone a remove clears). */
async function everyListedHasARecord(w: ConnWorld): Promise<void> {
  for (const id of await listedIds(w)) expect(isStoredConnection(w.raw(id)), `${id} is listed with no record`).toBe(true)
}

const hold = () => ({ at: deferred(), release: deferred() })
/** Holds the nth call (1-based) of `method` on `accountId` until released; `at` resolves when it is reached. */
function gates(w: ConnWorld, holds: Record<string, { at: ReturnType<typeof deferred<void>>; release: ReturnType<typeof deferred<void>> }>, before: Record<string, () => Promise<unknown>> = {}) {
  const seen = new Map<string, number>()
  w.around = async (accountId, method, call) => {
    const k = `${accountId}.${method}`
    const n = (seen.get(k) ?? 0) + 1
    seen.set(k, n)
    const key = `${k}#${n}`
    if (before[key]) await before[key]!()
    const hold = holds[key]
    if (hold) {
      hold.at.resolve()
      await hold.release.promise
    }
    return call()
  }
}

describe('prepare, list, remove', () => {
  it('prepare writes the record, then the index; list shows it; remove tombstones it, then unlists it', async () => {
    const w = world()
    const p = await prep(w, 'helpdesk')
    expect(p).toMatchObject({ ok: true, value: { accountId: 'mcp:helpdesk', generation: 1, policyRev: 1, trusted: false, state: 'needs_review', paused: false } })
    const order = w.calls.filter(c => c.endsWith('.prepareConnection') || c.endsWith('.indexAdd'))
    expect(order).toEqual(['mcp:helpdesk.prepareConnection', `${INDEX_OBJECT}.indexAdd`])
    const listed = await listConnections(w.deps(), server)
    expect(listed.ok && listed.value.map(c => c.accountId)).toEqual(['mcp:helpdesk'])
    expect(await remove(w, 'helpdesk')).toEqual({ ok: true, value: { revoked: true, generation: 2 } })
    const removeOrder = w.calls.filter(c => c.endsWith('.removeConnection') || c.endsWith('.indexRemove'))
    expect(removeOrder).toEqual(['mcp:helpdesk.removeConnection', `${INDEX_OBJECT}.indexRemove`])
    expect(await listConnections(w.deps(), server)).toEqual({ ok: true, value: [] })
    expect(w.raw('mcp:helpdesk')).toMatchObject({ v: 4, removed: true, reason: 'removed', generation: 2 })
    expect(await getConnection(w.deps(), server, { actor: firstAdmin, accountId: 'mcp:helpdesk' })).toMatchObject({ ok: false, error: { code: 'unknown_tool' } })
  })

  it('a removed slug is prepared again past its tombstone, so its generation never goes back', async () => {
    const w = world()
    await prep(w, 'helpdesk')
    await remove(w, 'helpdesk')
    expect(w.raw('mcp:helpdesk')).toMatchObject({ removed: true, generation: 2 })
    const again = await prep(w, 'helpdesk')
    expect(again).toMatchObject({ ok: true, value: { accountId: 'mcp:helpdesk', generation: 3, trusted: false, state: 'needs_review' } })
    expect(w.raw('mcp:helpdesk')).toMatchObject({ removed: false, generation: 3, tools: [], key: null, token: null })
    expect(await listedIds(w)).toEqual(['mcp:helpdesk'])
  })

  test.prop([fc.array(fc.constantFrom('prepare', 'remove', 'disconnect'), { minLength: 1, maxLength: 12 })])(
    'whatever the order of prepares, removes and disconnects of one slug, each generation is new, and a write pinned to an earlier one never goes',
    async ops => {
      const w = world()
      const id = 'mcp:helpdesk'
      const seen: number[] = []
      for (const op of ops) {
        if (op === 'prepare') await prep(w, 'helpdesk')
        else if (op === 'remove') await remove(w, 'helpdesk')
        else await w.core(id).disconnect(id)
        const raw = w.raw(id) as StoredConnection | undefined
        if (raw === undefined) continue
        const last = seen.at(-1) ?? 0
        // A generation is only ever met again as itself (nothing happened); a change always moves it on.
        expect(raw.generation, op).toBeGreaterThanOrEqual(last)
        if (raw.generation !== last) seen.push(raw.generation)
      }
      const now = w.raw(id) as StoredConnection | undefined
      if (now === undefined || now.removed) return
      expect(await listedIds(w)).toEqual([id])
      // An approval made under any earlier generation (the removed connection's included) is refused before a send.
      let sent = 0
      for (const generation of seen.filter(g => g < now.generation)) {
        const r = await writeTool({
          record: { ...now, state: 'live' },
          request: { kind: 'write', tool: 'create_ticket', args: {}, expect: { generation, defHash: '0'.repeat(64), policyRev: now.policyRev, authority: 'approval' } },
          fence: undefined as never,
          send: async () => { sent++; return { ok: true, value: null as never } },
        })
        expect(r, `generation ${generation}`).toMatchObject({ ok: false, error: { code: 'definition_changed' }, sent: 'no' })
      }
      expect(sent).toBe(0)
    },
  )

  it('the same prepare twice is one connection; another binding on a prepared slug is refused', async () => {
    const w = world()
    const a = await prep(w, 'helpdesk')
    const b = await prep(w, 'helpdesk')
    expect(b).toEqual(a)
    expect(await prep(w, 'helpdesk', binding(undefined, { path: 'key' }))).toMatchObject({ ok: false, error: { message: 'invalid arguments: exists' } })
    expect(await listedIds(w)).toEqual(['mcp:helpdesk'])
  })

  it('a sign-in with no working login moves to an API key at the same endpoint and back while no key works; a live login, another endpoint or a working key back to a sign-in is refused', async () => {
    const w = world()
    const id = 'mcp:forge'
    const d = signinDestinations('std')
    const signin = { transport: 'https' as const, path: 'signin' as const, destinations: d, settings: {} }
    const key = (mcp = d.mcp): ConnectionBindingInput => ({ transport: 'https', path: 'key', destinations: { ...d, mcp }, key: { header: 'Authorization', prefix: 'Bearer ' }, settings: {} })
    const rebind = (b: ConnectionBindingInput, generation: number) => prepareConnection(w.deps(), server, { actor: firstAdmin, slug: 'forge', binding: b, rebind: { generation } })
    expect(await prep(w, 'forge', signin)).toMatchObject({ ok: true, value: { generation: 1, state: 'waiting_signin' } })
    // Live: the login works, so it is never dropped for a key.
    w.store(id).put('record', { ...(w.raw(id) as StoredConnection), state: 'live' })
    expect(await rebind(key(), 1)).toMatchObject({ ok: false, error: { message: 'invalid arguments: rebind' } })
    expect(w.raw(id)).toMatchObject({ generation: 1, state: 'live', binding: { path: 'signin' } })
    // Its login lost (Sign in again): the key path, a new generation, waiting for its key, with what it held revoked.
    const client = { kid: 'k1', iv: 'aaaaaaaaaaaaaaaa', ct: 'bbbbbbbbbbbbbbbbbbbbbbbb' }
    w.store(id).put('record', { ...(w.raw(id) as StoredConnection), state: 'sign_in_again', client })
    const revoked: unknown[] = []
    w.hooks.revoke = async x => { revoked.push(x.captured.client); return true }
    expect(await rebind(key(`${d.mcp}2`), 1)).toMatchObject({ ok: false, error: { message: 'invalid arguments: rebind' } })
    const moved = await rebind(key(), 1)
    expect(moved).toMatchObject({ ok: true, value: { accountId: id, generation: 2, state: 'waiting_key', path: 'key' } })
    expect(w.raw(id)).toMatchObject({ generation: 2, client: null, token: null, binding: { path: 'key', key: { header: 'Authorization', prefix: 'Bearer ' } } })
    expect(revoked).toEqual([client])
    // A key that works never moves back to a sign-in.
    w.store(id).put('record', { ...(w.raw(id) as StoredConnection), state: 'needs_review' })
    expect(await rebind(signin, 2)).toMatchObject({ ok: false, error: { message: 'invalid arguments: rebind' } })
    expect(w.raw(id)).toMatchObject({ generation: 2, binding: { path: 'key' } })
    // One still waiting for its key (the key was refused) goes back to the sign-in, a new generation, nothing held.
    w.store(id).put('record', { ...(w.raw(id) as StoredConnection), state: 'waiting_key' })
    expect(await rebind(key(), 2)).toMatchObject({ ok: false, error: { message: 'invalid arguments: rebind' } })
    // The way back keeps the sign-in addresses it had: other addresses at the same endpoint are refused.
    expect(await rebind({ ...signin, destinations: signinDestinations('reg-only', { mcp: d.mcp }) }, 2)).toMatchObject({ ok: false, error: { message: 'invalid arguments: rebind' } })
    expect(await rebind(signin, 2)).toMatchObject({ ok: true, value: { accountId: id, generation: 3, state: 'waiting_signin', path: 'signin' } })
    expect(w.raw(id)).toMatchObject({ generation: 3, key: null, binding: { path: 'signin' } })
    // A connection that was a key from the start (no sign-in addresses) never turns into a sign-in this way.
    expect(await prep(w, 'keyonly', binding(undefined, { path: 'key' }))).toMatchObject({ ok: true, value: { generation: 1, state: 'waiting_key' } })
    const asSignin = { transport: 'https' as const, path: 'signin' as const, destinations: { ...d, mcp: OPEN }, settings: {} }
    expect(await prepareConnection(w.deps(), server, { actor: firstAdmin, slug: 'keyonly', binding: asSignin, rebind: { generation: 1 } })).toMatchObject({ ok: false, error: { message: 'invalid arguments: rebind' } })
  })

  it('new sign-in details move a sign-in connection to a new generation under the same slug; anything else is refused', async () => {
    const w = world()
    const id = 'mcp:notes'
    const signin = (d: ReturnType<typeof signinDestinations>) => ({ transport: 'https' as const, path: 'signin' as const, destinations: d, settings: {} })
    const before = signinDestinations('std')
    const after = signinDestinations('reg-only', { mcp: before.mcp })
    const rebind = (b: ConnectionBindingInput, generation: number, slug = 'notes') => prepareConnection(w.deps(), server, { actor: firstAdmin, slug, binding: b, rebind: { generation } })
    const first = await prep(w, 'notes', signin(before))
    expect(first).toMatchObject({ ok: true, value: { generation: 1 } })
    w.store(id).put('record', { ...(w.raw(id) as StoredConnection), state: 'live' })
    // Refused: another generation than the one reviewed, another endpoint, a slug with no connection, an open connection.
    expect(await rebind(signin(after), 0)).toMatchObject({ ok: false, error: { code: 'connect_stale' } })
    expect(await rebind(signin({ ...after, mcp: `${before.mcp}2` }), 1)).toMatchObject({ ok: false, error: { message: 'invalid arguments: rebind' } })
    expect(await rebind(signin(after), 1, 'nothing')).toMatchObject({ ok: false, error: { code: 'unknown_tool' } })
    expect((await prep(w, 'open')).ok).toBe(true)
    expect(await rebind(binding(), 1, 'open')).toMatchObject({ ok: false, error: { message: 'invalid arguments: rebind' } })
    expect(w.raw(id)).toMatchObject({ generation: 1, state: 'live' })
    // The reviewed generation: the new details, a new generation, nothing signed in, still listed; what the old sign-in
    // held is revoked at the old details, once.
    const token = { kid: 'k1', iv: 'aaaaaaaaaaaaaaaa', ct: 'bbbbbbbbbbbbbbbbbbbbbbbb' }
    w.store(id).put('record', { ...(w.raw(id) as StoredConnection), token })
    const revokedAt: unknown[] = []
    w.hooks.revoke = async x => { revokedAt.push([x.binding.destinations, x.captured.token]); return true }
    const moved = await rebind(signin(after), 1)
    expect(moved).toMatchObject({ ok: true, value: { accountId: id, generation: 2, state: 'waiting_signin' } })
    expect(w.raw(id)).toMatchObject({ generation: 2, token: null, refresh: null, client: null, binding: { destinations: after } })
    expect(revokedAt).toEqual([[before, token]])
    expect(await listedIds(w)).toEqual([id, 'mcp:open'].sort())
    // The same details again answer the record as it is; a write approved under the old details is refused unsent.
    expect(await rebind(signin(after), 2)).toEqual(moved)
    expect(revokedAt).toHaveLength(1)
    let sent = 0
    const r = await writeTool({
      record: { ...(w.raw(id) as StoredConnection & { removed: false }), state: 'live' },
      request: { kind: 'write', tool: 'create_ticket', args: {}, expect: { generation: 1, defHash: '0'.repeat(64), policyRev: 1, authority: 'approval' } },
      fence: undefined as never,
      send: async () => { sent++; return { ok: true, value: null as never } },
    })
    expect(r).toMatchObject({ ok: false, error: { code: 'definition_changed' }, sent: 'no' })
    expect(sent).toBe(0)
  })

  it('two connections to the same address are two connections: each lists its tools, and removing one leaves the other working', async () => {
    const w = world()
    expect((await prep(w, 'deska')).ok).toBe(true)
    expect((await prep(w, 'deskb')).ok).toBe(true)
    const list = async (id: string) => {
      const r = await w.core(id).connectionCall(id, { kind: 'list' })
      return r.ok && r.value.kind === 'list' ? r.value.tools.map(t => t.name) : r
    }
    const a = await list('mcp:deska')
    expect(Array.isArray(a) && a.length > 0, JSON.stringify(a)).toBe(true)
    expect(await list('mcp:deskb')).toEqual(a)
    await remove(w, 'deska')
    expect(await listedIds(w)).toEqual(['mcp:deskb'])
    expect(await list('mcp:deskb')).toEqual(a)
  })

  it('20 connections a brand: the 21st is refused and lists nothing', async () => {
    const w = world()
    for (let i = 0; i < CONNECTION_CAPS.perBrand; i++) expect((await prep(w, `tool${i}`)).ok).toBe(true)
    expect(await prep(w, 'onemore')).toMatchObject({ ok: false, error: { message: 'invalid arguments: connections_cap' } })
    expect((await listedIds(w)).length).toBe(CONNECTION_CAPS.perBrand)
    expect(w.raw('mcp:onemore')).toMatchObject({ removed: true, reason: 'abandoned' })
  })

  it('a listed connection whose object is broken or throws is named unreadable; one holding no record is gone; the list still answers', async () => {
    const w = world()
    await prep(w, 'good')
    await prep(w, 'broken')
    await prep(w, 'throws')
    w.store('mcp:broken').put('record', { v: 3, kind: 'mcp_runtime', accountId: 'mcp:broken', junk: true })
    await w.core(INDEX_OBJECT).indexAdd({ accountId: 'mcp:missing', slug: 'missing', generation: 1 })
    await prep(w, 'refuses')
    w.around = async (accountId, method, call) => {
      if (accountId === 'mcp:throws' && method === 'connectionSummary') throw new Error('object unreachable')
      if (accountId === 'mcp:refuses' && method === 'connectionSummary') return { ok: false, error: { code: 'rate_limited', message: 'rate limited' } } as never
      return call()
    }
    const listed = await listConnections(w.deps(), server)
    expect(listed.ok && listed.value.map(c => ('unreadable' in c ? [c.accountId, c.unreadable] : [c.accountId, 'read']))).toEqual([
      ['mcp:broken', 'internal'], ['mcp:good', 'read'], ['mcp:refuses', 'rate_limited'], ['mcp:throws', 'internal'],
    ])
  })

  it('the objects are read at once, not one after another', async () => {
    const w = world()
    for (const s of ['aa', 'bb', 'cc']) await prep(w, s)
    const started: string[] = []
    const release = deferred()
    w.around = async (accountId, method, call) => {
      if (method === 'connectionSummary') {
        started.push(accountId)
        await release.promise
      }
      return call()
    }
    const p = listConnections(w.deps(), server)
    // Every summary is asked before any answers: a sequential walk would hold at the first.
    await vi.waitFor(() => expect(started.length).toBe(3))
    release.resolve()
    expect((await p).ok).toBe(true)
  })

  it('`only` asks that one object beside the index, never after it, and answers its entry as the full read does', async () => {
    const w = world()
    for (const s of ['aa', 'bb', 'cc']) await prep(w, s)
    const full = await listConnections(w.deps(), server)
    w.calls.length = 0
    const index = deferred()
    const summaryAsked = deferred()
    w.around = async (_a, method, call) => {
      if (method === 'indexList') await index.promise
      if (method === 'connectionSummary') summaryAsked.resolve()
      return call()
    }
    const p = listConnections(w.deps(), server, { only: 'mcp:bb' })
    // Asked while the index read is still held: a read that waited on the index would never get here.
    await summaryAsked.promise
    index.resolve()
    expect(await p).toEqual({ ok: true, value: full.ok ? full.value.filter(c => c.accountId === 'mcp:bb') : [] })
    expect([...w.calls].sort()).toEqual([`${INDEX_OBJECT}.indexList`, 'mcp:bb.connectionSummary'])
  })

  it('`only` answers nothing for a connection the index does not list, the index\'s refusal as it is, and refuses a malformed id', async () => {
    const w = world()
    await prep(w, 'aa')
    await prep(w, 'bb')
    // A record the index doesn't list (a prepare that stopped after its record, before the index): the full read leaves it out too.
    await w.core(INDEX_OBJECT).indexRemove('mcp:bb', null)
    const full = await listConnections(w.deps(), server)
    expect(full.ok && full.value.map(c => c.accountId)).toEqual(['mcp:aa'])
    expect(await listConnections(w.deps(), server, { only: 'mcp:bb' })).toEqual({ ok: true, value: [] })

    w.around = async (_a, method, call) => {
      if (method === 'indexList') return { ok: false, error: { code: 'rate_limited', message: 'rate limited' } } as never
      if (method === 'connectionSummary') throw new Error('object unreachable')
      return call()
    }
    // The summary asked beside it threw; the index's answer is the one returned, and nothing rejects unhandled.
    expect(await listConnections(w.deps(), server, { only: 'mcp:aa' })).toEqual({ ok: false, error: { code: 'rate_limited', message: 'rate limited' } })
    w.around = (_a, _m, call) => call()
    for (const only of ['shopify:main', 'mcp:', 42]) {
      expect(await listConnections(w.deps(), server, { only } as never)).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
    }
    expect(await listConnections(w.deps(), server, { only: 'mcp:aa', extra: true } as never)).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
  })

  it('`only` names its object unreadable as the full read does', async () => {
    const w = world()
    await prep(w, 'aa')
    w.around = async (_a, method, call) => {
      if (method === 'connectionSummary') throw new Error('object unreachable')
      return call()
    }
    expect(await listConnections(w.deps(), server, { only: 'mcp:aa' })).toEqual(await listConnections(w.deps(), server))
    expect(await listConnections(w.deps(), server, { only: 'mcp:aa' })).toEqual({ ok: true, value: [{ accountId: 'mcp:aa', unreadable: 'internal' }] })
  })
})

describe('the index under parallel prepares and removes', () => {
  test.prop([fc.scheduler(), fc.array(fc.tuple(fc.constantFrom('prepare', 'remove'), fc.integer({ min: 0, max: 24 })), { minLength: 1, maxLength: 40 })], { numRuns: 150 })(
    'never more than 20 listed; every listed id has a record at every step; once settled, listed is exactly the live records',
    async (s, ops) => {
      const w = world()
      w.around = async (_a, _m, call) => {
        await everyListedHasARecord(w)
        return s.schedule(Promise.resolve(), 'object call').then(call)
      }
      const running = ops.map(([op, n]) => (op === 'prepare' ? prep(w, `tool${n}`) : remove(w, `tool${n}`)))
      await s.waitFor(Promise.all(running))
      await everyListedHasARecord(w)
      const listed = await listedIds(w)
      expect(listed.length).toBeLessThanOrEqual(CONNECTION_CAPS.perBrand)
      expect(listed.sort()).toEqual(liveIds(w))
    },
  )

  // With disconnects in the mix, prepare's stale branch (settleMovedRecord) runs under the same
  // interleavings. Once settled: every live record marked listed is in the index, and nothing listed is a removed slug.
  test.prop([fc.scheduler(), fc.array(fc.tuple(fc.constantFrom('prepare', 'remove', 'disconnect'), fc.integer({ min: 0, max: 5 })), { minLength: 1, maxLength: 30 })], { numRuns: 150 })(
    'with disconnects: no live listed record missing from the index, no entry left for a removed slug',
    async (s, ops) => {
      const w = world()
      w.around = async (_a, _m, call) => {
        await everyListedHasARecord(w)
        return s.schedule(Promise.resolve(), 'object call').then(call)
      }
      const running = ops.map(([op, n]) => {
        const id = `mcp:tool${n}`
        if (op === 'prepare') return prep(w, `tool${n}`)
        if (op === 'remove') return remove(w, `tool${n}`)
        return s.schedule(Promise.resolve(), 'disconnect').then(() => w.core(id).disconnect(id))
      })
      await s.waitFor(Promise.all(running))
      await everyListedHasARecord(w)
      const listed = await listedIds(w)
      for (const id of liveIds(w)) if ((w.raw(id) as { listed: boolean }).listed) expect(listed, `${id} is live and listed but not in the index`).toContain(id)
      for (const id of listed) expect(w.raw(id), `${id} is listed but removed or abandoned`).not.toMatchObject({ removed: true })
    },
  )

  test.prop([fc.scheduler()], { numRuns: 60 })('25 parallel prepares: exactly 20 listed, the rest abandoned and preparable again later', async s => {
    const w = world()
    w.around = (_a, _m, call) => s.schedule(Promise.resolve(), 'object call').then(call)
    const results = await s.waitFor(Promise.all(Array.from({ length: 25 }, (_, i) => prep(w, `tool${i}`))))
    expect(results.filter(r => r.ok).length).toBe(CONNECTION_CAPS.perBrand)
    expect((await listedIds(w)).length).toBe(CONNECTION_CAPS.perBrand)
    w.around = (_a, _m, call) => call()
    const refused = results.findIndex(r => !r.ok)
    const listedOne = (await listedIds(w))[0]!
    await remove(w, listedOne.slice(4))
    // Refused by the soft check (nothing written) or by the index (abandoned: a tombstone whose generation continues).
    const before = w.raw(`mcp:tool${refused}`) as { removed: true; reason: string; generation: number } | undefined
    if (before !== undefined) expect(before).toMatchObject({ removed: true, reason: 'abandoned' })
    const again = await prep(w, `tool${refused}`)
    expect(again).toMatchObject({ ok: true, value: { generation: (before?.generation ?? 0) + 1 } })
  })
})

describe('a crash between record and index', () => {
  /** Runs `op`, failing the `n`th object or index call (the call never runs: the isolate died before it). */
  async function crashAt(w: ConnWorld, n: number, op: () => Promise<unknown>): Promise<void> {
    let i = 0
    w.around = async (_a, _m, call) => {
      if (i++ === n) throw new Error('crash')
      return call()
    }
    await op().catch(() => undefined)
    w.around = (_a, _m, call) => call()
  }

  test.prop([fc.integer({ min: 0, max: 6 }), fc.boolean()], { numRuns: 60 })(
    'leaves nothing listed that a remove can\'t clear, and nothing listed without a record',
    async (n, removing) => {
      const w = world()
      if (removing) {
        await prep(w, 'helpdesk')
        await crashAt(w, n, () => remove(w, 'helpdesk'))
      } else {
        await crashAt(w, n, () => prep(w, 'helpdesk'))
      }
      await everyListedHasARecord(w)
      for (const id of await listedIds(w)) {
        expect(await removeConnection(w.deps(), server, { actor: firstAdmin, accountId: id })).toMatchObject({ ok: true })
      }
      expect(await listedIds(w)).toEqual([])
      // A remove that crashed is finished by the next; a prepare that crashed before its index write leaves at most an
      // unlisted record that holds no credential (the same prepare again lists it).
      if (removing) expect(liveIds(w)).toEqual([])
      for (const id of liveIds(w)) expect(w.raw(id)).toMatchObject({ key: null, client: null, token: null, refresh: null })
    },
  )

  it('a prepare that crashed before its index write is listed by the same prepare again', async () => {
    const w = world()
    w.around = async (_a, m, call) => {
      if (m === 'indexAdd') throw new Error('crash')
      return call()
    }
    await prep(w, 'helpdesk').catch(() => undefined)
    expect(await listedIds(w)).toEqual([])
    expect(w.raw('mcp:helpdesk')).toMatchObject({ removed: false, generation: 1 })
    w.around = (_a, _m, call) => call()
    expect(await prep(w, 'helpdesk')).toMatchObject({ ok: true, value: { generation: 1 } })
    expect(await listedIds(w)).toEqual(['mcp:helpdesk'])
  })
})

describe('Neon round 1, #1: a prepare the cap refused never abandons a record another prepare listed', () => {
  it('P1 writes gen 1; P2 fills slot 20; P1 gets cap; a slot frees; P3 joins gen 1 and lists it; P1\'s abandon changes nothing', async () => {
    const w = world()
    for (let i = 0; i < CONNECTION_CAPS.perBrand - 1; i++) expect((await prep(w, `tool${i}`)).ok).toBe(true)
    const p1AtIndex = deferred()
    const releaseP1Index = deferred()
    const p1AtAbandon = deferred()
    const releaseAbandon = deferred()
    let p1Index = true
    w.around = async (accountId, method, call) => {
      if (accountId === INDEX_OBJECT && method === 'indexAdd' && p1Index && w.calls.includes('mcp:foo.prepareConnection')) {
        p1Index = false
        p1AtIndex.resolve()
        await releaseP1Index.promise
      }
      if (method === 'abandonConnection') {
        p1AtAbandon.resolve()
        await releaseAbandon.promise
      }
      return call()
    }
    // P1 writes gen 1 and stops before its index write.
    const p1 = prep(w, 'foo')
    await p1AtIndex.promise
    expect(w.raw('mcp:foo')).toMatchObject({ removed: false, generation: 1, listed: false })
    // P2 fills slot 20.
    expect((await prep(w, 'filler')).ok).toBe(true)
    // P1 gets cap and stops before its abandon.
    releaseP1Index.resolve()
    await p1AtAbandon.promise
    // A slot frees; P3 joins gen 1, lists it and answers ok.
    expect(await remove(w, 'tool0')).toMatchObject({ ok: true })
    const p3 = await prep(w, 'foo')
    expect(p3).toMatchObject({ ok: true, value: { accountId: 'mcp:foo', generation: 1 } })
    // P1's abandon runs now: it must change nothing.
    releaseAbandon.resolve()
    expect(await p1).toMatchObject({ ok: false, error: { message: 'invalid arguments: connections_cap' } })
    expect(w.raw('mcp:foo')).toMatchObject({ removed: false, generation: 1, listed: true })
    expect(await listedIds(w)).toContain('mcp:foo')
  })
})

describe('the calls a prepare makes', () => {
  it('a new connection with room waits for three: the record, the index, the mark', async () => {
    const w = world()
    expect((await prep(w, 'helpdesk')).ok).toBe(true)
    expect(w.calls).toEqual(['mcp:helpdesk.prepareConnection', `${INDEX_OBJECT}.indexAdd`, 'mcp:helpdesk.markListed'])
  })

  it('an index that answers the add with an error leaves the slug free: another binding may take it', async () => {
    const w = world()
    w.around = async (_a, method, call) => (method === 'indexAdd' ? ({ ok: false, error: { code: 'rate_limited', message: 'rate limited' } } as never) : call())
    expect(await prep(w, 'helpdesk')).toMatchObject({ ok: false, error: { code: 'rate_limited' } })
    w.around = (_a, _m, call) => call()
    expect(await prep(w, 'helpdesk', binding(KEYED, { path: 'key' }))).toMatchObject({ ok: true, value: { generation: 3 } })
    expect(await listedIds(w)).toEqual(['mcp:helpdesk'])
  })

  it('at the cap, a failed read of the list leaves the slug free: another binding may take it', async () => {
    const w = world()
    for (let i = 0; i < CONNECTION_CAPS.perBrand; i++) expect((await prep(w, `tool${i}`)).ok).toBe(true)
    w.around = async (_a, method, call) => (method === 'indexList' ? ({ ok: false, error: { code: 'rate_limited', message: 'rate limited' } } as never) : call())
    expect(await prep(w, 'onemore')).toMatchObject({ ok: false, error: { code: 'rate_limited' } })
    expect(w.raw('mcp:onemore')).toMatchObject({ removed: true, reason: 'abandoned' })
    w.around = (_a, _m, call) => call()
    expect(await remove(w, 'tool0')).toMatchObject({ ok: true })
    expect(await prep(w, 'onemore', binding(KEYED, { path: 'key' }))).toMatchObject({ ok: true, value: { generation: 3 } })
  })
})

describe('removing a slug never prepared (Fable round 1, low)', () => {
  it('writes nothing, burns nothing: the slug can be prepared after', async () => {
    const w = world()
    expect(await remove(w, 'fresh')).toEqual({ ok: true, value: { revoked: true, generation: 0 } })
    expect(w.raw('mcp:fresh')).toBeUndefined()
    expect(await prep(w, 'fresh')).toMatchObject({ ok: true, value: { generation: 1 } })
    expect(await listedIds(w)).toEqual(['mcp:fresh'])
  })

  it('an entry whose object holds nothing (a lost object) is cleared, only up to its own generation', async () => {
    const w = world()
    await w.core(INDEX_OBJECT).indexAdd({ accountId: 'mcp:lost', slug: 'lost', generation: 3 })
    expect(await remove(w, 'lost')).toEqual({ ok: true, value: { revoked: true, generation: 0 } })
    expect(await listedIds(w)).toEqual([])
  })
})

describe('Fable round 2: a prepare whose record moved to another generation leaves it listed', () => {
  it('a disconnect between the index write and the mark: still listed, marked at its new generation, usable; prepare answers stale', async () => {
    const w = world()
    const atMark = deferred()
    const release = deferred()
    w.around = async (accountId, method, call) => {
      if (accountId === 'mcp:foo' && method === 'markListed' && !w.calls.slice(0, -1).some(c => c === 'mcp:foo.markListed')) {
        atMark.resolve()
        await release.promise
      }
      return call()
    }
    const p = prep(w, 'foo')
    await atMark.promise
    // The record moves on, still live: its credential is dropped, a new generation.
    expect(await w.core('mcp:foo').disconnect('mcp:foo')).toMatchObject({ ok: true, value: { generation: 2 } })
    release.resolve()
    expect(await p).toMatchObject({ ok: false, error: { code: 'connect_stale', message: 'connect superseded by a newer change: generation' } })
    expect(await listedIds(w)).toEqual(['mcp:foo'])
    expect(w.raw('mcp:foo')).toMatchObject({ removed: false, generation: 2, listed: true })
    const listed = await listConnections(w.deps(), server)
    expect(listed.ok && listed.value.map(c => [c.accountId, 'generation' in c ? c.generation : null])).toEqual([['mcp:foo', 2]])
  })

  it('the control: a record removed between the index write and the mark is unlisted', async () => {
    const w = world()
    const atMark = deferred()
    const release = deferred()
    w.around = async (accountId, method, call) => {
      if (accountId === 'mcp:foo' && method === 'markListed') {
        atMark.resolve()
        await release.promise
      }
      return call()
    }
    const p = prep(w, 'foo')
    await atMark.promise
    await w.core('mcp:foo').removeConnection('mcp:foo')
    release.resolve()
    expect(await p).toMatchObject({ ok: false, error: { code: 'connect_stale', message: 'connect superseded by a newer change: removed' } })
    expect(await listedIds(w)).toEqual([])
  })
})

describe('Neon round 3: the stale branch never leaves a live listed record out of the index', () => {
  it('#1: a concurrent prepare\'s unlisting up to an older generation can\'t take out the entry of a record marked listed at a newer one', async () => {
    const w = world()
    // P1 and P1a both write or join gen 1 and index it; each stops before its mark. P1a stops again before its unlisting.
    const h = { p1Mark: hold(), p1aMark: hold(), p1aUnlist: hold() }
    gates(w, { 'mcp:foo.markListed#1': h.p1Mark, 'mcp:foo.markListed#2': h.p1aMark, '__connections__.indexRemove#1': h.p1aUnlist })
    const p1 = prep(w, 'foo')
    await h.p1Mark.at.promise
    const p1a = prep(w, 'foo')
    await h.p1aMark.at.promise
    // The cap's abandon wins at gen 1 (the record is still unlisted): a tombstone at gen 2.
    expect(await w.core('mcp:foo').abandonConnection('mcp:foo', 1)).toEqual({ ok: true, value: { abandoned: true } })
    // P1a finds it gone and stops before taking out its listing up to gen 1.
    h.p1aMark.release.resolve()
    await h.p1aUnlist.at.promise
    // A newer prepare writes gen 3 (its own index write comes later).
    expect(await w.core('mcp:foo').prepareConnection({ accountId: 'mcp:foo', slug: 'foo', binding: binding(), memberId: 'm' })).toMatchObject({ ok: true, value: { view: { generation: 3 } } })
    // P1 finds gen 3 live and settles it; then P1a's unlisting runs.
    h.p1Mark.release.resolve()
    expect(await p1).toMatchObject({ ok: false, error: { code: 'connect_stale' } })
    h.p1aUnlist.release.resolve()
    expect(await p1a).toMatchObject({ ok: false, error: { code: 'connect_stale', message: 'connect superseded by a newer change: removed' } })
    // The invariant: the live record is marked listed, and the index lists it at its generation or later.
    expect(w.raw('mcp:foo')).toMatchObject({ removed: false, generation: 3, listed: true })
    const entries = (await w.core(INDEX_OBJECT).indexList()) as { ok: true; value: { accountId: string; generation: number }[] }
    expect(entries.value.find(e => e.accountId === 'mcp:foo')?.generation).toBeGreaterThanOrEqual(3)
  })

  it('#2: a refusal from the read that isn\'t "gone" (internal) is answered as it is, and the live record stays listed', async () => {
    const w = world()
    const h = { mark: hold() }
    gates(w, { 'mcp:foo.markListed#1': h.mark })
    const p = prep(w, 'foo')
    await h.mark.at.promise
    await w.core('mcp:foo').disconnect('mcp:foo')
    // The stale branch's read of the record fails (an object answering internal), not "gone".
    const inner = w.around
    w.around = async (accountId, method, call) => (accountId === 'mcp:foo' && method === 'getConnection' ? ({ ok: false, error: { code: 'internal', message: 'internal error' } } as never) : inner(accountId, method, call))
    h.mark.release.resolve()
    expect(await p).toEqual({ ok: false, error: { code: 'internal', message: 'internal error' } })
    expect(await listedIds(w)).toEqual(['mcp:foo'])
    expect(w.raw('mcp:foo')).toMatchObject({ removed: false, generation: 2 })
  })

  it('#3: a record that moves again during the stale branch is followed until it is marked listed, not left stuck', async () => {
    const w = world()
    const h = { mark: hold() }
    // The second mark (the stale branch's, at gen 2) is preceded by one more disconnect: gen 3.
    gates(w, { 'mcp:foo.markListed#1': h.mark }, { 'mcp:foo.markListed#2': () => w.core('mcp:foo').disconnect('mcp:foo') })
    const p = prep(w, 'foo')
    await h.mark.at.promise
    await w.core('mcp:foo').disconnect('mcp:foo')
    h.mark.release.resolve()
    expect(await p).toMatchObject({ ok: false, error: { code: 'connect_stale', message: 'connect superseded by a newer change: generation' } })
    expect(w.raw('mcp:foo')).toMatchObject({ removed: false, generation: 3, listed: true })
    const entries = (await w.core(INDEX_OBJECT).indexList()) as { ok: true; value: { accountId: string; generation: number }[] }
    expect(entries.value.find(e => e.accountId === 'mcp:foo')?.generation).toBeGreaterThanOrEqual(3)
  })
})

describe('Opus re-check of 29946cef: a prepare that indexed a moved record unlists it when it is found gone', () => {
  it('a remove between the stale branch\'s index write at gen 2 and its mark leaves no entry behind', async () => {
    const w = world()
    const first = hold()
    gates(w, { 'mcp:foo.markListed#1': first })
    const p = prep(w, 'foo')
    await first.at.promise
    // The record moves to gen 2 while P waits to mark gen 1.
    await w.core('mcp:foo').disconnect('mcp:foo')
    // P's stale branch will index gen 2, then stop before marking it.
    const second = hold()
    gates(w, { '__connections__.indexAdd#1': second })
    first.release.resolve()
    await second.at.promise
    // A whole remove runs here: tombstone at gen 3, then the index entry (still at gen 1) taken out.
    w.around = (_a, _m, call) => call()
    expect(await remove(w, 'foo')).toEqual({ ok: true, value: { revoked: true, generation: 3 } })
    expect(await listedIds(w)).toEqual([])
    second.release.resolve()
    expect(await p).toMatchObject({ ok: false, error: { code: 'connect_stale', message: 'connect superseded by a newer change: removed' } })
    // No ghost: nothing listed for the removed slug, no cap slot held.
    expect(await listedIds(w)).toEqual([])
    expect(w.raw('mcp:foo')).toMatchObject({ removed: true, reason: 'removed' })
  })

  it('the abandon variant: an abandon between the index write at gen 2 and the mark leaves no entry behind', async () => {
    const w = world()
    const first = hold()
    gates(w, { 'mcp:foo.markListed#1': first })
    const p = prep(w, 'foo')
    await first.at.promise
    await w.core('mcp:foo').disconnect('mcp:foo')
    const second = hold()
    gates(w, { 'mcp:foo.markListed#1': second })
    first.release.resolve()
    await second.at.promise
    // Gen 2 is indexed but not yet marked: a cap-refused prepare's abandon at gen 2 wins.
    expect(await w.core('mcp:foo').abandonConnection('mcp:foo', 2)).toEqual({ ok: true, value: { abandoned: true } })
    second.release.resolve()
    expect(await p).toMatchObject({ ok: false, error: { code: 'connect_stale', message: 'connect superseded by a newer change: removed' } })
    expect(await listedIds(w)).toEqual([])
    // The abandoned slug can be prepared again, its generation continuing.
    expect(await prep(w, 'foo')).toMatchObject({ ok: true, value: { generation: 4 } })
  })
})

describe('Neon re-check of 29946cef, #2: out of tries, the record is read once more', () => {
  it('a whole remove during the last pass leaves no entry: the branch finds it gone and unlists up to what it indexed', async () => {
    const w = world()
    const seen = new Map<string, number>()
    const lastAdd = { at: deferred(), release: deferred() }
    // Every mark fails because a disconnect lands first; the stale branch's third pass stops before its index write.
    w.around = async (accountId, method, call) => {
      const k = `${accountId}.${method}`
      const n = (seen.get(k) ?? 0) + 1
      seen.set(k, n)
      if (k === 'mcp:foo.markListed') await w.core('mcp:foo').disconnect('mcp:foo')
      if (k === '__connections__.indexAdd' && n === 4) {
        lastAdd.at.resolve()
        await lastAdd.release.promise
      }
      return call()
    }
    const p = prep(w, 'foo')
    await lastAdd.at.promise
    // A whole remove: tombstone, then the entry taken out.
    const inner = w.around
    w.around = (_a, _m, call) => call()
    expect(await remove(w, 'foo')).toEqual({ ok: true, value: { revoked: true, generation: 5 } })
    expect(await listedIds(w)).toEqual([])
    w.around = inner
    lastAdd.release.resolve()
    expect(await p).toMatchObject({ ok: false, error: { code: 'connect_stale', message: 'connect superseded by a newer change: removed' } })
    expect(await listedIds(w)).toEqual([])
    expect(w.raw('mcp:foo')).toMatchObject({ removed: true, reason: 'removed' })
  })
})

describe('Neon re-check of c63bac0c: an abandoned slug keeps no entry', () => {
  it('an entry another prepare\'s stale branch added for the cap-refused generation goes with the abandon', async () => {
    const w = world()
    for (let i = 0; i < CONNECTION_CAPS.perBrand - 1; i++) expect((await prep(w, `tool${i}`)).ok).toBe(true)
    const atIndex = deferred()
    const releaseIndex = deferred()
    const atAbandon = deferred()
    const release = deferred()
    let fooIndexed = false
    w.around = async (accountId, method, call) => {
      if (accountId === INDEX_OBJECT && method === 'indexAdd' && !fooIndexed && w.calls.includes('mcp:foo.prepareConnection')) {
        fooIndexed = true
        atIndex.resolve()
        await releaseIndex.promise
      }
      if (accountId === 'mcp:foo' && method === 'abandonConnection') {
        atAbandon.resolve()
        await release.promise
      }
      return call()
    }
    // foo writes gen 1 at 19 listed; slot 20 fills before its index write, so the cap refuses it,
    // and it stops before its abandon.
    const p = prep(w, 'foo')
    await atIndex.promise
    expect((await prep(w, 'filler')).ok).toBe(true)
    releaseIndex.resolve()
    await atAbandon.promise
    // A slot frees, and another prepare's stale branch indexes foo's live (unlisted) gen 1 in it.
    expect(await remove(w, 'tool0')).toMatchObject({ ok: true })
    expect(await w.core(INDEX_OBJECT).indexAdd({ accountId: 'mcp:foo', slug: 'foo', generation: 1 })).toEqual({ ok: true, value: 'added' })
    release.resolve()
    expect(await p).toMatchObject({ ok: false, error: { message: 'invalid arguments: connections_cap' } })
    expect(w.raw('mcp:foo')).toMatchObject({ removed: true, reason: 'abandoned' })
    // No ghost holding a cap slot: the abandoned slug isn't listed, and a new connection fits.
    expect(await listedIds(w)).not.toContain('mcp:foo')
    expect((await listedIds(w)).length).toBe(CONNECTION_CAPS.perBrand - 1)
    expect((await prep(w, 'another')).ok).toBe(true)
  })
})
