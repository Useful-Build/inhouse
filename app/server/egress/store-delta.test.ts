// The store's delta load and the runner's delta check, on the real route and R2. Ways it can fail, written first:
//  1. a delta load returns a part at or before `after`, misses one after it, misses a page past 1,000 parts, or names
//     the wrong last part; an `after` that isn't a part id is taken;
//  2. reading ahead changes the order, holds more than its window, or hides a part that isn't a JSON array;
//  3. a token for chat A loads chat B's parts with the option, whatever it sends;
//  4. the delta check accepts when the full check refuses (or the other way), or reports another checkpoint, under lost,
//     duplicated, reordered or silently dropped appends, a run clock behind the last writer's, a load after the run's
//     own appends, or a subagent's transcript;
//  5. after many delta-checked turns, a fresh process resuming from the store alone sees another transcript than the
//     checkpoints said.
import { fc } from '@fast-check/vitest'
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { runs } from '../../shared/testing/prop-runs.ts'
import { sessionKey } from '../db/r2-keys.ts'
import { createRunTokens } from '../do/brand-agent/tokens.ts'
import { handleEgress } from './index.ts'
import { storeRoute, STORE_READ_AHEAD } from './store.ts'
import { egressRequest, FakeEgressRpc, GRANT, harness, NO_CAPTURE } from './testing/harness.ts'
import {
  adapterModule, expectOf, PROXY_URL, sdkAppend, stateOf, storeFetch, type Adapter, type CheckpointResult, type Entry, type Fetch, type Key, type MainState,
} from './testing/store-session.ts'

