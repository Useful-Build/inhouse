// The delta check on the runner's side (the Worker's side, and the property that it is the full check, run on the real
// store route in app/server/egress/store-delta.test.ts). Ways it can fail, written first:
// - the session runs the delta check though the root's switch is off, or though the start didn't say `storeDelta`;
// - a v9 start carrying `storeDelta` is taken (a v9 Worker's store doesn't answer a delta load);
// - the checkpoint reloads the whole transcript, or reads from another part than the start's load ended at;
// - a run with a part that sorts before the load's last one (made before that load) gets the delta check;
// - a run whose clock is behind the last writer's (or reads its millisecond) makes parts that sort before the stored
//   ones, or overwrite one, though the load named the last part.
import type { SessionKey } from '@anthropic-ai/claude-agent-sdk'
import { fc, it } from '@fast-check/vitest'
import { afterAll, beforeAll, describe, expect } from 'vitest'
import { PROTOCOL_VERSION, type RunEvent } from '../../../shared/protocol/index.ts'
import { createStoreAdapter, partId } from '../../src/store/adapter.ts'
import { PROXY_URL, fakeEgress } from '../run/support/fake-egress.ts'
import { openRun, postRun, runStart, startTestRoot, type TestRoot } from '../run/support/root-client.ts'
import { spawnFixture } from '../run/support/test-seams.ts'

const key: SessionKey = { projectKey: '-work-chat-1', sessionId: '7b0f8f0e-2a8c-4f4e-9d36-0c1c7f6b2a11' }
const T0 = 1_700_000_000_000

/** A store holding `n` earlier parts of the main transcript, one entry each, and the load bodies the adapter sends. */
function seeded(n: number) {
  const egress = fakeEgress()
  egress.parts.set(JSON.stringify([key.projectKey, key.sessionId, null]), new Map(Array.from({ length: n }, (_, i) => [partId(T0 + i, 1), [{ type: 'user', uuid: `h${i}` }]])))
  const loads: unknown[] = []
  const real = egress.fetch
  egress.fetch = (url, init) => {
    if (url.endsWith('/store/load')) loads.push(JSON.parse(String(init.body)))
    return real(url, init)
  }
  return { egress, loads, expect: { mainEntries: n, lastUuid: `h${n - 1}`, lastUuidIndex: n - 1 } }
}

