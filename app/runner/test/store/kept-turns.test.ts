// A kept process's turns on one adapter (src/session/keep.ts): each checkpoint checks and reports its own turn. Ways it
// can fail, written first:
// - a later checkpoint re-checks every key written since the process started (its loads grow with the turns);
// - `entries` counts earlier turns' uuids too (the protocol says it is this run's own);
// - with the delta check, a later turn reads every part since the process's first load, not just its own;
// - the base moves forward over a part another writer added, so a later check misses it;
// - a kept turn reads the stored session more as the chat grows (a count guard: the number of store reads per turn).
import type { SessionKey, SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk'
import { describe, expect, it } from 'vitest'
import { createStoreAdapter, partId } from '../../src/store/adapter.ts'
import { countGuard } from '../../../shared/testing/count-guard.ts'
import { PROXY_URL, fakeEgress } from '../run/support/fake-egress.ts'

const key: SessionKey = { projectKey: '-work-chat-1', sessionId: '7b0f8f0e-2a8c-4f4e-9d36-0c1c7f6b2a11' }
const sub: SessionKey = { ...key, subpath: 'subagents/agent-1' }
const T0 = 1_700_000_000_000
const mainId = JSON.stringify([key.projectKey, key.sessionId, null])

function seeded(n: number) {
  const egress = fakeEgress()
  egress.parts.set(mainId, new Map(Array.from({ length: n }, (_, i) => [partId(T0 + i, 1), [{ type: 'user', uuid: `h${i}` }]])))
  const loads: unknown[] = []
  const real = egress.fetch
  egress.fetch = (url, init) => {
    if (url.endsWith('/store/load')) loads.push(JSON.parse(String(init.body)))
    return real(url, init)
  }
  return { egress, loads, expect: { mainEntries: n, lastUuid: `h${n - 1}`, lastUuidIndex: n - 1 } }
}

/** One turn: two main entries (and, on turn 1, one subagent entry), then the checkpoint. */
async function turn(a: ReturnType<typeof createStoreAdapter>, n: number) {
  await a.store.append(key, [{ type: 'user', uuid: `u${n}` }])
  if (n === 1) await a.store.append(sub, [{ type: 'assistant', uuid: 's1' }])
  await a.store.append(key, [{ type: 'assistant', uuid: `a${n}` }, { type: 'meta' } as unknown as SessionStoreEntry])
  return a.checkpoint()
}

describe('a kept process\'s turns on one adapter', () => {
  for (const delta of [false, true]) {
    it(`each checkpoint checks and reports its own turn, and its loads don't grow (delta ${delta ? 'on' : 'off'})`, async () => {
      const s = seeded(10)
      let t = 0
      const a = createStoreAdapter({ fetch: s.egress.fetch, proxyUrl: PROXY_URL, now: () => T0 + 1000 + t++, expect: s.expect, delta })
      expect(await a.store.load(key)).toHaveLength(10)
      const perTurn: unknown[][] = []
      for (let n = 1; n <= 3; n++) {
        const before = s.loads.length
        if (n > 1) a.beginTurn()
        const cp = await turn(a, n)
        perTurn.push(s.loads.slice(before))
        // This turn's uuids only (two main, plus the subagent's on turn 1); the main state is the whole transcript's.
        expect(cp).toEqual({ ok: true, entries: n === 1 ? 3 : 2, repaired: 0, main: { mainEntries: 10 + 3 * n, lastUuid: `a${n}`, lastUuidIndex: 10 + 3 * n - 2 } })
      }
      // Turn 1 checks the main key and the subagent key; later turns only the main key (and, with delta, the base's move).
      expect(perTurn.map((l) => l.length)).toEqual(delta ? [2, 2, 2] : [2, 1, 1])
      if (delta) {
        // A later turn's check reads from the last part the turn before saw: its own parts only.
        const lastPart = (k: SessionKey) => [...s.egress.parts.get(JSON.stringify([k.projectKey, k.sessionId, k.subpath ?? null]))!.keys()].sort().at(-1)
        expect(perTurn[2]).toEqual([{ key, delta: { after: expect.any(String) } }, { key, delta: { after: (perTurn[2]![0] as { delta: { after: string } }).delta.after } }])
        expect((perTurn[2]![0] as { delta: { after: string } }).delta.after < lastPart(key)!).toBe(true)
        // Then a fresh process resumes the store from the last checkpoint and gets exactly the transcript.
        const fresh = createStoreAdapter({ fetch: s.egress.fetch, proxyUrl: PROXY_URL, expect: { mainEntries: 19, lastUuid: 'a3', lastUuidIndex: 17 }, delta: true })
        const all = (await fresh.store.load(key))!.map((e) => e.uuid ?? e.type)
        expect(all).toEqual([...Array.from({ length: 10 }, (_, i) => `h${i}`), 'u1', 'a1', 'meta', 'u2', 'a2', 'meta', 'u3', 'a3', 'meta'])
        expect(fresh.resumeCheck()).toEqual({ state: 'ok' })
      }
    })
  }

  it('a part another writer added at or before the new base between turns: the base stays back, and the turn gets the full check', async () => {
    const s = seeded(4)
    let t = 0
    const logs: Record<string, unknown>[] = []
    const a = createStoreAdapter({ fetch: s.egress.fetch, proxyUrl: PROXY_URL, now: () => T0 + 1000 + t++, expect: s.expect, delta: true, log: (e) => logs.push(e) })
    await a.store.load(key)
    expect(await turn(a, 1)).toMatchObject({ ok: true, main: { mainEntries: 7 } })
    // A late append from an earlier attempt, sorting among this process's parts.
    s.egress.parts.get(mainId)!.set(partId(T0 + 1000, 9), [{ type: 'user', uuid: 'late' }])
    const before = s.loads.length
    a.beginTurn()
    // The whole transcript, the late part counted, as a full reload counts it.
    expect(await turn(a, 2)).toEqual({ ok: true, entries: 2, repaired: 0, main: { mainEntries: 11, lastUuid: 'a2', lastUuidIndex: 9 } })
    expect(s.loads.slice(before).at(-1)).toEqual({ key, delta: { after: null } })
    expect(logs).toEqual([{ type: 'store_base_not_moved', key: 'main', want: 6, now: 7 }])
  })

  it('a kept turn reads the store the same number of times in a chat of 50 turns as in one of 200: delta reads only, no full load', async () => {
    const FILE = 'runner/test/store/kept-turns.test.ts'
    const PATH = 'for a kept turn (a chat\'s second message and after)'
    // A turn stores 4 parts (the person's message, a tool call, its result, the answer).
    for (const storedTurns of [50, 200]) {
      const s = seeded(storedTurns * 4)
      let t = 0
      const a = createStoreAdapter({ fetch: s.egress.fetch, proxyUrl: PROXY_URL, now: () => T0 + 1000 + t++, expect: s.expect, delta: true })
      await a.store.load(key)
      await turn(a, 1)
      const perTurn: Record<string, unknown>[][] = []
      for (let n = 2; n <= 4; n++) {
        const before = s.loads.length
        a.beginTurn()
        await turn(a, n)
        perTurn.push(s.loads.slice(before) as Record<string, unknown>[])
      }
      const what = `store reads of a kept turn in a chat of ${storedTurns} turns`
      expect(perTurn.map(l => l.length), countGuard(PATH, what, FILE)).toEqual([2, 2, 2])
      expect(perTurn.flat().filter(l => !('delta' in l)), countGuard(PATH, `full session loads in a chat of ${storedTurns} turns`, FILE)).toEqual([])
    }
  })
})
