// ScriptApi, the one object a script reaches Failure modes:
// - the call past MAX_CALLS, or a read past MAX_READ_BYTES in all, reaches the upstream or returns data;
// - two calls in flight at once (Promise.all pulls many responses into hub memory);
// - a call after close (run settled or deadline) reaches the client, queued or new; a late answer is returned;
// - a refusal carries upstream text instead of the fixed HubError message;
// - a non-string query or non-plain variables reach the client;
// - after Shopify answers THROTTLED, a later Shopify call (either way in) reaches it before the wait has passed.
import { describe, expect, it } from 'vitest'
import { CODE_BYTES_MESSAGE, CODE_CALLS_MESSAGE, CODE_CLOSED_MESSAGE, ScriptApi, type ScriptClient } from './api'
import { DEADLINE_MS, MAX_CALLS, MAX_READ_BYTES } from './caps'
import type { HubResult } from '../index/contract'
import { FAILED_READS_MAX, READ_NAME } from '../index/schemas'
import { noTools } from './testing/kit'
import type { ScriptToolAnswer, ScriptTools } from './types'

type Pending = { document: string; resolve: (r: HubResult<{ data: unknown }>) => void }

/** A client whose answers the test releases by hand, recording how many are in flight. */
class HandClient implements ScriptClient {
  seen: { document: string; apiVersion?: string }[] = []
  pending: Pending[] = []
  inFlight = 0
  maxInFlight = 0
  graphql(document: string, _variables?: Record<string, unknown>, apiVersion?: string): Promise<HubResult<{ data: unknown }>> {
    this.seen.push({ document, apiVersion })
    this.inFlight++
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight)
    return new Promise(resolve => {
      this.pending.push({
        document,
        resolve: r => {
          this.inFlight--
          resolve(r)
        },
      })
    })
  }
}

/** Answers at once with `data`. */
const instant = (data: (i: number) => unknown): ScriptClient & { calls: number } => {
  const c = {
    calls: 0,
    async graphql() {
      return { ok: true as const, value: { data: data(c.calls++) } }
    },
  }
  return c
}

const tick = () => new Promise<void>(r => queueMicrotask(r))
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await tick()
}