describe('the adapter', () => {
  it('checks only the parts after the start load, and reports the whole transcript', async () => {
    const s = seeded(30)
    let t = 0
    const a = createStoreAdapter({ fetch: s.egress.fetch, proxyUrl: PROXY_URL, now: () => T0 + 1000 + t++, expect: s.expect, delta: true })
    expect(await a.store.load(key)).toHaveLength(30)
    await a.store.append(key, [{ type: 'assistant', uuid: 'a1' }])
    await a.store.append(key, [{ type: 'meta' } as never])
    expect(await a.checkpoint()).toEqual({ ok: true, entries: 1, repaired: 0, main: { mainEntries: 32, lastUuid: 'a1', lastUuidIndex: 30 } })
    expect(s.loads).toEqual([{ key, delta: { after: null } }, { key, delta: { after: partId(T0 + 29, 1) } }])
  })

  it('a run whose parts sort before the load\'s last one gets the full check (delta from no part)', async () => {
    const s = seeded(5)
    let t = 0
    const logs: Record<string, unknown>[] = []
    const a = createStoreAdapter({ fetch: s.egress.fetch, proxyUrl: PROXY_URL, now: () => T0 - 1000 + t++, delta: true, log: (e) => logs.push(e) })
    // Its part is made before the load (on a clock behind the last writer's), so it sorts first: the store's last uuid
    // is still the history's.
    await a.store.append(key, [{ type: 'assistant', uuid: 'a1' }])
    await a.store.load(key)
    expect(await a.checkpoint()).toEqual({ ok: true, entries: 1, repaired: 0, main: { mainEntries: 6, lastUuid: 'h4', lastUuidIndex: 5 } })
    expect(s.loads.at(-1)).toEqual({ key, delta: { after: null } })
    // Said once, in counts and kinds only.
    expect(logs).toEqual([{ type: 'store_clock_behind', key: 'main', parts: 1, behind: 1 }])
  })

  it('a run whose clock is behind the last writer\'s still writes after the load\'s last part, and gets the delta check', async () => {
    const s = seeded(5)
    let t = 0
    const logs: Record<string, unknown>[] = []
    const a = createStoreAdapter({ fetch: s.egress.fetch, proxyUrl: PROXY_URL, now: () => T0 - 1000 + t++, expect: s.expect, delta: true, log: (e) => logs.push(e) })
    await a.store.load(key)
    await a.store.append(key, [{ type: 'assistant', uuid: 'a1' }])
    await a.store.append(key, [{ type: 'assistant', uuid: 'a2' }])
    expect([...s.egress.parts.get(JSON.stringify([key.projectKey, key.sessionId, null]))!.keys()].slice(5)).toEqual([partId(T0 + 5, 1), partId(T0 + 5, 2)])
    expect(await a.checkpoint()).toEqual({ ok: true, entries: 2, repaired: 0, main: { mainEntries: 7, lastUuid: 'a2', lastUuidIndex: 6 } })
    expect(s.loads.at(-1)).toEqual({ key, delta: { after: partId(T0 + 4, 1) } })
    expect(logs).toEqual([])
  })

  it('a run whose clock reads the last part\'s millisecond never overwrites it', async () => {
    const s = seeded(5)
    // The same millisecond and the same counter as the stored last part: without the floor, the same id.
    const a = createStoreAdapter({ fetch: s.egress.fetch, proxyUrl: PROXY_URL, now: () => T0 + 4, expect: s.expect, delta: true })
    await a.store.load(key)
    await a.store.append(key, [{ type: 'assistant', uuid: 'a1' }])
    expect(s.egress.entries(key).map((e) => (e as { uuid: string }).uuid)).toEqual(['h0', 'h1', 'h2', 'h3', 'h4', 'a1'])
    expect(await a.checkpoint()).toMatchObject({ ok: true, main: { mainEntries: 6, lastUuid: 'a1', lastUuidIndex: 5 } })
  })

  // Any stored history (ids anywhere, counters any), any clock against it (behind, equal or ahead, moving forward): the
  // run's parts come after every stored one, in order, and none is lost. (A plain load doesn't name the last part.)
  it.prop(
    [
      fc.uniqueArray(fc.tuple(fc.integer({ min: 0, max: 50 }), fc.integer({ min: 0, max: 3 })), { minLength: 1, maxLength: 8, selector: ([ms, n]) => `${ms}-${n}` }),
      fc.integer({ min: -100, max: 100 }),
      fc.array(fc.integer({ min: 0, max: 2 }), { minLength: 1, maxLength: 6 }),
    ],
    { numRuns: 200 },
  )('whatever the clock, a run\'s parts land after every stored part, in order, and overwrite none', async (stored, offset, steps) => {
    const egress = fakeEgress()
    const history = new Map(stored.map(([ms, n], i) => [partId(T0 + ms, n), [{ type: 'user', uuid: `h${i}` }]]))
    egress.parts.set(JSON.stringify([key.projectKey, key.sessionId, null]), history)
    const before = egress.entries(key)
    const newest = Math.max(...stored.map(([ms]) => ms))
    let clock = T0 + newest + offset
    let i = 0
    const logs: Record<string, unknown>[] = []
    const a = createStoreAdapter({ fetch: egress.fetch, proxyUrl: PROXY_URL, now: () => (clock += steps[i++ % steps.length]!), delta: true, log: (e) => logs.push(e) })
    await a.store.load(key)
    const added = steps.map((_, n) => ({ type: 'assistant', uuid: `a${n}` }))
    for (const e of added) await a.store.append(key, [e])
    expect(egress.entries(key)).toEqual([...before, ...added])
    const result = await a.checkpoint()
    expect(result).toMatchObject({ ok: true, entries: added.length, main: { mainEntries: before.length + added.length, lastUuid: added.at(-1)!.uuid } })
    expect(logs.filter((l) => l.type === 'store_clock_behind')).toEqual([])
  })

  it('a part landed at or before the load\'s last one since the load (a late append from an earlier attempt): the full check, and the log says so', async () => {
    const s = seeded(4)
    let t = 0
    const logs: Record<string, unknown>[] = []
    const a = createStoreAdapter({ fetch: s.egress.fetch, proxyUrl: PROXY_URL, now: () => T0 + 1000 + t++, expect: s.expect, delta: true, log: (e) => logs.push(e) })
    await a.store.load(key)
    s.egress.parts.get(JSON.stringify([key.projectKey, key.sessionId, null]))!.set(partId(T0 + 1, 7), [{ type: 'user', uuid: 'late' }])
    await a.store.append(key, [{ type: 'assistant', uuid: 'a1' }])
    // The whole transcript: the late part counts, as a full reload counts it.
    expect(await a.checkpoint()).toEqual({ ok: true, entries: 1, repaired: 0, main: { mainEntries: 6, lastUuid: 'a1', lastUuidIndex: 5 } })
    expect(s.loads.slice(1)).toEqual([{ key, delta: { after: partId(T0 + 3, 1) } }, { key, delta: { after: null } }])
    expect(logs).toEqual([{ type: 'store_changed_before_last', key: 'main', was: 4, now: 5 }])
  })

  it('without delta, every load is the plain one', async () => {
    const s = seeded(3)
    const a = createStoreAdapter({ fetch: s.egress.fetch, proxyUrl: PROXY_URL, now: () => T0 + 1000, expect: s.expect })
    await a.store.load(key)
    await a.store.append(key, [{ type: 'assistant', uuid: 'a1' }])
    expect(await a.checkpoint()).toMatchObject({ ok: true, main: { mainEntries: 4, lastUuid: 'a1', lastUuidIndex: 3 } })
    expect(s.loads).toEqual([{ key }, { key }])
  })
})

