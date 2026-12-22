// Every answer the gate's own token count can get, on both model routes (the one check, `ADMIT_ONE_CALL`, and the checks
// before it), for requests on both sides of the input bound. Ways it can go wrong, written down first:
//  1. a refused count ends the task with a size the gate never measured (over the byte bound, the model service's own
//     refusal is hidden behind "too long");
//  2. a call goes out whose input nothing bounds: over the bound on its bytes with no count, or a PDF whose pages can't
//     be read held on a guess;
//  3. a request whose bytes alone fit the bound is refused for good because its count failed;
//  4. a passing count failure (rate limited, down, timed out, unreadable) is answered as a refusal the CLI won't retry,
//     or a refusal as a failure it retries for nothing;
//  5. the hold is under what the call can really cost;
//  6. a person reads the gate's own words (its name, its number).
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { handleEgress } from './index.ts'
import { countedInput } from './model.ts'
import { egressRequest, harness, NO_CAPTURE } from './testing/harness.ts'
import type { Harness } from './testing/harness.ts'
import type { ModelAdmitAsk, ModelCallWorst } from '../do/brand-agent/ports.ts'
import { CATALOG } from '../model/catalog.ts'
import type { Price } from '../model/catalog.ts'
import { priceWorst } from '../model/pricing.ts'
import { INPUT_BOUND, inspectRequest, SEARCH_INPUT_ALLOWANCE } from '../model/request.ts'
import type { Inspected } from '../model/request.ts'
import { runs } from '../../shared/testing/prop-runs.ts'

const SONNET = 'claude-sonnet-5-6'
/** The turn's model and its side model, whose lower price keeps far larger requests under the start hold. */
const MODELS = [SONNET, 'claude-haiku-5-5'] as const
const priceOf = (model: string) => CATALOG.find(m => m.apiId === model)!.price as Price
const ROUTES = ['one-call', 'checks'] as const
type Route = (typeof ROUTES)[number]

/** What the count answers. `throws`: the fetch rejects, as it does when its timeout aborts it. */
type CountAnswer = { tokens: number } | { status: number; body: string } | { throws: true }
const refusal = (status: number, message: string): CountAnswer =>
  ({ status, body: JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message } }) })

interface Shape { model?: string; textBytes: number; packedPdf: boolean; search: boolean; maxTokens: number }
const bodyOf = (s: Shape) => ({
  model: s.model ?? SONNET, max_tokens: s.maxTokens,
  messages: [{
    role: 'user',
    content: [
      { type: 'text', text: 'x'.repeat(s.textBytes) },
      ...(s.packedPdf ? [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: btoa(`%PDF-1.5\n${'x'.repeat(9_001)}`) } }] : []),
    ],
  }],
  ...(s.search ? { tools: [{ type: 'web_search_20250305', name: 'web_search' }] } : {}),
})

/** How often the one check answers `count` to a byte-bound ask, as it does near the cap: never, once, or each time. */
const GATE_COUNTS = ['never', 'once', 'always'] as const
type GateCounts = (typeof GATE_COUNTS)[number]
async function send(route: Route, body: object, count: CountAnswer, gateCounts: GateCounts = 'never'): Promise<{ h: Harness; res: Response; message: string; ownLimit: string | undefined }> {
  const h = await harness(route === 'one-call' ? { admitOneCall: true } : {})
  h.settings['t:websearch'] = true
  if (route === 'one-call' && gateCounts !== 'never') {
    const grant = h.rpc.grants.values().next().value!
    let asked = false
    h.rpc.admitModelAnswer = async ask => {
      if (ask.call.kind === 'check' || (ask.call.kind === 'bytes' && (!asked || gateCounts === 'always'))) {
        asked = true
        return { count: true, grant }
      }
      return { granted: true, grant, worst: ask.call.worst }
    }
  }
  h.answer = async c => {
    if (c.path !== '/v1/messages/count_tokens') return Response.json({ type: 'message', usage: { input_tokens: 10, output_tokens: 5 } })
    if ('throws' in count) throw new DOMException('timed out', 'TimeoutError')
    if ('tokens' in count) return Response.json({ input_tokens: count.tokens })
    return new Response(count.body, { status: count.status })
  }
  const res = await handleEgress(egressRequest('/model/v1/messages', { body }), h.deps, NO_CAPTURE)
  const text = await res.text()
  await Promise.all(h.waits)
  const error = res.ok ? undefined : (JSON.parse(text) as { error: { message: string; details?: { error_code: string } } }).error
  return { h, res, message: error?.message ?? '', ownLimit: error?.details?.error_code }
}

const sentCalls = (h: Harness) => h.upstreamCalls.filter(c => c.path === '/v1/messages')
const countCalls = (h: Harness) => h.upstreamCalls.filter(c => c.path !== '/v1/messages')
/** The worst cases the gate was asked to hold, in order. */
const held = (h: Harness): ModelCallWorst[] => [
  ...h.rpc.callsOf('admitModelCall').map(c => c.args[2] as ModelCallWorst),
  ...h.rpc.callsOf('admitModel').flatMap(c => {
    const { call } = c.args[0] as ModelAdmitAsk
    return call.kind === 'check' ? [] : [call.worst]
  }),
]
const GATE_WORDS = /gate|bound|650|token/i

