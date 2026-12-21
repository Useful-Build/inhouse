// A connection a rule before decision 0033's amendment left with confirmed tools out of use (an updated tool hidden
// `changed`, or a new sign-in that sent a live connection back to `needs_review`), recovered by the server's sync read
// (gateway.ts `listConnections`: turn start, the sweep) with no Admin. Ways it could go wrong, written first: it stays out
// of use until an Admin opens the Tools page (route 168); it recovers but the tool still can't be called; the sync lists
// a server on every read (a fresh list, or a connection with nothing confirmed, listed again and again); a turn's prompt
// read waits on a server's list (a slow one would hold every turn up).
import { describe, expect, it } from 'vitest'
import { confirmConnectionTools, listConnections, listConnectionTools } from './gateway'
import { objectOps } from './hooks'
import { RECOVER_CHANGED, recoverChangedOp } from './recover'
import { ok } from '../index/errors'
import { READ_CALL } from './read'
import { checkRecord, type ConnectionRecord, type ConnectionToolRecord } from './record'
import { SYNC_JOB, type CallerScope } from '../index/contract'
import { firstAdmin, server } from './testing/kit'
import { prep, raw, signIn, signinDestinations, world, type World } from '../oauth/testing/flow-kit'

/** A live connection with `notes_search` confirmed as a read, and another tool's hash (a valid, different one). */
async function confirmedSearch(): Promise<World & { id: string; otherHash: string }> {
  const { w, fx } = world()
  const id = await prep(w, 'recover', signinDestinations('e7-grant'))
  await signIn(w, fx, id)
  expect((await listConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: id })).ok).toBe(true)
  const r = raw(w, id)
  const search = r.tools.find(t => t.name === 'notes_search')!
  expect(await confirmConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: id, generation: r.generation, ifRev: r.policyRev, tools: [{ name: 'notes_search', defHash: search.defHash, mode: 'read' }] })).toMatchObject({ ok: true })
  expect(raw(w, id).state).toBe('live')
  return { w, fx, id, otherHash: r.tools.find(t => t.defHash !== search.defHash)!.defHash }
}

/** The record as the old rule left it: `needs_review`, `notes_search` as `over` says, the list stale (or `listAgeMs` old). */
function storeOld(w: World['w'], id: string, over: Partial<ConnectionToolRecord>, listAgeMs?: number): ConnectionRecord {
  const r = raw(w, id)
  const old: ConnectionRecord = {
    ...r,
    state: 'needs_review',
    tools: r.tools.map(t => (t.name === 'notes_search' ? { ...t, ...over } : t)),
    list: { ...r.list!, fetchedAtMs: w.clock.ms - (listAgeMs ?? r.list!.ttlMs + 1) },
  }
  expect(checkRecord(old)).toEqual({ ok: true })
  w.store(id).put('record', old)
  return old
}

const search = (r: ConnectionRecord) => r.tools.find(t => t.name === 'notes_search')!
/** The product's sync (beside a turn's start, on the sweep) and a turn's prompt read (server/prompt/connected.ts). */
const sync: CallerScope = { kind: 'server', job: SYNC_JOB, requestId: 'req-sync' }
const prompt: CallerScope = { kind: 'server', job: 'prompt.connections', requestId: 'req-prompt' }

