// code_run's caps as a property (Stage 1 M4-K1, N47): over random mixes of `shop.graphql`, a compiled tool's call and a
// connection's read, fired all at once (`Promise.all`), ScriptApi over tools-binding.ts's backend holds
//  - one count of MAX_CALLS across every kind (never per tool or per kind): the call past it reaches nothing;
//  - one byte total across every kind, each answer charged what its upstream read before any shaping (the shaped value
//    the script gets is tiny): the call that crosses throws, and after it nothing more goes upstream;
//  - one call in flight across every upstream at once.
// The upstreams are fakes that answer sizes the property picks and count what reached them; a connection's fake holds
// its answer to the bytes it was told are left, as the wire does (sdk.ts `McpToolCall.budget`). N53's K1 plants that
// must turn this red: caps counted per tool; two calls in flight.
import fc from 'fast-check'
import { test } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { z } from 'zod'
import type { CallerScope } from '../index/contract'
import { hubError, ok } from '../index/errors'
import { buildRegistry, type ConnectionReadResult, type ConnectorModule, type ReadyGatewayDeps, type ScriptReadOptions } from '../registry/registry'
import { CODE_BYTES_MESSAGE, CODE_CALLS_MESSAGE, ScriptApi, type ScriptClient } from './api'
import { MAX_CALLS, MAX_READ_BYTES } from './caps'
import { scriptTools } from './tools-binding'

const run: CallerScope = { kind: 'run', runId: 'run-prop', principalId: 'p-1', requestId: 'req-prop' }
const tick = () => new Promise<void>(r => setTimeout(r, 0))

type Kind = 'graphql' | 'own' | 'conn'
type Step = { kind: Kind; size: number }

/** One shared view of every upstream: what reached each, and the most in flight at once across all of them. */
class Upstreams {
  reached: Kind[] = []
  inFlight = 0
  maxInFlight = 0
  async enter<T>(kind: Kind, answer: () => T): Promise<T> {
    this.reached.push(kind)
    this.inFlight++
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight)
    try {
      // A real hop: any second call let through meanwhile would be in flight beside this one.
      await tick()
      return answer()
    } finally {
      this.inFlight--
    }
  }
}

/** A Shopify-shaped connector whose tool reads one GraphQL answer of `size` characters and returns only its length. */
const shopifyLike: ConnectorModule = {
  id: 'shopify',
  accountId: 'shopify:store',
  scopes: { read: ['read_orders', 'read_returns'], required: ['read_returns'] },
  tools: [{
    name: 'orders_count',
    description: 'Counts.',
    mode: 'read',
    input: z.strictObject({ size: z.number().int().min(0) }),
    async run(ctx, { size }: { size: number }) {
      const r = await ctx.shopify.graphql('{ orders { id } }', { size })
      return r.ok ? ok({ n: String(r.value.data).length }) : r
    },
  }],
}

function world(up: Upstreams) {
  // JSON of a string of n characters is n + 2 bytes: what both Shopify paths are charged.
  const shopify: ScriptClient = {
    graphql: (_d, v) => up.enter(v && 'size' in v ? 'own' : 'graphql', () => ok({ data: 'x'.repeat(Number((v as { size?: number } | undefined)?.size ?? (v as { n: number }).n)) })),
  }
  const connections = {
    list: async () => [],
    async call(_name: string, args: Record<string, unknown>, opts?: ScriptReadOptions): Promise<ConnectionReadResult> {
      if (opts?.trustedOnly !== true || !opts.budget) throw new Error('a script read must be trustedOnly and held to a budget')
      const budget = opts.budget
      const raw = Number(args.size)
      return up.enter('conn', (): ConnectionReadResult => (raw > budget.bytes
        // The wire stops at what is left: what it read is charged, and the read is too large.
        ? { ok: false, error: hubError('result_too_large'), bytes: budget.bytes }
        // The shaped answer is tiny; `bytes` is every byte read.
        : { ok: true, value: { texts: ['ok'], dropped: 0, bytes: raw } }))
    },
  }
  const deps: ReadyGatewayDeps = {
    registry: buildRegistry([shopifyLike]),
    isConfigured: () => true,
    shopifyFor: () => shopify,
    nowMs: () => 0,
    isReady: async () => ({ ready: true, policies: [] }),
    mcpFor: () => ({ call: async () => ok({ content: [] }) }),
    connections,
  }
  return new ScriptApi(shopify, '2026-10', {}, scriptTools(deps, run))
}

