// The delta check on the runner's side (the Worker's side, and the property that it is the full check, run on the real
// store route in app/server/egress/store-delta.test.ts). Ways it can fail, written first:
// - the session runs the delta check though the root's switch is off, or though the start didn't say `storeDelta`;
// - a v9 start carrying `storeDelta` is taken (a v9 Worker's store doesn't answer a delta load);
// - the checkpoint reloads the whole transcript, or reads from another part than the start's load ended at;
// - a run whose clock is behind the last writer's (its parts sort before the load's last one) gets the delta check.
import type { SessionKey } from '@anthropic-ai/claude-agent-sdk'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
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
    const a = createStoreAdapter({ fetch: s.egress.fetch, proxyUrl: PROXY_URL, now: () => T0 - 1000 + t++, expect: s.expect, delta: true, log: (e) => logs.push(e) })
    await a.store.load(key)
    // Its part sorts first: the store's last uuid is still the history's.
    await a.store.append(key, [{ type: 'assistant', uuid: 'a1' }])
    expect(await a.checkpoint()).toEqual({ ok: true, entries: 1, repaired: 0, main: { mainEntries: 6, lastUuid: 'h4', lastUuidIndex: 5 } })
    expect(s.loads.at(-1)).toEqual({ key, delta: { after: null } })
    // Said once, in counts and kinds only.
    expect(logs).toEqual([{ type: 'store_clock_behind', key: 'main', parts: 1, behind: 1 }])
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
    const refused = openRun(on, runStart({ prompt: 'dump', storeDelta: true }), 9)
    await Promise.all([expect(refused.admitted).rejects.toThrow('POST /runs 400'), expect(refused.done).rejects.toThrow(), expect(refused.released).rejects.toThrow()])
  })
})
