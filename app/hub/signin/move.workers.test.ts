// Moving a SignIn object home (move.ts, signin.ts `#moveIn` and `freezeForMove`) on workerd with the test config. Ways it
// can fail, written down first:
//  1. the copy changes a byte (an envelope re-sealed, an entry dropped or added), or the hub answers a read, a list or a
//     call differently after the move;
//  2. the old object still refreshes after its freeze (its alarm fires and grants, or it answers a read), so a vendor
//     sees two refreshers;
//  3. a refresh running in the old object when the move starts lands after the copy, so the moved object holds the
//     credential the vendor has just replaced (move.test.ts: the freeze waits for every running call);
//  4. a second wake moves again (over what the moved object wrote since), or a moved object can be moved on.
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
  })
})

describe('a client credentials account, moved (failures 2 and 4)', () => {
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
    // What the moved object writes after its move stays: a later wake doesn't copy the old entries over it.
    expect(await objectAt(MOVED).setPaused(FIXTURE_ACCOUNT, true)).toMatchObject({ ok: true })
    await evictAllDurableObjects()
    expect(await objectAt(MOVED).status(FIXTURE_ACCOUNT)).toMatchObject({ ok: true, value: { paused: true } })
    expect((await recordOf(OLD))?.paused ?? false).toBe(false)
    const first = (await objectAt(OLD).freezeForMove()) as unknown as HubResult<MoveOut>
    expect(await objectAt(OLD).freezeForMove()).toEqual(first)
    expect(must(first).entries.map(([k]) => k)).toEqual(['record'])
    expect(await objectAt(MOVED).freezeForMove()).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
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