describe('the root and the switch', () => {
  const roots: TestRoot[] = []
  let on: TestRoot
  let off: TestRoot
  beforeAll(async () => {
    on = await startTestRoot(spawnFixture('fake-session.ts'), { storeDelta: true })
    off = await startTestRoot(spawnFixture('fake-session.ts'))
    roots.push(on, off)
  })
  afterAll(async () => {
    for (const r of roots) await r.close()
  })
  const sessionConfig = (events: RunEvent[]) => {
    const dump = events.find((e) => e.type === 'sdk')
    if (dump?.type !== 'sdk') throw new Error('no dump')
    return (dump.message.run as { config: Record<string, unknown> }).config
  }

  it('the session gets storeDelta only when the start says it and the root\'s switch is on', async () => {
    expect(sessionConfig(await postRun(on, runStart({ prompt: 'dump', storeDelta: true })))).toHaveProperty('storeDelta', true)
    expect(sessionConfig(await postRun(on, runStart({ prompt: 'dump' })))).not.toHaveProperty('storeDelta')
    expect(sessionConfig(await postRun(off, runStart({ prompt: 'dump', storeDelta: true })))).not.toHaveProperty('storeDelta')
  })

  it('a v9 start that carries storeDelta is refused', async () => {
    expect(PROTOCOL_VERSION).toBeGreaterThan(9)
    // v9 is no longer spoken (426); the field's own refusal below SPEED_VERSION: test/run/start-version.test.ts.
    const refused = openRun(on, runStart({ prompt: 'dump', storeDelta: true }), 9)
    await Promise.all([expect(refused.admitted).rejects.toThrow('POST /runs 426'), expect(refused.done).rejects.toThrow(), expect(refused.released).rejects.toThrow()])
  })
})