describe.each(ROUTES)('a refused count on a request over the byte bound (failures 1, 6): %s', route => {
  const over: Shape = { textBytes: 700_000, packedPdf: false, search: false, maxTokens: 32_000 }

  it("answers the model service's own refusal, not a size nothing measured, and holds nothing", async () => {
    const { h, res, message } = await send(route, bodyOf(over), refusal(400, 'tools.3.custom.input_schema: invalid schema'))
    expect(res.status).toBe(400)
    expect(message).toBe('tools.3.custom.input_schema: invalid schema')
    expect(sentCalls(h)).toEqual([])
    expect(held(h)).toEqual([])
  })

  it('a refusal about our account says the service is not taking requests, without the account detail, and is logged', async () => {
    const { h, res, message } = await send(route, bodyOf(over), refusal(400, 'Your credit balance is too low to access the Anthropic API.'))
    expect(res.status).toBe(400)
    expect(message).toBe("The model service isn't taking requests right now. Try again later.")
    expect(h.logs).toContainEqual({ event: 'egress_model_refused', route: 'model', call: 'count', status: 400, account: true })
  })

  it('the same request with its count answered is sent on the count', async () => {
    const { h, res } = await send(route, bodyOf(over), { tokens: 180_000 })
    expect(res.status).toBe(200)
    expect(held(h).at(-1)!.inputTokens).toBe(199_001)
  })

  it('a counted input over the bound says the task is too long, in plain words', async () => {
    const { h, res, message, ownLimit } = await send(route, bodyOf(over), { tokens: 600_000 })
    expect(res.status).toBe(400)
    expect(ownLimit).toBe('input_too_long')
    expect(message).toBe('This task is too long for the model to read. Start a new task to carry on.')
    expect(sentCalls(h)).toEqual([])
  })
})

describe('a refused count on a request whose bytes fit, with no room for it on them (failure 4)', () => {
  it("answers the model service's refusal, which nothing retries, and sends nothing", async () => {
    const { h, res, message } = await send('one-call', bodyOf({ textBytes: 400_000, packedPdf: false, search: false, maxTokens: 32_000 }), refusal(400, 'You have reached your specified API usage limits.'), 'always')
    expect(res.status).toBe(400)
    expect(message).toBe("The model service isn't taking requests right now. Try again later.")
    expect(sentCalls(h)).toEqual([])
  })
})

describe.each(ROUTES)('a count rate limited: %s', route => {
  const limited = (code?: string) => send(route, bodyOf({ textBytes: 700_000, packedPdf: false, search: false, maxTokens: 32_000 }), {
    status: 429, body: JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'secret detail', ...(code === undefined ? {} : { details: { error_code: code } }) } }),
  })

  it.each([[undefined, false]])('with the code %s is sent again, and logged by its status and whether it is our account', async (code, account) => {
    const { h, res } = await limited(code)
    expect(res.status).toBe(503)
    expect(h.logs).toContainEqual({ event: 'egress_model_refused', route: 'model', call: 'count', status: 429, account })
    expect(JSON.stringify(h.logs)).not.toContain('secret detail')
  })

  it("at our account's spend cap ends the call at once, in the words a refused generation gets, and holds nothing", async () => {
    const { h, res, message } = await limited('enforced_spend_limit_reached')
    expect([res.status, message]).toEqual([400, "The model service isn't taking requests right now. Try again later."])
    expect(sentCalls(h)).toEqual([])
    expect(held(h)).toEqual([])
    expect(h.logs).toContainEqual({ event: 'egress_model_refused', route: 'model', call: 'count', status: 429, account: true })
    expect(JSON.stringify(h.logs)).not.toContain('secret detail')
  })
})

describe.each(ROUTES)("a count at the gateway's spend limit: %s", route => {
  const over = bodyOf({ textBytes: 700_000, packedPdf: false, search: false, maxTokens: 32_000 })
  it.each([
    [JSON.stringify({ success: false, error: { message: 'Spending limit exceeded', bucket: 'b', spent: 2, limit: 1 } }), 'gateway', ['success', 'error'], ['message', 'bucket', 'spent', 'limit'], undefined],
    [JSON.stringify({ errors: [{ message: 'SPEND LIMIT reached' }] }), 'other', ['errors'], [], [{ keys: ['message'] }]],
    ['Spending limit exceeded', 'other', [], [], undefined],
  ] as const)('ends the call with its own words, not as a count to send again: %s', async (body, shape, keys, errorKeys, errors) => {
    const { h, res, message } = await send(route, over, { status: 429, body })
    expect(res.status).toBe(400)
    expect(message).toContain("The service's spending limit is reached")
    expect(sentCalls(h)).toEqual([])
    expect(held(h)).toEqual([])
    expect(h.logs).toContainEqual({ event: 'egress_model_refused', route: 'model', call: 'count', status: 429, account: true, shape, keys, error_keys: errorKeys, ...(errors === undefined ? {} : { errors }) })
  })

  it("the gateway's rate limit is still a count to send again", async () => {
    const { h, res } = await send(route, over, { status: 429, body: JSON.stringify({ success: false, error: [{ code: 2003, message: 'Rate limited' }] }) })
    expect(res.status).toBe(503)
    expect(h.logs).toContainEqual({ event: 'egress_model_refused', route: 'model', call: 'count', status: 429, account: false, shape: 'gateway', keys: ['success', 'error'], error_keys: ['code', 'message'] })
  })
})