describe('the sync read recovers a connection the old rule left out of use', () => {
  it('a `changed` tool: the sync read lists once, the connection is live and the read runs, with no Tools-page load', async () => {
    const { w, id, otherHash } = await confirmedSearch()
    const confirmed = search(raw(w, id))
    // Hidden by an update: the new hash stored, the confirm left at the old one.
    const before = storeOld(w, id, { hidden: 'changed', confirmedHash: otherHash })

    const listed = await listConnections(w.deps(), sync)
    expect(listed.ok).toBe(true)
    const entry = listed.ok ? listed.value.find(c => c.accountId === id) : undefined
    expect(entry).toMatchObject({ state: 'live', tools: expect.arrayContaining([expect.objectContaining({ name: 'notes_search', mode: 'read', hidden: null })]) })
    const after = raw(w, id)
    expect(after.state).toBe('live')
    expect(after.list!.fetchedAtMs).toBeGreaterThan(before.list!.fetchedAtMs)
    expect(search(after)).toMatchObject({ mode: 'read', hidden: null, confirmedHash: confirmed.defHash })
    expect(await w.deps().object(id).connectionOp(id, READ_CALL, { hubName: confirmed.hubName, args: { query: 'fern' } })).toMatchObject({ ok: true })

    // Recovered: a second sync read lists nothing.
    const fetched = after.list!.fetchedAtMs
    w.clock.ms += 1_000
    await listConnections(w.deps(), sync)
    expect(raw(w, id).list!.fetchedAtMs).toBe(fetched)
  })

  it('the recovery answers the summary it stored, so the object is asked for the summary once; one that answers none is asked again', async () => {
    const { w, id, otherHash } = await confirmedSearch()
    storeOld(w, id, { hidden: 'changed', confirmedHash: otherHash })
    w.calls.length = 0
    const recovered = await listConnections(w.deps(), sync)
    expect(w.calls.filter(c => c === `${id}.connectionSummary`)).toHaveLength(1)
    const entry = recovered.ok ? recovered.value.find(c => c.accountId === id) : undefined
    expect(entry).toMatchObject({ state: 'live' })

    // An object from before the recovery answered its summary: the same answer, read with one more call.
    const { w: old, id: oldId, otherHash: oldHash } = await confirmedSearch()
    old.ops = { ...objectOps, [RECOVER_CHANGED]: async ctx => {
      const r = await recoverChangedOp(ctx)
      return r.ok ? ok({ refreshed: r.value.refreshed }) : r
    } }
    old.evict(oldId)
    old.clock.ms = w.clock.ms
    storeOld(old, oldId, { hidden: 'changed', confirmedHash: oldHash })
    old.calls.length = 0
    const again = await listConnections(old.deps(), sync)
    expect(old.calls.filter(c => c === `${oldId}.connectionSummary`)).toHaveLength(2)
    expect(again.ok ? again.value.find(c => c.accountId === oldId) : undefined).toEqual(entry)
  })

  it('a sign-in that left it `needs_review` with confirms from an older generation: the sync read lists once and it is live', async () => {
    const { w, id } = await confirmedSearch()
    const confirmed = search(raw(w, id))
    const before = storeOld(w, id, { confirmedGen: raw(w, id).generation - 1 })

    expect((await listConnections(w.deps(), sync)).ok).toBe(true)
    const after = raw(w, id)
    expect(after.state).toBe('live')
    expect(after.list!.fetchedAtMs).toBeGreaterThan(before.list!.fetchedAtMs)
    expect(search(after)).toMatchObject({ mode: 'read', hidden: null, confirmedGen: before.generation - 1 })
    expect(await w.deps().object(id).connectionOp(id, READ_CALL, { hubName: confirmed.hubName, args: { query: 'fern' } })).toMatchObject({ ok: true })
  })

  it('the usual rules hold: a fresh list is not read again, and a connection with nothing confirmed is never listed by the sync', async () => {
    const { w, fx, id, otherHash } = await confirmedSearch()
    // Still fresh (1 s old): the recovery waits for it to go stale.
    const fresh = storeOld(w, id, { hidden: 'changed', confirmedHash: otherHash }, 1_000)
    await listConnections(w.deps(), sync)
    expect(raw(w, id)).toMatchObject({ state: 'needs_review', list: { fetchedAtMs: fresh.list!.fetchedAtMs } })
    expect(search(raw(w, id)).hidden).toBe('changed')

    // A new connection waiting for its first review (every tool `new`): the sync leaves it, however stale its list.
    const waiting = await prep(w, 'waiting', signinDestinations('std'))
    await signIn(w, fx, waiting)
    const r = raw(w, waiting)
    expect(r.state).toBe('needs_review')
    expect(r.tools.every(t => t.mode === 'new')).toBe(true)
    const stale = { ...r, list: { ...r.list!, fetchedAtMs: w.clock.ms - r.list!.ttlMs - 1 } }
    w.store(waiting).put('record', stale)
    await listConnections(w.deps(), sync)
    expect(raw(w, waiting).list).toEqual(stale.list)
  })

  it('an `added` tool hidden by its last list (a list would leave it so) never costs the sync a second call; one in use is asked about', async () => {
    const { w, id } = await confirmedSearch()
    const asked = async (hidden: 'gone' | null) => {
      const r = raw(w, id)
      const held: ConnectionRecord = { ...r, tools: r.tools.map(t => (t.name === 'notes_search' ? t : { ...t, mode: 'ask', confirmedHash: t.defHash, confirmedGen: r.generation, added: true, hidden })) }
      expect(checkRecord(held)).toEqual({ ok: true })
      w.store(id).put('record', held)
      w.calls.length = 0
      await listConnections(w.deps(), sync)
      return w.calls.filter(c => c.startsWith(`${id}.`))
    }
    expect(await asked('gone')).toEqual([`${id}.connectionSummary`])
    expect((await asked(null)).length).toBeGreaterThan(1)
  })

  it('a turn\'s prompt read of a recoverable connection lists nothing and answers the summary as stored, at once', async () => {
    const { w, fx, id, otherHash } = await confirmedSearch()
    const before = storeOld(w, id, { hidden: 'changed', confirmedHash: otherHash })
    const requests = fx.log.seq
    const read = await listConnections(w.deps(), prompt)
    expect(fx.log.seq).toBe(requests)
    expect(read.ok && read.value.find(c => c.accountId === id)).toMatchObject({ state: 'needs_review', tools: expect.arrayContaining([expect.objectContaining({ name: 'notes_search', hidden: 'changed' })]) })
    expect(raw(w, id)).toEqual(before)
    // The sync's read, the control, lists it.
    await listConnections(w.deps(), sync)
    expect(fx.log.seq).toBeGreaterThan(requests)
    expect(raw(w, id).state).toBe('live')
  })
})
