// Moving a SignIn object home (move.ts, signin.ts `#moveIn` and `freezeForMove`) on workerd with the test config. Ways it
// can fail, written down first:
//  1. the copy changes a byte (an envelope re-sealed, an entry dropped or added), or the hub answers a read, a list or a
//     call differently after the move;
//  2. the old object still refreshes after its freeze (its alarm fires and grants, or it answers a read), so a vendor
//     sees two refreshers;
//  3. a call, a renewal or an alarm running in the old object when the move starts lands after the copy, so the moved
//     object holds the credential the vendor has just replaced, or an alarm that came due meanwhile is lost;
//  4. a second wake moves again (over what the moved object wrote since), or a moved object can be moved on;
//  5. the old object is emptied before the move is confirmed (a takeover that failed loses the only copy), or once
//     emptied it answers a call, refreshes, or keeps a sealed token.
import { createExecutionContext, env, evictAllDurableObjects, reset, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { exports } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { CallerScope, ConnectGateway, HubResult } from '../index/contract'
import { ConnectGateway as ConnectGatewayClass } from '../oauth/entry'
import { INDEX_OBJECT } from '../connections/index'
import { FIXTURE_ACCOUNT, FIXTURE_API_VERSION } from '../registry/testing/fixture-connector'
import { notesMcp, slackMcp, testUpstreams } from '../testing/index'
import { connectSlackByAddress, SLACK_CONNECTION } from '../testing/slack-connection'
import { FROZEN_KEY, MOVED_KEY, movedName, type MoveOut } from './move'
import { TEST_FAKES_DO_NAME } from './signin'
import type { SignInRecord } from './core'
import { FakeShop } from './testing/kit'

const server: CallerScope = { kind: 'server', job: 'move-test', requestId: 'req-m' }
const actor = { memberId: 'mem_test_0001' }
const gw = exports as unknown as { ConnectGateway: Required<ConnectGateway> }
const HOST = 'example-fixture.myshopify.com'

const objectAt = (name: string) => env.SIGNIN.get(env.SIGNIN.idFromName(name))
const entriesOf = (name: string) => runInDurableObject(objectAt(name), (_i, state) => [...state.storage.kv.list()])
const alarmOf = (name: string) => runInDurableObject(objectAt(name), (_i, state) => state.storage.getAlarm())
const without = (entries: [string, unknown][], key: string) => entries.filter(([k]) => k !== key)
const must = <T>(r: HubResult<T>): T => {
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`)
  return r.value
}

/**
 * Holds the first request to `host` that `held` picks until it's released, so a call is still running in an object
 * when the test moves it. The gate is made, awaited and settled only inside the test-fakes object (which serves every
 * upstream request of the test hub): the test reaches it by fetching `/__hold/*`, never by settling a promise itself,
 * since a promise settled in another object's context runs its callbacks there.
 */
function holdFirst(host: string, base: (req: Request) => Promise<Response>, held: (req: Request) => boolean) {
  let gate: { reached(): void; arrived: Promise<void>; release(): void; released: Promise<void>; used: boolean } | null = null
  const open = () => {
    if (gate === null) {
      let reached!: () => void
      let release!: () => void
      const arrived = new Promise<void>(r => (reached = r))
      const released = new Promise<void>(r => (release = r))
      gate = { reached, arrived, release, released, used: false }
    }
    return gate
  }
  testUpstreams.set(host, async req => {
    const g = open()
    const path = new URL(req.url).pathname
    if (path === '/__hold/arrived') return g.arrived.then(() => new Response('arrived'))
    if (path === '/__hold/release') {
      g.release()
      return new Response('released')
    }
    if (!g.used && held(req)) {
      g.used = true
      g.reached()
      await g.released
    }
    return base(req)
  })
  const ask = async (what: string) => (await objectAt(TEST_FAKES_DO_NAME).fetch(new Request(`https://${host}/__hold/${what}`))).text()
  return { arrived: () => ask('arrived'), release: () => ask('release') }
}

/**
 * The object at `name` as it was before this release: the entries and alarm its moved twin holds now, back in the old
 * object only (unfrozen), and the moved twin emptied, so the hub's next reach moves it again from the start.
 */
async function rewind(name: string): Promise<{ entries: [string, unknown][]; alarmAtMs: number | null }> {
  const entries = without(await entriesOf(movedName(name)), MOVED_KEY)
  const alarmAtMs = await alarmOf(movedName(name))
  await runInDurableObject(objectAt(name), async (_i, state) => {
    await state.storage.deleteAlarm()
    await state.storage.deleteAll()
    for (const [k, v] of entries) state.storage.kv.put(k, v)
    if (alarmAtMs !== null) await state.storage.setAlarm(alarmAtMs)
  })
  await runInDurableObject(objectAt(movedName(name)), async (_i, state) => {
    await state.storage.deleteAlarm()
    await state.storage.deleteAll()
  })
  await evictAllDurableObjects()
  return { entries, alarmAtMs }
}

describe('a connection and the index, moved: the same bytes and the same answers (failure 1)', () => {
  beforeEach(async () => {
    for (const h of notesMcp.hosts) testUpstreams.set(h, notesMcp.fetch)
    testUpstreams.set('mcp.slack.com', slackMcp.fetch)
    must(await gw.ConnectGateway.testFakes(server, { op: 'reset' }))
  })

  it('copies every entry and the alarm as they were, freezes the old object, and the hub answers as before', async () => {
    // The old object made far away first, as house's were.
    expect(await gw.ConnectGateway.testFakes(server, { op: 'place', accountId: SLACK_CONNECTION, region: 'weur' })).toEqual({ ok: true, value: { placed: true } })
    await connectSlackByAddress(gw.ConnectGateway, server)
    const ref = { actor, accountId: SLACK_CONNECTION }
    const reads = async () => ({ read: await gw.ConnectGateway.getConnection(server, ref), listed: await gw.ConnectGateway.listAccounts(server) })
    const call = () => (objectAt(movedName(SLACK_CONNECTION)) as unknown as { connectionCall(a: string, r: unknown): Promise<unknown> }).connectionCall(SLACK_CONNECTION, { kind: 'list' })
    // A list call stamps the record, so the reads are taken after it: they show what the copy will hold.
    const callBefore = await call()
    expect((callBefore as { ok: boolean }).ok).toBe(true)
    const before = await reads()

    const connection = await rewind(SLACK_CONNECTION)
    const index = await rewind(INDEX_OBJECT)
    expect(connection.entries.length).toBeGreaterThan(0)
    expect(index.entries.length).toBeGreaterThan(0)
    // The sealed credentials are among what moves.
    expect(JSON.stringify(connection.entries)).toMatch(/"ct":/)

    // The first read moves both objects.
    expect(await reads()).toEqual(before)
    for (const [name, was] of [[SLACK_CONNECTION, connection], [INDEX_OBJECT, index]] as const) {
      const moved = await entriesOf(movedName(name))
      // Byte for byte: the same keys in the same order, each value serialising the same.
      expect(JSON.stringify(without(moved, MOVED_KEY)), name).toBe(JSON.stringify(was.entries))
      expect(moved.find(([k]) => k === MOVED_KEY)?.[1], name).toMatchObject({ from: name })
      const old = await entriesOf(name)
      // The old object keeps everything (the rollback), frozen, with no alarm of its own.
      expect(JSON.stringify(without(old, FROZEN_KEY)), name).toBe(JSON.stringify(was.entries))
      expect(old.find(([k]) => k === FROZEN_KEY)?.[1], name).toMatchObject({ alarmAtMs: was.alarmAtMs })
      expect(await alarmOf(name), name).toBeNull()
      expect(await alarmOf(movedName(name)), name).toBe(was.alarmAtMs)
    }
    // The call opens the copied sign-in token and is answered as before.
    expect(await call()).toEqual(callBefore)

    // A later wake, the move confirmed, empties each old object to its tombstone; the moved ones still serve their copies.
    await evictAllDurableObjects()
    const after = await reads()
    expect(after.read).toMatchObject({ ok: true })
    expect(after.listed).toEqual(before.listed)
    expect(await call()).toEqual(callBefore)
    for (const [name, was] of [[SLACK_CONNECTION, connection], [INDEX_OBJECT, index]] as const) {
      const old = await entriesOf(name)
      expect(old.map(([k]) => k), name).toEqual([FROZEN_KEY])
      expect(old[0]?.[1], name).toMatchObject({ alarmAtMs: was.alarmAtMs, emptiedAtMs: expect.any(Number) })
      expect(JSON.stringify(old), name).not.toMatch(/"ct":/)
      const moved = await entriesOf(movedName(name))
      expect(moved.find(([k]) => k === MOVED_KEY)?.[1], name).toMatchObject({ from: name, emptiedAtMs: expect.any(Number) })
      expect(without(moved, MOVED_KEY).map(([k]) => k), name).toEqual(expect.arrayContaining(was.entries.map(([k]) => k)))
    }
  })

  it('a connection call running in the old object when the move starts lands before the copy (failure 3)', async () => {
    await connectSlackByAddress(gw.ConnectGateway, server)
    await rewind(SLACK_CONNECTION)
    const old = objectAt(SLACK_CONNECTION) as unknown as {
      connectionCall(a: string, r: unknown): Promise<{ ok: boolean }>
      freezeForMove(): Promise<HubResult<MoveOut>>
      getConnection(a: string): Promise<HubResult<unknown>>
    }
    type Stamped = { list: { fetchedAtMs: number } }
    const stampOf = (entries: [string, unknown][]) => (entries.find(([k]) => k === 'record')![1] as Stamped).list.fetchedAtMs
    const before = stampOf(await entriesOf(SLACK_CONNECTION))
    const hold = holdFirst('mcp.slack.com', slackMcp.fetch, req => req.method === 'POST')
    const running = old.connectionCall(SLACK_CONNECTION, { kind: 'list' })
    await hold.arrived()
    const freezing = old.freezeForMove()
    // Delivered after the freeze's first step (one stub keeps its calls in order): refused, while the list is still out.
    expect(await old.getConnection(SLACK_CONNECTION)).toMatchObject({ ok: false, error: { code: 'internal' } })
    await hold.release()
    expect((await running).ok).toBe(true)
    // The list's stamp is in what moves: the freeze waited for the call.
    const out = must(await freezing)
    expect(stampOf(out.entries)).toBeGreaterThan(before)
    expect(stampOf(out.entries)).toBe(stampOf(await entriesOf(SLACK_CONNECTION)))
  })
})

describe('a client credentials account, moved (failures 2 to 4)', () => {
  let shop: FakeShop
  const query = (name: string) => objectAt(name).query({ accountId: FIXTURE_ACCOUNT, document: '{ shop { currencyCode } }', apiVersion: FIXTURE_API_VERSION })
  const ok = { ok: true, value: { data: { shop: { name: 'Example Fixture' } } } }
  const recordOf = (name: string) => runInDurableObject(objectAt(name), (_i, state) => state.storage.kv.get<SignInRecord>('record'))
  const OLD = FIXTURE_ACCOUNT
  const MOVED = movedName(FIXTURE_ACCOUNT)

  beforeEach(async () => {
    await reset()
    // Both objects start empty. The moved one first: waking it moves (and so freezes) the old one, emptied after.
    for (const name of [MOVED, OLD]) {
      await runInDurableObject(objectAt(name), async (_i, state) => {
        await state.storage.deleteAlarm()
        await state.storage.deleteAll()
      })
    }
    await evictAllDurableObjects()
    shop = new FakeShop(() => Date.now())
    testUpstreams.set(HOST, shop.upstream)
  })
  afterEach(() => {
    testUpstreams.delete(HOST)
  })

  it('the old object refuses every read and never refreshes again; the moved one refreshes in its place', async () => {
    expect(await query(OLD)).toEqual(ok)
    const alarmAtMs = await alarmOf(OLD)
    expect(alarmAtMs).not.toBeNull()
    // The moved object answers with the copied token: no second grant.
    expect(await query(MOVED)).toEqual(ok)
    expect(shop.grants).toBe(1)
    expect(await alarmOf(OLD)).toBeNull()
    expect(await alarmOf(MOVED)).toBe(alarmAtMs)

    // The old object's refresh made due, and its alarm run anyway: no grant, and no next alarm.
    const sent = shop.grants + shop.reads.length
    await runInDurableObject(objectAt(OLD), (_i, state) => {
      const r = state.storage.kv.get<SignInRecord>('record')!
      const now = Date.now()
      state.storage.kv.put('record', { ...r, obtainedAtMs: now - 13 * 3600_000, expiresAtMs: now + 11 * 3600_000 })
      return state.storage.setAlarm(now)
    })
    expect(await runDurableObjectAlarm(objectAt(OLD))).toBe(true)
    expect(shop.grants).toBe(1)
    expect(await alarmOf(OLD)).toBeNull()
    expect(await query(OLD)).toMatchObject({ ok: false, error: { code: 'internal' } })
    expect(shop.grants + shop.reads.length).toBe(sent)

    // The control: the moved object's refresh, made due, grants.
    await runInDurableObject(objectAt(MOVED), (_i, state) => {
      const r = state.storage.kv.get<SignInRecord>('record')!
      const now = Date.now()
      state.storage.kv.put('record', { ...r, obtainedAtMs: now - 13 * 3600_000, expiresAtMs: now + 11 * 3600_000 })
      return state.storage.setAlarm(now)
    })
    expect(await runDurableObjectAlarm(objectAt(MOVED))).toBe(true)
    expect(shop.grants).toBe(2)
    expect(await recordOf(MOVED)).toMatchObject({ generation: 2, failures: 0 })
  })

  it('a second wake moves nothing again, freezing again answers the same entries, and a moved object is never moved on', async () => {
    expect(await query(OLD)).toEqual(ok)
    expect(await query(MOVED)).toEqual(ok)
    // Before the next wake empties the old object, freezing it again answers what it handed over.
    const first = (await objectAt(OLD).freezeForMove()) as unknown as HubResult<MoveOut>
    expect(await objectAt(OLD).freezeForMove()).toEqual(first)
    expect(must(first).entries.map(([k]) => k)).toEqual(['record'])
    expect(await objectAt(MOVED).freezeForMove()).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
    // What the moved object writes after its move stays: a later wake doesn't copy the old entries over it.
    expect(await objectAt(MOVED).setPaused(FIXTURE_ACCOUNT, true)).toMatchObject({ ok: true })
    await evictAllDurableObjects()
    expect(await objectAt(MOVED).status(FIXTURE_ACCOUNT)).toMatchObject({ ok: true, value: { paused: true } })
    expect(await recordOf(OLD)).toBeUndefined()
  })

  type OldObject = {
    emptyAfterMove(): Promise<HubResult<{ parts: number }>>
    connectionCall(a: string, r: unknown): Promise<{ ok: boolean; error?: { code: string } }>
  }
  const oldAt = (name: string) => objectAt(name) as unknown as OldObject & ReturnType<typeof objectAt>

  it('a confirmed move empties the old object to a tombstone that refuses every call and alarm; the moved one serves its copy (failure 5)', async () => {
    expect(await query(OLD)).toEqual(ok)
    expect(await query(MOVED)).toEqual(ok)
    // The wake that moved it leaves the old object whole: the move isn't confirmed until a later wake reads its mark.
    expect((await entriesOf(OLD)).map(([k]) => k).sort()).toEqual([FROZEN_KEY, 'record'])
    // Only an old name is ever emptied.
    expect(await oldAt(MOVED).emptyAfterMove()).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
    await evictAllDurableObjects()
    expect(await query(MOVED)).toEqual(ok)
    expect(shop.grants).toBe(1)
    const old = await entriesOf(OLD)
    expect(old.map(([k]) => k)).toEqual([FROZEN_KEY])
    expect(old[0]?.[1]).toMatchObject({ emptiedAtMs: expect.any(Number) })
    expect((await entriesOf(MOVED)).find(([k]) => k === MOVED_KEY)?.[1]).toMatchObject({ from: OLD, emptiedAtMs: expect.any(Number) })

    const refused = { ok: false, error: { code: 'internal' } }
    const o = oldAt(OLD)
    expect(await query(OLD)).toMatchObject(refused)
    expect(await o.status(FIXTURE_ACCOUNT)).toMatchObject(refused)
    expect(await o.setPaused(FIXTURE_ACCOUNT, true)).toMatchObject(refused)
    expect(await o.getConnection(FIXTURE_ACCOUNT)).toMatchObject(refused)
    expect(await o.putPending('k', { a: 1 }, 60_000)).toMatchObject(refused)
    expect(await o.connectionCall(FIXTURE_ACCOUNT, { kind: 'list' })).toMatchObject(refused)
    // An alarm set on it anyway does nothing: no grant, no read, and nothing written back.
    const sent = shop.grants + shop.reads.length
    await runInDurableObject(objectAt(OLD), (_i, state) => state.storage.setAlarm(Date.now()))
    expect(await runDurableObjectAlarm(objectAt(OLD))).toBe(true)
    expect(shop.grants + shop.reads.length).toBe(sent)
    expect((await entriesOf(OLD)).map(([k]) => k)).toEqual([FROZEN_KEY])
    // Emptying again is harmless, and a later wake of the moved object doesn't ask again.
    expect(await o.emptyAfterMove()).toEqual({ ok: true, value: { parts: 0 } })
    const mark = (await entriesOf(MOVED)).find(([k]) => k === MOVED_KEY)?.[1]
    await evictAllDurableObjects()
    expect(await query(MOVED)).toEqual(ok)
    expect((await entriesOf(MOVED)).find(([k]) => k === MOVED_KEY)?.[1]).toEqual(mark)
  })

  it('an emptying that fails leaves the moved object serving and is asked again on a later wake (failure 5)', async () => {
    expect(await query(OLD)).toEqual(ok)
    expect(await query(MOVED)).toEqual(ok)
    // The old object made to refuse the emptying (its freeze mark gone, as if never frozen).
    const mark = (await entriesOf(OLD)).find(([k]) => k === FROZEN_KEY)![1]
    await runInDurableObject(objectAt(OLD), (_i, state) => state.storage.kv.delete(FROZEN_KEY))
    await evictAllDurableObjects()
    expect(await query(MOVED)).toEqual(ok)
    expect((await entriesOf(MOVED)).find(([k]) => k === MOVED_KEY)?.[1]).not.toHaveProperty('emptiedAtMs')
    expect((await entriesOf(OLD)).map(([k]) => k)).toEqual(['record'])
    // Frozen again: the next wake empties it.
    await runInDurableObject(objectAt(OLD), (_i, state) => state.storage.kv.put(FROZEN_KEY, mark))
    await evictAllDurableObjects()
    expect(await query(MOVED)).toEqual(ok)
    expect((await entriesOf(OLD)).map(([k]) => k)).toEqual([FROZEN_KEY])
    expect((await entriesOf(MOVED)).find(([k]) => k === MOVED_KEY)?.[1]).toMatchObject({ emptiedAtMs: expect.any(Number) })
    expect(shop.grants).toBe(1)
  })

  it('a takeover that failed leaves the old object whole, and an object never frozen refuses to be emptied (failure 5)', async () => {
    expect(await query(OLD)).toEqual(ok)
    // Never frozen: nothing has moved out of it, so it keeps every entry.
    expect(await oldAt(OLD).emptyAfterMove()).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
    expect((await entriesOf(OLD)).map(([k]) => k)).toEqual(['record'])
    // A freeze mark whose alarm can't be set makes every takeover fail before the moved mark is written.
    await runInDurableObject(objectAt(OLD), async (_i, state) => {
      await state.storage.deleteAlarm()
      state.storage.kv.put(FROZEN_KEY, { atMs: Date.now(), alarmAtMs: 'not a time' })
    })
    for (let wake = 0; wake < 2; wake++) {
      await evictAllDurableObjects()
      expect(await query(MOVED).then(r => r.ok, () => false)).toBe(false)
    }
    // The second wake failing too shows no moved mark was written (a confirmed move would answer it).
    expect((await entriesOf(OLD)).map(([k]) => k).sort()).toEqual([FROZEN_KEY, 'record'])
    expect(shop.grants).toBe(1)
  })

  /** The account's token made due for renewal now (not usable within the expiry margin), with its refresh alarm due too. */
  const renewalDue = (name: string) =>
    runInDurableObject(objectAt(name), (_i, state) => {
      const r = state.storage.kv.get<SignInRecord>('record')!
      const now = Date.now()
      state.storage.kv.put('record', { ...r, obtainedAtMs: now - 24 * 3600_000, expiresAtMs: now + 30_000 })
      return state.storage.setAlarm(now)
    })
  const freezeOf = (name: string) => objectAt(name).freezeForMove() as unknown as Promise<HubResult<MoveOut>>
  const isToken = (req: Request) => new URL(req.url).pathname === '/admin/oauth/access_token'
  const isRead = (req: Request) => new URL(req.url).pathname.endsWith('/graphql.json')

  it('a renewal running in the old object when the move starts lands before the copy, and the old object never refreshes after (failure 3)', async () => {
    expect(await query(OLD)).toEqual(ok)
    await renewalDue(OLD)
    const hold = holdFirst(HOST, shop.upstream, isToken)
    const old = objectAt(OLD)
    const running = old.query({ accountId: FIXTURE_ACCOUNT, document: '{ shop { currencyCode } }', apiVersion: FIXTURE_API_VERSION })
    await hold.arrived()
    const freezing = old.freezeForMove() as unknown as Promise<HubResult<MoveOut>>
    expect(await old.status(FIXTURE_ACCOUNT)).toMatchObject({ ok: false, error: { code: 'internal' } })
    await hold.release()
    expect(await running).toEqual(ok)
    const renewed = (must(await freezing).entries.find(([k]) => k === 'record')![1]) as SignInRecord
    expect(renewed).toMatchObject({ state: 'active', generation: 2 })
    expect(shop.grants).toBe(2)
    // The moved object reads with the renewed token, byte for byte, and grants nothing.
    expect(await query(MOVED)).toEqual(ok)
    expect(shop.grants).toBe(2)
    expect((await recordOf(MOVED))!.token).toEqual(renewed.token)
    // The old object, its refresh made due and its alarm run: no grant.
    await renewalDue(OLD)
    expect(await runDurableObjectAlarm(objectAt(OLD))).toBe(true)
    expect(shop.grants).toBe(2)
  })

  it('a refresh alarm running in the old object when the move starts lands before the copy (failure 3)', async () => {
    expect(await query(OLD)).toEqual(ok)
    await renewalDue(OLD)
    const hold = holdFirst(HOST, shop.upstream, isToken)
    const alarm = runDurableObjectAlarm(objectAt(OLD))
    await hold.arrived()
    const freezing = freezeOf(OLD)
    expect(await objectAt(OLD).status(FIXTURE_ACCOUNT)).toMatchObject({ ok: false, error: { code: 'internal' } })
    await hold.release()
    expect(await alarm).toBe(true)
    const out = must(await freezing)
    expect(out.entries.find(([k]) => k === 'record')![1]).toMatchObject({ generation: 2 })
    // The refresh set the next alarm before the copy, and it moves with the entries.
    expect(out.alarmAtMs).not.toBeNull()
    expect(shop.grants).toBe(2)
  })

  it('an alarm that comes due while the freeze waits is still handed over, and the moved object holds it', async () => {
    expect(await query(OLD)).toEqual(ok)
    const dueAtMs = await alarmOf(OLD)
    expect(dueAtMs).not.toBeNull()
    const hold = holdFirst(HOST, shop.upstream, isRead)
    const old = objectAt(OLD)
    const running = old.query({ accountId: FIXTURE_ACCOUNT, document: '{ shop { currencyCode } }', apiVersion: FIXTURE_API_VERSION })
    await hold.arrived()
    const freezing = old.freezeForMove() as unknown as Promise<HubResult<MoveOut>>
    expect(await old.status(FIXTURE_ACCOUNT)).toMatchObject({ ok: false, error: { code: 'internal' } })
    // The alarm runs now, during the wait: a frozen object does nothing with it, and the runtime clears it.
    expect(await runDurableObjectAlarm(objectAt(OLD))).toBe(true)
    expect(await alarmOf(OLD)).toBeNull()
    await hold.release()
    expect(await running).toEqual(ok)
    expect(must(await freezing).alarmAtMs).toBe(dueAtMs)
    expect(await query(MOVED)).toEqual(ok)
    expect(await alarmOf(MOVED)).toBe(dueAtMs)
    expect(shop.grants).toBe(1)
  })
})

describe('the hub reaches every SignIn object by its moved name', () => {
  it('the gateway asks the moved names, and the old ones only through the move', async () => {
    const names: string[] = []
    const SIGNIN = {
      getByName: (name: string, o?: DurableObjectNamespaceGetDurableObjectOptions) => {
        names.push(name)
        return env.SIGNIN.getByName(name, o)
      },
      idFromName: (name: string) => env.SIGNIN.idFromName(name),
    }
    const gate = new ConnectGatewayClass(createExecutionContext(), { ...env, SIGNIN } as unknown as Env)
    must(await gate.listAccounts(server))
    expect(names.length).toBeGreaterThan(0)
    expect(names.filter(n => !n.endsWith('|home') && n !== '__test-fakes__')).toEqual([])
  })
})