const SIZES = [0, 1, 700, 64 * 1024, 900 * 1024, 1_500_000, 2_000_000, MAX_READ_BYTES / 4, MAX_READ_BYTES / 2, MAX_READ_BYTES - 2, MAX_READ_BYTES]
const step = fc.record({ kind: fc.constantFrom<Kind>('graphql', 'own', 'conn'), size: fc.constantFrom(...SIZES) })

type Expected = { outcome: 'ok' | 'calls' | 'bytes'; reached: boolean }

/** The model: one count, one total, charged before shaping; each call in the order it was made. */
function model(steps: Step[]): { expected: Expected[]; total: number } {
  let total = 0
  let spent = false
  const expected = steps.map((s, i): Expected => {
    if (i >= MAX_CALLS) return { outcome: 'calls', reached: false }
    // Every kind stops once nothing is left.
    if (spent || total >= MAX_READ_BYTES) return { outcome: 'bytes', reached: false }
    const left = MAX_READ_BYTES - total
    const raw = s.kind === 'conn' ? s.size : s.size + 2
    // A connection's read stops at what is left (charged that much); the other two read their whole answer.
    total += s.kind === 'conn' ? Math.min(raw, left) : raw
    if (raw > left) {
      spent = true
      return { outcome: 'bytes', reached: true }
    }
    return { outcome: 'ok', reached: true }
  })
  return { expected, total }
}

const CALL_FOR: Record<Kind, (api: ScriptApi, size: number) => Promise<unknown>> = {
  graphql: (api, size) => api.graphql('{ shop { name } }', { n: size }),
  own: (api, size) => api.call('shopify', 'orders_count', { size }),
  conn: (api, size) => api.call('desk', 'notes_search', { size }),
}

describe('code_run\'s caps over random call mixes', () => {
  // S-22: MAX_CALLS is 200 and MAX_READ_BYTES 32 MiB, so a run builds bigger answers; the time limit is the run's, not the rule's.
  test.prop([fc.array(step, { minLength: 1, maxLength: MAX_CALLS + 4 })], { numRuns: 120 })(
    'one count, one byte total charged before shaping, one call in flight, across every kind',
    async steps => {
      const up = new Upstreams()
      const api = world(up)
      const settled = await Promise.allSettled(steps.map(s => CALL_FOR[s.kind](api, s.size)))
      const { expected, total } = model(steps)
      settled.forEach((r, i) => {
        const e = expected[i]!
        if (e.outcome === 'ok') expect(r.status, `call ${i} (${steps[i]!.kind})`).toBe('fulfilled')
        else expect(r.status === 'rejected' && (r.reason as Error).message, `call ${i} (${steps[i]!.kind})`).toBe(e.outcome === 'calls' ? CODE_CALLS_MESSAGE : CODE_BYTES_MESSAGE)
      })
      // Exactly the calls the model let through reached their upstream, in order; nothing past the count or the total.
      expect(up.reached).toEqual(steps.filter((_, i) => expected[i]!.reached).map(s => s.kind))
      expect(up.reached.length).toBeLessThanOrEqual(MAX_CALLS)
      // Charged what the upstreams answered, never the shaped values the script got.
      expect(api.bytes).toBe(total)
      expect(api.calls).toBe(steps.length)
      expect(up.maxInFlight).toBeLessThanOrEqual(1)
    },
    120_000,
  )

  test.prop([fc.constantFrom<Kind>('graphql', 'own', 'conn'), fc.constantFrom<Kind>('graphql', 'own', 'conn')])(
    'MAX_CALLS small calls of one kind leave none for another: the count is the script\'s, not a tool\'s',
    async (first, second) => {
      const up = new Upstreams()
      const api = world(up)
      for (let i = 0; i < MAX_CALLS; i++) await CALL_FOR[first](api, 1)
      await expect(CALL_FOR[second](api, 1)).rejects.toThrow(CODE_CALLS_MESSAGE)
      expect(up.reached).toHaveLength(MAX_CALLS)
    },
    60_000,
  )
})