// The refusals the API documents, the ones it says to retry, and a gateway's own bodies.
const RETRIED = [408, 409, 429, 500, 502, 503, 504, 529]
const answerArb: fc.Arbitrary<CountAnswer> = fc.oneof(
  { weight: 3, arbitrary: fc.record({ tokens: fc.integer({ min: 0, max: 900_000 }) }) },
  { weight: 3, arbitrary: fc.tuple(fc.constantFrom(400, 401, 402, 403, 404, 413, 422), fc.constantFrom('no', 'Your credit balance is too low', '')).map(([s, m]) => refusal(s, m)) },
  { weight: 2, arbitrary: fc.constantFrom(...RETRIED).map(s => refusal(s, 'later')) },
  { weight: 1, arbitrary: fc.constantFrom(400, 403, 503).map(status => ({ status, body: '<html>gateway</html>' })) },
  { weight: 1, arbitrary: fc.constant({ throws: true as const }) },
  { weight: 1, arbitrary: fc.constantFrom('', 'not json', '{}', '{"input_tokens":"12"}', '{"input_tokens":-1}', '{"input_tokens":1.5}', 'null').map(body => ({ status: 200, body })) },
)
const shapeArb: fc.Arbitrary<Shape> = fc.record({
  model: fc.constantFrom(...MODELS),
  // Both sides of the bound, dense around it.
  textBytes: fc.oneof(fc.integer({ min: 1, max: 1_300_000 }), fc.integer({ min: INPUT_BOUND - 500, max: INPUT_BOUND + 500 })),
  packedPdf: fc.boolean(), search: fc.boolean(), maxTokens: fc.integer({ min: 1, max: 40_000 }),
})

test.prop([fc.constantFrom(...ROUTES), shapeArb, answerArb, fc.constantFrom(...GATE_COUNTS), fc.double({ min: 0, max: 1, noNaN: true })], { numRuns: runs('default') })(
  'any count answer, any size: only a bounded call is sent, its hold covers its real cost, and only a measured input is called too long (failures 1 to 6)',
  async (route, shape, count, gateCounts, density) => {
    const body = bodyOf(shape)
    const price = priceOf(body.model)
    const insp = inspectRequest(body, price) as Inspected
    const { h, res, message, ownLimit } = await send(route, body, count, gateCounts)
    const bytesFit = !shape.packedPdf && insp.byteBound <= INPUT_BOUND
    const counted = 'tokens' in count ? count.tokens : null
    const wasCounted = countCalls(h).length > 0
    const measuredOver = counted !== null && countedInput(counted) > INPUT_BOUND
    const passing = 'throws' in count || ('status' in count && (count.status === 200 || RETRIED.includes(count.status)))

    if (res.status === 200) {
      expect(sentCalls(h)).toHaveLength(1)
      const sent = JSON.parse(sentCalls(h)[0]!.body) as { max_tokens: number }
      const hold = held(h).at(-1)!
      const allowance = insp.searchUses * SEARCH_INPUT_ALLOWANCE
      expect(hold.inputTokens - allowance).toBeLessThanOrEqual(INPUT_BOUND)
      // Unread PDF pages are bounded by a count or not at all; other input also by its bytes.
      expect(bytesFit || (wasCounted && counted !== null)).toBe(true)
      // The real input: the count within its margin when there was one, else as many tokens as its text has bytes.
      const real = wasCounted && counted !== null ? Math.floor(counted * (1 + 0.1 * density)) : Math.floor(shape.textBytes * density)
      const cost = priceWorst(price, insp.modifiers, { inputTokens: real + allowance, rate: insp.rate, maxTokens: sent.max_tokens, searchUses: insp.searchUses })
      expect(hold.micro).toBeGreaterThanOrEqual(cost)
      return
    }
    expect(sentCalls(h)).toEqual([])
    expect(message).not.toMatch(GATE_WORDS)
    expect(message).not.toBe('')
    // Refused only after a count was asked for: its bytes alone never refuse a request.
    expect(wasCounted).toBe(true)
    expect(message.includes('too long')).toBe(measuredOver)
    expect(ownLimit).toBe(measuredOver ? 'input_too_long' : undefined)
    if (measuredOver) expect(res.status).toBe(400)
    // A passing failure is a 503, which the CLI sends again by itself.
    else if (passing) expect(res.status).toBe(503)
    else {
      // A refused count ends the call, with the refusal's own status, only when nothing else bounds it or the gate has no
      // room for it on its bytes (a search is held firm on them instead).
      expect(bytesFit && !(route === 'one-call' && gateCounts === 'always' && !shape.search)).toBe(false)
      expect(res.status).toBe((count as { status: number }).status)
    }
  },
)