describe('ScriptApi', () => {
  it('sends the pinned API version and returns { data }', async () => {
    const c = new HandClient()
    const api = new ScriptApi(c, '2026-10', {}, noTools)
    const p = api.graphql('{ shop { currencyCode } }', { a: 1 })
    await settle()
    c.pending[0]!.resolve({ ok: true, value: { data: { shop: { currencyCode: 'USD' } } } })
    expect(await p).toEqual({ data: { shop: { currencyCode: 'USD' } } })
    expect(c.seen).toEqual([{ document: '{ shop { currencyCode } }', apiVersion: '2026-10' }])
  })

  it('the call past MAX_CALLS throws without reaching the client', async () => {
    const c = instant(() => ({ n: 1 }))
    const api = new ScriptApi(c, '2026-10', {}, noTools)
    for (let i = 0; i < MAX_CALLS; i++) await api.graphql('{ a }')
    await expect(api.graphql('{ a }')).rejects.toThrow(CODE_CALLS_MESSAGE)
    expect(c.calls).toBe(MAX_CALLS)
  })

  it('reading MAX_READ_BYTES + 1 byte in all throws on the call that crosses', async () => {
    // JSON of a string of n characters is n + 2 bytes.
    const half = MAX_READ_BYTES / 2 - 2
    // Two strings fill the budget exactly; the third answer, `0`, is one byte more.
    const c = instant(i => (i < 2 ? 'x'.repeat(half) : 0))
    const api = new ScriptApi(c, '2026-10', {}, noTools)
    await api.graphql('{ a }')
    await api.graphql('{ a }')
    expect(api.bytes).toBe(MAX_READ_BYTES)
    await expect(api.graphql('{ a }')).rejects.toThrow(CODE_BYTES_MESSAGE)
  })

  it('Promise.all over n calls: never two in flight, answered in call order', async () => {
    const n = 3
    const order = [2, 0, 1]
    const c = new HandClient()
    const api = new ScriptApi(c, '2026-10', {}, noTools)
    const all = Promise.all(Array.from({ length: n }, (_, i) => api.graphql(`{ q${i} }`)))
    for (let i = 0; i < n; i++) {
      await settle()
      expect(c.pending.length).toBe(1)
      c.pending.shift()!.resolve({ ok: true, value: { data: order[i] } })
    }
    expect((await all).map(r => r.data)).toEqual(order)
    expect(c.maxInFlight).toBe(1)
    expect(c.seen.map(s => s.document)).toEqual(Array.from({ length: n }, (_, i) => `{ q${i} }`))
  })

  it('after close, queued and new calls are refused without reaching the client; a late answer is dropped', async () => {
    const c = new HandClient()
    let refused = 0
    const api = new ScriptApi(c, '2026-10', { refused: () => refused++ }, noTools)
    const first = api.graphql('{ one }')
    const queued = api.graphql('{ two }')
    await settle()
    api.close()
    c.pending[0]!.resolve({ ok: true, value: { data: 'late' } })
    await expect(first).rejects.toThrow(CODE_CLOSED_MESSAGE)
    await expect(queued).rejects.toThrow(CODE_CLOSED_MESSAGE)
    await expect(api.graphql('{ three }')).rejects.toThrow(CODE_CLOSED_MESSAGE)
    expect(c.seen.map(s => s.document)).toEqual(['{ one }'])
    expect(refused).toBe(3)
  })

  it('a failure is the fixed HubError text for its code; field not allowed is kept', async () => {
    const answers: HubResult<{ data: unknown }>[] = [
      { ok: false, error: { code: 'upstream_rejected', message: 'upstream rejected the request: ACCESS_DENIED secret body' } },
      { ok: false, error: { code: 'invalid_args', message: 'invalid arguments: field not allowed' } },
      { ok: false, error: { code: 'invalid_args', message: 'invalid arguments: something else' } },
      { ok: false, error: { code: 'write_refused', message: 'writes are refused' } },
      { ok: false, error: { code: 'scope_mismatch', message: 'x', missingScope: 'read_customers' } },
      { ok: false, error: { code: 'scope_mismatch', message: 'missing read_customers', missingScope: 'read_customers and more words' } },
      { ok: false, error: { code: 'scope_mismatch', message: 'x', missingScope: 'read_reports' } },
    ]
    const c = { i: 0, async graphql() { return answers[c.i++]! } }
    const api = new ScriptApi(c, '2026-10', {}, noTools)
    await expect(api.graphql('{ a }')).rejects.toThrow(/^upstream_rejected: upstream rejected the request$/)
    await expect(api.graphql('{ a }')).rejects.toThrow(/^invalid_args: invalid arguments: field not allowed$/)
    await expect(api.graphql('{ a }')).rejects.toThrow(/^invalid_args: invalid arguments$/)
    await expect(api.graphql('{ a }')).rejects.toThrow(/^write_refused: writes are refused$/)
    // A missing permission keeps its name, by the error's own field alone.
    await expect(api.graphql('{ a }')).rejects.toThrow(/^scope_mismatch: granted scopes do not match the connector: missing read_customers$/)
    await expect(api.graphql('{ a }')).rejects.toThrow(/^scope_mismatch: granted scopes do not match the connector$/)
    // Analytics may be refused with the permission given, so both things it needs are named.
    await expect(api.graphql('{ a }')).rejects.toThrow(/^scope_mismatch: granted scopes do not match the connector: missing read_reports or level 2 protected customer data access$/)
  })

  it('after MAX_READ_BYTES is crossed, later calls never reach the client', async () => {
    const c = instant(i => (i === 0 ? 'x'.repeat(MAX_READ_BYTES) : 0))
    const api = new ScriptApi(c, '2026-10', {}, noTools)
    await expect(api.graphql('{ a }')).rejects.toThrow(CODE_BYTES_MESSAGE)
    await expect(api.graphql('{ a }')).rejects.toThrow(CODE_BYTES_MESSAGE)
    expect(c.calls).toBe(1)
  })

  it('variables: arrays with named props, Proxies and depth 40 are refused, nothing called, nothing upstream', async () => {
    let upstream = 0
    const c = { async graphql() { upstream++; return { ok: true as const, value: { data: null } } } }
    let called = false
    const toJSON = () => {
      called = true
      return {}
    }
    const throwing = new Proxy({}, { ownKeys: () => { throw new Error('trap') } })
    const revocable = Proxy.revocable({}, {})
    revocable.revoke()
    let deep: unknown = 'x'
    for (let i = 0; i < 40; i++) deep = { d: deep }
    const refused: unknown[] = [
      { a: Object.assign(['a'], { toJSON }) },
      { a: { b: [Object.assign([1], { extra: 1 })] } },
      { a: [1, , 3] },
      throwing,
      { nested: throwing },
      revocable.proxy,
      { nested: [revocable.proxy] },
      new Proxy({ f: () => 1 }, {}),
      { nested: new Proxy({ toJSON }, {}) },
      deep,
      { [Symbol('s')]: 1 },
    ]
    // A fresh object per case: the cap on calls would otherwise answer first.
    for (const [i, v] of refused.entries()) await expect(new ScriptApi(c, '2026-10', {}, noTools).graphql('{ a }', v), `case ${i}`).rejects.toThrow(/^invalid_args: /)
    expect(called).toBe(false)
    expect(upstream).toBe(0)
  })

  it('a __proto__ key stays a plain key on the copy', async () => {
    const seen: unknown[] = []
    const c = { async graphql(_d: string, v?: Record<string, unknown>) { seen.push(v); return { ok: true as const, value: { data: null } } } }
    await new ScriptApi(c, '2026-10', {}, noTools).graphql('{ a }', JSON.parse('{"__proto__": {"polluted": 1}, "q": "x"}'))
    const v = seen[0] as Record<string, unknown>
    expect(Object.getPrototypeOf(v)).toBe(Object.prototype)
    expect(JSON.stringify(v)).toBe('{"__proto__":{"polluted":1},"q":"x"}')
  })

  it('variables: functions, toJSON callbacks, class instances and over 16 KiB never reach the client; the client gets a plain copy (review H1)', async () => {
    const seen: unknown[] = []
    const c = { async graphql(_d: string, v?: Record<string, unknown>) { seen.push(v); return { ok: true as const, value: { data: null } } } }
    const api = new ScriptApi(c, '2026-10', {}, noTools)
    let called = false
    const refused: unknown[] = [
      { f: () => 1 },
      { nested: { deep: [1, { g() {} }] } },
      { toJSON: () => { called = true; return {} } },
      { a: { toJSON: () => { called = true; return 1 } } },
      { d: new Date() },
      { n: Number.NaN },
      { big: 'x'.repeat(16 * 1024) },
      { many: Array.from({ length: 20_000 }, () => 0) },
      { get g() { called = true; return 1 } },
    ]
    for (const v of refused) await expect(api.graphql('{ a }', v), JSON.stringify(Object.keys(v as object))).rejects.toThrow(/^invalid_args: /)
    expect(called).toBe(false)
    expect(seen).toEqual([])
    const ok = { first: 1, q: 'sku:"a"', list: [1, 'b', null, true], o: { x: 1 } }
    await api.graphql('{ a }', ok)
    expect(seen).toEqual([ok])
    expect(seen[0]).not.toBe(ok)
  })

  it('a non-string query or non-plain variables never reach the client', async () => {
    const c = instant(() => null)
    const api = new ScriptApi(c, '2026-10', {}, noTools)
    await expect(api.graphql(42)).rejects.toThrow(/invalid_args/)
    await expect(api.graphql('{ a }', new Date())).rejects.toThrow(/invalid_args/)
    expect(c.calls).toBe(0)
  })
})