const bucket = env.FILES
const KEY: Key = { projectKey: '/work/project', sessionId: GRANT.sessionId }
const sha = async (s: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map(b => b.toString(16).padStart(2, '0')).join('')
const part = (n: number) => `${String(n).padStart(15, '0')}-000001`
let u = 0
const uniqGrant = () => ({ ...GRANT, chatId: `delta-${++u}`, turnId: `t_d${u}` })
const post = async (h: Awaited<ReturnType<typeof harness>>, path: string, body: unknown, token?: string) => handleEgress(egressRequest(path, { body, token }), h.deps, NO_CAPTURE)
const load = async (h: Awaited<ReturnType<typeof harness>>, key: Key, after: string | null) => (await post(h, '/store/load', { key, delta: { after } })).json()

describe('the delta load (failures 1, 2)', () => {
  it('answers the parts after `after`, in part order, with the last part listed', async () => {
    const h = await harness({ bucket }, uniqGrant())
    expect(await load(h, KEY, null)).toEqual({ entries: null, last: null })
    for (const n of [1, 2, 3]) expect((await post(h, '/store/append', { key: KEY, entries: [{ type: 'x', uuid: `u${n}` }], part: part(n) })).status).toBe(200)
    expect((await post(h, '/store/append', { key: { ...KEY, subpath: 'a' }, entries: [{ type: 's', uuid: 's1' }], part: part(9) })).status).toBe(200)
    expect(await load(h, KEY, null)).toEqual({ entries: [{ type: 'x', uuid: 'u1' }, { type: 'x', uuid: 'u2' }, { type: 'x', uuid: 'u3' }], last: part(3) })
    expect(await load(h, KEY, part(1))).toEqual({ entries: [{ type: 'x', uuid: 'u2' }, { type: 'x', uuid: 'u3' }], last: part(3) })
    // Between two parts, and past the last: an empty answer keeps `after` as the last.
    expect(await load(h, KEY, `${String(2).padStart(15, '0')}-000000`)).toEqual({ entries: [{ type: 'x', uuid: 'u2' }, { type: 'x', uuid: 'u3' }], last: part(3) })
    expect(await load(h, KEY, part(3))).toEqual({ entries: [], last: part(3) })
    expect(await load(h, KEY, part(8))).toEqual({ entries: [], last: part(8) })
    // A subagent's transcript is its own.
    expect(await load(h, { ...KEY, subpath: 'a' }, null)).toEqual({ entries: [{ type: 's', uuid: 's1' }], last: part(9) })
    // The plain load is unchanged.
    expect(await (await post(h, '/store/load', { key: KEY })).json()).toEqual({ entries: [{ type: 'x', uuid: 'u1' }, { type: 'x', uuid: 'u2' }, { type: 'x', uuid: 'u3' }] })
  })

  it('a part with no entries ends neither load early nor never', async () => {
    const h = await harness({ bucket }, uniqGrant())
    for (const [n, entries] of [[1, []], [2, [{ type: 'x', uuid: 'u2' }]], [3, []]] as const) expect((await post(h, '/store/append', { key: KEY, entries, part: part(n) })).status).toBe(200)
    expect(await (await post(h, '/store/load', { key: KEY })).json()).toEqual({ entries: [{ type: 'x', uuid: 'u2' }] })
    expect(await load(h, KEY, null)).toEqual({ entries: [{ type: 'x', uuid: 'u2' }], last: part(3) })
    expect(await load(h, KEY, part(2))).toEqual({ entries: [], last: part(3) })
  })

  it('refuses an `after` that is not a part id, and an unknown option', async () => {
    const h = await harness({ bucket }, uniqGrant())
    for (const after of ['../m', '', '1', `${part(1)}.json`, `${part(1)}/x`, 1]) {
      const res = await post(h, '/store/load', { key: KEY, delta: { after } })
      expect(res.status, String(after)).toBe(400)
    }
    expect((await post(h, '/store/load', { key: KEY, delta: { after: null, from: part(1) } })).status).toBe(400)
    expect((await post(h, '/store/load', { key: KEY, since: part(1) })).status).toBe(400)
  })

  it('pages R2 past 1,000 parts after `after`, in part order', async () => {
    const g = uniqGrant()
    const h = await harness({ bucket }, g)
    const project = await sha(KEY.projectKey)
    const n = 1105
    await Promise.all(Array.from({ length: n }, (_, i) => bucket.put(sessionKey(g.chatId, g.sessionId, project, 'm', part(i)), JSON.stringify([{ type: 'x', uuid: `e${i}` }]))))
    const body = (await load(h, KEY, part(50))) as { entries: { uuid: string }[]; last: string }
    expect(body.entries.map(e => e.uuid)).toEqual(Array.from({ length: n - 51 }, (_, i) => `e${i + 51}`))
    expect(body.last).toBe(part(n - 1))
  })

  it('reads ahead within its window, in part order, and a part that is not a JSON array still errors the load', async () => {
    const g = uniqGrant()
    const sizes = Array.from({ length: 40 }, (_, i) => (i === 7 ? 3000 : 100))
    let inFlight = 0
    let most = 0
    const fake = (text: (i: number) => string) => ({
      list: async ({ prefix }: { prefix: string }) => ({ objects: sizes.map((size, i) => ({ key: `${prefix}${part(i)}.json`, size })), truncated: false, delimitedPrefixes: [] }),
      get: async (k: string) => {
        most = Math.max(most, ++inFlight)
        await Promise.resolve()
        inFlight--
        const i = Number(k.slice(-'000000000000000-000001.json'.length).slice(0, 15))
        return { text: async () => text(i) }
      },
    })
    const ok = await harness({ bucket: fake(i => `[{"type":"x","n":${i}}]`) as never }, g)
    const req = () => egressRequest('/store/load', { body: { key: KEY, delta: { after: null } } })
    const res = await storeRoute(req(), '/store/load', g, ok.deps, { parts: 8, bytes: 1000 })
    const body = (await res.json()) as { entries: { n: number }[] }
    expect(body.entries.map(e => e.n)).toEqual(sizes.map((_, i) => i))
    expect(most).toBeLessThanOrEqual(8)
    expect(most).toBeGreaterThan(1)
    const bad = await harness({ bucket: fake(i => (i === 20 ? '{"x":1}' : '[]')) as never }, g)
    await expect((await storeRoute(req(), '/store/load', g, bad.deps, STORE_READ_AHEAD)).text()).rejects.toThrow()
  })
})

describe('scope with the delta option (failure 3)', () => {
  const sessionA = '00000000-0000-4000-8000-0000000000a3'
  const sessionB = '00000000-0000-4000-8000-0000000000b3'
  it("chat A's token never loads chat B's parts with the option, whatever it sends", async () => {
    await runInDurableObject(env.BRAND_AGENT.getByName('w3-delta-scope'), async (_i, state) => {
      const now = 1_800_000_000_000
      const tokens = createRunTokens(state.storage.sql, () => now)
      const base = { runId: 'r_ds', model: 'claude-sonnet-5-5', sideModel: 'claude-haiku-5-5' }
      const chatA = `dscope-a-${Date.now()}`
      const chatB = `dscope-b-${Date.now()}`
      const tokenA = await tokens.mint({ ...base, turnId: 't_da', chatId: chatA, sessionId: sessionA, memberId: 'm_a' }, now)
      const tokenB = await tokens.mint({ ...base, turnId: 't_db', chatId: chatB, sessionId: sessionB, memberId: 'm_b' }, now)
      const h = await harness({ bucket, rpc: new FakeEgressRpc(tokens, () => now) })
      for (const p of ['p', `sessions/${chatB}`]) {
        for (const subpath of [undefined, 'x']) {
          const key = { projectKey: p, sessionId: sessionB, ...(subpath === undefined ? {} : { subpath }) }
          await handleEgress(egressRequest('/store/append', { body: { key, entries: [{ type: 'secret-of-b', uuid: 'b' }], part: part(5) }, token: tokenB }), h.deps, NO_CAPTURE)
        }
      }
      await fc.assert(fc.asyncProperty(
        fc.record({
          sessionId: fc.constantFrom(sessionA, sessionB),
          projectKey: fc.constantFrom('p', '../p', `sessions/${chatB}`, chatB, `../../${chatB}/${sessionB}`),
          subpath: fc.option(fc.constantFrom('x', '../m', `../../${chatB}`, '%2e%2e'), { nil: undefined }),
          after: fc.constantFrom(null, part(0), part(4)),
          headers: fc.dictionary(fc.constantFrom('x-chat-id', 'x-inhouse-chat', 'x-session-id'), fc.constantFrom(chatB, sessionB)),
        }),
        async o => {
          const key = { projectKey: o.projectKey, sessionId: o.sessionId, ...(o.subpath === undefined ? {} : { subpath: o.subpath }) }
          const res = await handleEgress(egressRequest('/store/load', { body: { key, delta: { after: o.after } }, token: tokenA, headers: o.headers }), h.deps, NO_CAPTURE)
          const text = await res.text()
          expect(text).not.toContain('secret-of-b')
          if (o.sessionId !== sessionA) expect(res.status).toBe(403)
          else expect(JSON.parse(text)).toEqual(o.after === null ? { entries: null, last: null } : { entries: [], last: o.after })
        },
      ), { numRuns: runs('default') })
    })
  })
})

// The SDK's side of a run, as the property draws it.
type Fault = 'ok' | 'drop' | 'lostReply' | 'silentLoss' | 'twice'
type Scenario = {
  history: Entry[][]
  batches: { sub: boolean; entries: Entry[]; together: boolean }[]
  loadAt: number | null
  skew: boolean
  faults: Fault[]
}

const T_HISTORY = 1_700_000_000_000
const SUB: Key = { ...KEY, subpath: 'agents/helper-1' }

/** One world: a chat seeded with `s.history`, then one run of the adapter (delta or full) with the faults drawn. */
async function runWorld(s: Scenario, delta: boolean): Promise<{ cp: CheckpointResult; store: string[][]; main: MainState }> {
  const { createStoreAdapter, partId } = await adapterModule()
  const g = uniqGrant()
  const project = await sha(KEY.projectKey)
  await Promise.all(s.history.map((b, i) => bucket.put(sessionKey(g.chatId, g.sessionId, project, 'm', partId(T_HISTORY + i, 1)), JSON.stringify(b))))
  const proxy = await storeFetch(bucket, g)
  // A fault is drawn for each attempt of each part (its counter, then its attempt), so both worlds meet the same ones
  // whatever order the requests complete in. From the fourth attempt on (the repair's), every append goes through.
  const attempts = new Map<string, number>()
  const fetch: Fetch = async (url, init) => {
    if (!url.endsWith('/store/append')) return proxy.fetch(url, init)
    const p = (JSON.parse(String(init.body)) as { part: string }).part
    const attempt = attempts.get(p) ?? 0
    attempts.set(p, attempt + 1)
    const fault = attempt >= 3 ? 'ok' : s.faults[(Number(p.slice(-6)) * 3 + attempt) % s.faults.length]!
    if (fault === 'drop') return new Response('{"error":"down"}', { status: 503 })
    if (fault === 'silentLoss') return Response.json({})
    const res = await proxy.fetch(url, init)
    if (fault === 'twice') return proxy.fetch(url, init)
    return fault === 'lostReply' ? new Response('{"error":"lost"}', { status: 502 }) : res
  }
  let tick = 0
  const now = () => (s.skew ? T_HISTORY - 500 : T_HISTORY + 10_000) + tick++
  const a: Adapter = createStoreAdapter({ fetch, proxyUrl: PROXY_URL, now, expect: s.loadAt === null ? null : expectOf(stateOf(s.history.flat())), delta })
  const sdkLoad = () => a.store.load(KEY).then(() => undefined, () => undefined)
  for (let i = 0; i < s.batches.length; ) {
    if (s.loadAt === i) await sdkLoad()
    let j = i + 1
    while (j < s.batches.length && s.batches[j]!.together && s.loadAt !== j) j++
    await Promise.all(s.batches.slice(i, j).map(b => sdkAppend(a, b.sub ? SUB : KEY, b.entries)))
    i = j
  }
  if (s.loadAt !== null && s.loadAt >= s.batches.length) await sdkLoad()
  const cp = await a.checkpoint()
  const prefix = `sessions/${g.chatId}/`
  const listed = (await bucket.list({ prefix })).objects.map(o => o.key).sort()
  const store = await Promise.all(listed.map(async k => [k.slice(prefix.length), await (await bucket.get(k))!.text()]))
  const whole = (await (await post(await harness({ bucket }, g), '/store/load', { key: KEY })).json()) as { entries: Entry[] | null }
  return { cp, store, main: stateOf(whole.entries ?? []) }
}

describe('the delta check is the full check (failures 4, 5)', () => {
  let ids = 0
  const entry = fc.boolean().map(withUuid => (withUuid ? { type: 'line', uuid: `u-${++ids}` } : { type: 'meta' }))
  const scenario: fc.Arbitrary<Scenario> = fc.record({
    history: fc.array(fc.array(entry, { minLength: 1, maxLength: 3 }), { maxLength: 6 }),
    batches: fc.array(fc.record({ sub: fc.boolean(), entries: fc.array(entry, { minLength: 1, maxLength: 3 }), together: fc.boolean() }), { minLength: 1, maxLength: 8 }),
    loadAt: fc.option(fc.nat({ max: 8 }), { nil: null }),
    skew: fc.boolean(),
    faults: fc.array(fc.constantFrom<Fault>('ok', 'ok', 'ok', 'drop', 'lostReply', 'silentLoss', 'twice'), { minLength: 1, maxLength: 24 }),
  })

  it('accepts exactly when the full check accepts, with the same checkpoint, whatever happened to the appends', async () => {
    await fc.assert(fc.asyncProperty(scenario, async s => {
      const full = await runWorld(s, false)
      const delta = await runWorld(s, true)
      expect(delta.cp).toEqual(full.cp)
      expect(delta.store).toEqual(full.store)
      // An accepted checkpoint is the store's own state.
      if (delta.cp.ok && delta.cp.main !== null) expect(delta.cp.main).toEqual(delta.main)
    }), { numRuns: runs('default') })
  })

  it('a fresh process resumes from the store alone after many delta-checked turns, at the checkpoints the turns reported', async () => {
    const { createStoreAdapter } = await adapterModule()
    const g = uniqGrant()
    const written: Entry[] = []
    let expected: MainState | null = null
    let tick = 0
    const now = () => T_HISTORY + tick++
    for (let turn = 0; turn < 12; turn++) {
      const proxy = await storeFetch(bucket, g)
      const a = createStoreAdapter({ fetch: proxy.fetch, proxyUrl: PROXY_URL, now, expect: expectOf(expected), delta: true })
      if (turn > 0) expect(await a.store.load(KEY)).toEqual(written)
      expect(a.resumeCheck()).toEqual({ state: 'ok' })
      proxy.reset()
      const mine: Entry[][] = [[{ type: 'user', uuid: `q${turn}` }], [{ type: 'meta' }, { type: 'assistant', uuid: `a${turn}` }], [{ type: 'meta' }]]
      for (const b of mine) expect(await sdkAppend(a, KEY, b)).toBe(true)
      if (turn % 3 === 1) expect(await sdkAppend(a, { ...KEY, subpath: `agents/t${turn}` }, [{ type: 'sub', uuid: `s${turn}` }])).toBe(true)
      written.push(...mine.flat())
      proxy.reset()
      const cp = await a.checkpoint()
      expect(cp).toMatchObject({ ok: true })
      if (!cp.ok) return
      expect(cp.main).toEqual(stateOf(written))
      // One request a key, whatever the chat's length.
      expect(proxy.counts.requests).toBe(turn % 3 === 1 ? 2 : 1)
      expected = cp.main
    }
    for (const delta of [false, true]) {
      const proxy = await storeFetch(bucket, g)
      const fresh = createStoreAdapter({ fetch: proxy.fetch, proxyUrl: PROXY_URL, expect: expectOf(expected), delta })
      const entries = await fresh.store.load(KEY)
      expect(entries).toEqual(written)
      expect(stateOf(entries ?? [])).toEqual(expected)
      expect(fresh.resumeCheck()).toEqual({ state: 'ok' })
    }
  })
})