describe('S-22: Shopify\'s throttling holds the script\'s later Shopify calls', () => {
  /** A Shopify client that answers THROTTLED (rate_limited, 2 s) on its first call and data after. */
  const throttledOnce = () => {
    const c = {
      calls: 0,
      async graphql(): Promise<HubResult<{ data: unknown }>> {
        c.calls += 1
        return c.calls === 1 ? { ok: false, error: { code: 'rate_limited', message: 'rate limited by the upstream', retryAfterMs: 2000 } } : { ok: true, value: { data: 1 } }
      },
    }
    return c
  }
  /** A `tools` backend that records each call and answers at once. */
  const backend = (answer: (server: string) => ScriptToolAnswer = () => ({ ok: true, value: 'v', bytes: 1 })) => {
    const seen: string[] = []
    const tools: ScriptTools = { name: (server, tool) => `${server}_${tool}`, call: async server => (seen.push(server), answer(server)) }
    return { seen, tools }
  }

  it('a throttled answer says how long to wait; until then shop.graphql and tools.shopify are refused here, counted; after it, they go', async () => {
    let now = 1_000
    const c = throttledOnce()
    const b = backend()
    const api = new ScriptApi(c, '2026-10', { now: () => now }, b.tools)
    await expect(api.graphql('{ a }')).rejects.toThrow('rate_limited: rate limited by the upstream; retry after 2000 ms')
    now += 500
    await expect(api.graphql('{ a }')).rejects.toThrow('rate_limited: rate limited by the upstream; retry after 1500 ms')
    await expect(api.call('shopify', 'orders_search', {})).rejects.toThrow('rate_limited: rate limited by the upstream; retry after 1500 ms')
    // Another server isn't Shopify: not held (the control).
    expect(await api.call('slack', 'search_public', {})).toBe('v')
    expect(c.calls).toBe(1)
    expect(b.seen).toEqual(['slack'])
    expect(api.calls).toBe(4)
    now += 1500
    expect(await api.graphql('{ a }')).toEqual({ data: 1 })
    expect(await api.call('shopify', 'orders_search', {})).toBe('v')
    expect(c.calls).toBe(2)
    expect(b.seen).toEqual(['slack', 'shopify'])
  })

  it('a wait past the script\'s deadline is clamped to the time it has left, in the text and the hold', async () => {
    let now = 0
    const c = { calls: 0, async graphql(): Promise<HubResult<{ data: unknown }>> { c.calls += 1; return { ok: false, error: { code: 'rate_limited', message: 'x', retryAfterMs: 10 * DEADLINE_MS } } } }
    const api = new ScriptApi(c, '2026-10', { now: () => now }, backend().tools)
    api.begin()
    now = 20_000
    await expect(api.graphql('{ a }')).rejects.toThrow(`retry after ${DEADLINE_MS - 20_000} ms`)
    now = 30_000
    await expect(api.call('shopify', 'orders_search', {})).rejects.toThrow(`retry after ${DEADLINE_MS - 30_000} ms`)
    expect(c.calls).toBe(1)
  })

  it('a throttled tools.shopify answer holds shop.graphql too; one with no wait holds nothing', async () => {
    let now = 0
    const c = instant(() => 1)
    const b = backend(server => (server === 'shopify' ? { ok: false, error: { code: 'rate_limited', message: 'x', retryAfterMs: 800 }, bytes: 0 } : { ok: true, value: 'v', bytes: 1 }))
    const api = new ScriptApi(c, '2026-10', { now: () => now }, b.tools)
    await expect(api.call('shopify', 'orders_search', {})).rejects.toThrow('retry after 800 ms')
    await expect(api.graphql('{ a }')).rejects.toThrow('retry after 800 ms')
    expect(c.calls).toBe(0)
    now = 800
    expect(await api.graphql('{ a }')).toEqual({ data: 1 })

    const plain = new ScriptApi(instant(() => 1), '2026-10', { now: () => 0 }, backend(() => ({ ok: false, error: { code: 'rate_limited', message: 'x' }, bytes: 0 })).tools)
    await expect(plain.call('shopify', 'orders_search', {})).rejects.toThrow(/^rate_limited: rate limited by the upstream$/)
    expect(await plain.graphql('{ a }')).toEqual({ data: 1 })
  })
})

describe('failedReads: which reads failed and which worked, by name', () => {
  const tools = (answer: () => ScriptToolAnswer): ScriptTools => ({ name: (server, tool) => (tool === 'nope' ? null : `${server}_${tool}`), call: async () => answer() })
  const answers = (...list: ScriptToolAnswer[]) => tools(() => list.shift()!)
  const bad = (code: 'upstream_unavailable' | 'invalid_args' | 'unknown_tool', unread?: true): ScriptToolAnswer => ({ ok: false, error: { code, message: 'x' }, bytes: 0, ...(unread ? { unread } : {}) })
  const good: ScriptToolAnswer = { ok: true, value: 'v', bytes: 1 }
  const api = (t: ScriptTools, client: ScriptClient = instant(() => 1)) => new ScriptApi(client, '2026-10', {}, t)
  const run = (a: ScriptApi, tool: string) => a.call('desk', tool).catch(() => {})
  /** Shopify answers each query by its text: a code to refuse it with, else data. */
  const shop = (codes: Record<string, 'upstream_rejected' | 'upstream_unavailable' | undefined>, message = 'x'): ScriptClient => ({
    graphql: async q => (codes[q] ? { ok: false, error: { code: codes[q]!, message } } : { ok: true, value: { data: 1 } }),
  })
  const ask = (a: ScriptApi, q: string, vars?: Record<string, unknown>) => a.graphql(q, vars).catch(() => {})

  it('a script that reads nothing says nothing', () => {
    expect(api(noTools).reads).toBeNull()
  })

  it('names each tool under how its last read went, a caught failure included', async () => {
    const a = api(answers(bad('upstream_unavailable'), good, bad('upstream_unavailable'), good))
    await run(a, 'search'); await run(a, 'search')
    expect(a.reads).toEqual({ failed: [], worked: ['desk_search'] })
    await run(a, 'get'); await run(a, 'list')
    expect(a.reads).toEqual({ failed: ['desk_get'], worked: ['desk_search', 'desk_list'] })
  })

  it('the script\'s own mistakes are no read', async () => {
    const a = api(answers(bad('invalid_args'), bad('unknown_tool')))
    await run(a, 'search'); await run(a, 'gone'); await run(a, 'nope')
    await a.call('desk', 'Bad Name').catch(() => {})
    await a.graphql(7).catch(() => {})
    expect(a.reads).toBeNull()
  })

  it('a paused or signed-out connection is a read that failed, whatever its code', async () => {
    const a = api(answers(bad('unknown_tool', true)))
    await run(a, 'search')
    expect(a.reads).toEqual({ failed: ['desk_search'], worked: [] })
  })

  it('a query Shopify refused as wrong is cleared by any later query that works', async () => {
    const a = api(noTools, shop({ '{ wrong }': 'upstream_rejected' }))
    await ask(a, '{ wrong }')
    expect(a.reads).toEqual({ failed: ['graphql'], worked: [] })
    await ask(a, '{ right }')
    expect(a.reads!.failed).toEqual([])
    expect(a.reads!.worked).toContain('graphql')
  })

  it('a query that failed otherwise, a denied one included, is cleared only by that same query', async () => {
    for (const client of [shop({ '{ orders }': 'upstream_unavailable' }), shop({ '{ orders }': 'upstream_rejected' }, 'refused: ACCESS_DENIED')]) {
      const a = api(noTools, client)
      await ask(a, '{ orders }'); await ask(a, '{ products }')
      expect(a.reads!.failed).toEqual([expect.stringMatching(/^graphql:[0-9a-f]{8}$/)])
      expect(JSON.stringify(a.reads)).not.toContain('orders')
    }
    const codes: Record<string, 'upstream_unavailable' | undefined> = { q: 'upstream_unavailable' }
    const a = api(noTools, shop(codes))
    await ask(a, 'q', { first: 1 })
    delete codes.q
    await ask(a, 'q', { first: 2 })
    expect(a.reads!.failed).toHaveLength(1)
    await ask(a, 'q', { first: 1 })
    expect(a.reads!.failed).toEqual([])
  })

  it('a read that throws stays failed after the next one works', async () => {
    let n = 0
    const a = api(tools(() => { if (n++ === 0) throw new Error('reset'); return good }))
    await run(a, 'search'); await run(a, 'get')
    expect(a.reads).toEqual({ failed: ['desk_search'], worked: ['desk_get'] })
  })

  it('reads in flight or queued when the script is stopped count', async () => {
    const a = api({ name: (s, t) => `${s}_${t}`, call: async () => good }, new HandClient())
    void a.graphql('{ a }')
    const queued = a.call('desk', 'search').catch(() => {})
    await settle()
    a.close()
    expect(a.reads!.failed).toEqual([expect.stringMatching(/^graphql:/), 'desk_search'])
    void queued
  })

  it('the call cap leaves its read failed, even when an earlier one of the tool works after', async () => {
    const a = api(tools(() => good))
    await Promise.all(Array.from({ length: MAX_CALLS + 1 }, () => run(a, 'search')))
    expect(a.reads).toEqual({ failed: ['desk_search'], worked: [] })
  })

  it('the byte cap leaves its read failed', async () => {
    const a = api(noTools, instant(() => 'x'.repeat(MAX_READ_BYTES)))
    await ask(a, '{ a }')
    expect(a.reads!.failed).toHaveLength(1)
  })

  it('every read a script can make fits in worked, so a rerun of a long one leaves no failure standing', async () => {
    const a = api(noTools, instant(() => 1))
    for (let i = 0; i < MAX_CALLS; i++) await ask(a, `{ q${i} }`)
    expect(a.reads!.worked).toHaveLength(MAX_CALLS + 1)
  })

  it('a query stopped by the size cap is cleared by a later smaller one that works', async () => {
    const codes: Record<string, 'result_too_large' | undefined> = { '{ big }': 'result_too_large' }
    const refused = api(noTools, { graphql: async q => (codes[q] ? { ok: false, error: { code: codes[q]!, message: 'x' } } : { ok: true, value: { data: 1 } }) })
    await ask(refused, '{ big }')
    expect(refused.reads!.failed).toEqual(['graphql'])
    await ask(refused, '{ small }')
    expect(refused.reads!.failed).toEqual([])
    // Past the byte cap nothing more goes upstream, in this script: the next one's query clears it.
    const spent = api(noTools, instant(() => 'x'.repeat(MAX_READ_BYTES)))
    await ask(spent, '{ crossing }')
    await ask(spent, '{ after }')
    expect(spent.reads!.failed).toEqual(['graphql'])
  })

  it('both lists are bounded, and every name fits the schema', async () => {
    const a = api(tools(() => bad('upstream_unavailable')))
    for (let i = 0; i < MAX_CALLS + FAILED_READS_MAX + 10; i++) await run(a, `t${i}`)
    expect(a.reads!.failed).toHaveLength(FAILED_READS_MAX)
    expect(a.reads!.failed.every(n => READ_NAME.test(n))).toBe(true)
  })
})
