// How a model call closes (fix round 1 of #145: p3-design 8.2, 8.3) and the gate's new refusals. Every expected amount
// is a literal written by hand. The small request is 45 bytes of text with max_tokens 1,000 on Sonnet 5.6 ($2 / $10 per
// MTok), so its admitted worst case is 45 × 2 + 1,000 × 10 = 10,090 micro-USD. Ways it can fail, written down first:
//  1. a call that never went upstream (a connect failure, the caller gone during the confirm) is booked at its worst case;
//  2. a whole answer is booked at its worst case because the caller left after message_stop;
//  3. an answer with no usage (JSON or stream) is booked at zero, or a stream with no message_stop at its tally;
//  4. a cut call is booked below its running tally (search results past the allowance);
//  5. a stalled upstream (no headers, or a silent stream) holds its slot until the turn ends;
//  6. server-side compaction, an unknown beta or a compaction iteration's tokens get past the gate or the tally;
//  7. an upstream message that names the account's state reaches the member;
//  8. a refusal before any generation is booked at its worst case because its body isn't the API's, or an error that can
//     follow a billed one is booked at zero;
//  9. the gateway's spend limit is sent again and again, or told as a rate limit (or a rate limit as it); an error's content reaches a log.
import { describe, expect, it } from 'vitest'
import { SUPPORT_NAME } from '../../shared/support-contact.ts'
import { gatewayUpstream } from './gateway.ts'
import { FIRST_BYTE_TIMEOUT_MS, STREAM_IDLE_TIMEOUT_MS } from './model.ts'
import { handleEgress } from './index.ts'
import { egressRequest, GRANT, harness, sseFeed, until, NO_CAPTURE } from './testing/harness.ts'
import type { Harness } from './testing/harness.ts'

const small = { model: 'claude-sonnet-5-6', max_tokens: 1000, messages: [{ role: 'user', content: 'hi' }] }
const WORST = 10_090
const ZERO = { inputTokens: 0, outputTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0, cacheReadTokens: 0, webSearches: 0 }
const call = (h: Harness, body: unknown = small, init: { signal?: AbortSignal; headers?: Record<string, string> } = {}) =>
  handleEgress(egressRequest('/model/v1/messages', { body, ...init }), h.deps, NO_CAPTURE)
// Each close without its timing (the checks before the send): model.test.ts checks that.
const releases = (h: Harness) => h.rpc.callsOf('releaseModelCall').map(c => {
  const { timing: _timing, ...end } = c.args[2] as { usage: Record<string, number>; cut: boolean; timing?: unknown }
  return end
})
const settle = (h: Harness) => Promise.all(h.waits)
const sse = { headers: { 'content-type': 'text/event-stream' } }
const drain = async (r: ReadableStreamDefaultReader<Uint8Array>) => {
  while (!(await r.read()).done) { /* read to the end */ }
}

describe('nothing went upstream: zero, not cut; a fetch that rejects: cut (failure 1)', () => {
  it('a fetch that rejects after it was called may have reached the model: booked at its worst case', async () => {
    const h = await harness()
    h.answer = async () => { throw new TypeError('connection reset') }
    expect((await call(h)).status).toBe(502)
    await settle(h)
    expect(releases(h)).toEqual([{ usage: { ...ZERO, micro: WORST }, cut: true }])
  })
  it('through the configured gateway, a fetcher that rejects after it was called is booked at its worst case', async () => {
    const ai = { gateway: () => ({ getUrl: async () => 'https://gateway.example.test/anthropic' }) }
    let called = 0
    const fetcher = (async () => {
      called++
      throw new TypeError('connection reset')
    }) as unknown as typeof fetch
    const h = await harness()
    h.deps.upstream = gatewayUpstream({ AI: ai, AI_GATEWAY_ID: 'gw', AI_GATEWAY_TOKEN: 't' }, fetcher)
    expect((await call(h)).status).toBe(502)
    await settle(h)
    expect(called).toBe(1)
    expect(releases(h)).toEqual([{ usage: { ...ZERO, micro: WORST }, cut: true }])
  })
  it('failures known to come before the send (the gateway not configured, its URL lookup) are zero', async () => {
    const ai = (fail: boolean) => ({ gateway: () => ({ getUrl: async () => { if (fail) throw new Error('lookup'); return 'https://gateway.example.test/anthropic' } }) })
    const fetcher = (async () => { throw new Error('never called') }) as unknown as typeof fetch
    for (const env of [{ AI_GATEWAY_ID: 'gw', AI_GATEWAY_TOKEN: 't' }, { AI: ai(true), AI_GATEWAY_ID: 'gw', AI_GATEWAY_TOKEN: 't' }, { AI: ai(false), AI_GATEWAY_ID: 'gw' }]) {
      const h = await harness()
      h.deps.upstream = gatewayUpstream(env, fetcher)
      expect((await call(h)).status).toBe(502)
      await settle(h)
      expect(releases(h)).toEqual([{ usage: { ...ZERO, micro: 0 }, cut: false }])
    }
  })
  it('the caller gone during the confirm: no upstream request, zero', async () => {
    const h = await harness()
    const ac = new AbortController()
    const renew = h.rpc.renewModelCall.bind(h.rpc)
    h.rpc.renewModelCall = async (...a) => {
      ac.abort()
      return renew(...a)
    }
    expect((await call(h, small, { signal: ac.signal })).status).toBe(499)
    await settle(h)
    expect(h.upstreamCalls).toEqual([])
    expect(releases(h)).toEqual([{ usage: { ...ZERO, micro: 0 }, cut: false }])
  })
})

describe('a whole answer is priced from its tally, whenever the caller leaves (failure 2)', () => {
  const finished = (feed: ReturnType<typeof sseFeed>) => {
    feed.send({ type: 'message_start', message: { usage: { input_tokens: 1000, output_tokens: 1 } } })
    feed.send({ type: 'message_delta', usage: { output_tokens: 200 } })
    feed.send({ type: 'message_stop' })
  }
  // Sonnet: 1,000 × $2 + 200 × $10 per MTok.
  const TALLY = { ...ZERO, inputTokens: 1000, outputTokens: 200, micro: 4_000 }
  it('a cancel after message_stop, before the end of the body', async () => {
    const h = await harness()
    const feed = sseFeed()
    h.answer = async () => new Response(feed.stream, sse)
    const res = await call(h, { ...small, stream: true })
    const reader = res.body!.getReader()
    finished(feed)
    for (let i = 0; i < 3; i++) await reader.read()
    await reader.cancel()
    await settle(h)
    expect(releases(h)).toEqual([{ usage: TALLY, cut: false }])
  })
  it('an abort after message_stop', async () => {
    const h = await harness()
    const feed = sseFeed()
    h.answer = async () => new Response(feed.stream, sse)
    const ac = new AbortController()
    const res = await call(h, { ...small, stream: true }, { signal: ac.signal })
    const reader = res.body!.getReader()
    finished(feed)
    for (let i = 0; i < 3; i++) await reader.read()
    ac.abort()
    await settle(h)
    expect(releases(h)).toEqual([{ usage: TALLY, cut: false }])
  })
})

describe('no usage, or no message_stop: cut at the worst case (failure 3)', () => {
  it('a 200 JSON answer with no usage, logged', async () => {
    const h = await harness()
    h.answer = async () => Response.json({ type: 'message', content: [] })
    expect((await call(h)).status).toBe(200)
    await settle(h)
    expect(releases(h)).toEqual([{ usage: { ...ZERO, micro: WORST }, cut: true }])
    expect(h.logs).toContainEqual({ event: 'egress_model_no_usage', route: 'model', shape: 'json' })
  })
  it('a finished stream that never carried usage, logged', async () => {
    const h = await harness()
    const feed = sseFeed()
    h.answer = async () => new Response(feed.stream, sse)
    const res = await call(h, { ...small, stream: true })
    feed.send({ type: 'message_start', message: {} })
    feed.send({ type: 'message_stop' })
    feed.end()
    await drain(res.body!.getReader())
    await settle(h)
    expect(releases(h)).toEqual([{ usage: { ...ZERO, micro: WORST }, cut: true }])
    expect(h.logs).toContainEqual({ event: 'egress_model_no_usage', route: 'model', shape: 'stream' })
  })
  it('a stream with message_start and message_stop but no message_delta usage is cut', async () => {
    const h = await harness()
    const feed = sseFeed()
    h.answer = async () => new Response(feed.stream, sse)
    const res = await call(h, { ...small, stream: true })
    feed.send({ type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 1 } } })
    feed.send({ type: 'message_stop' })
    feed.end()
    await drain(res.body!.getReader())
    await settle(h)
    expect(releases(h)).toEqual([{ usage: { ...ZERO, inputTokens: 10, outputTokens: 1, micro: WORST }, cut: true }])
  })
  it("an error that isn't the API's own (a gateway 524 after forwarding) is cut; the API's own is zero, marked refused", async () => {
    const h = await harness()
    h.answer = async () => new Response('<html>timeout</html>', { status: 524, headers: { 'content-type': 'text/html' } })
    expect((await call(h)).status).toBe(524)
    await settle(h)
    expect(releases(h)).toEqual([{ usage: { ...ZERO, micro: WORST }, cut: true }])
    const own = await harness()
    own.answer = async () => Response.json({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }, { status: 529 })
    expect((await call(own)).status).toBe(529)
    await settle(own)
    // Zero, and marked refused for the trace (runs-read.ts): the model service's own error never ran.
    expect(releases(own)).toEqual([{ usage: { ...ZERO, micro: 0, refused: true }, cut: false }])
  })
  it('a stream that ends without message_stop is cut, not priced at its partial tally', async () => {
    const h = await harness()
    const feed = sseFeed()
    h.answer = async () => new Response(feed.stream, sse)
    const res = await call(h, { ...small, stream: true })
    feed.send({ type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 1 } } })
    feed.send({ type: 'message_delta', usage: { output_tokens: 3 } })
    feed.end()
    await drain(res.body!.getReader())
    await settle(h)
    expect(releases(h)).toEqual([{ usage: { ...ZERO, inputTokens: 10, outputTokens: 3, micro: WORST }, cut: true }])
  })
})

describe('a cut call is never booked below its tally (failure 4)', () => {
  it('search results past the allowance: the running tally wins over the worst case', async () => {
    const h = await harness()
    const feed = sseFeed()
    h.answer = async () => new Response(feed.stream, sse)
    const ac = new AbortController()
    const res = await call(h, { ...small, stream: true }, { signal: ac.signal })
    const reader = res.body!.getReader()
    feed.send({ type: 'message_start', message: { usage: { input_tokens: 500_000, output_tokens: 1 } } })
    await reader.read()
    ac.abort()
    await settle(h)
    // 500,000 × $2 + 1 × $10 per MTok = 1,000,010 micro-USD, above the 10,090 worst case.
    expect(releases(h)).toEqual([{ usage: { ...ZERO, inputTokens: 500_000, outputTokens: 1, micro: 1_000_010 }, cut: true }])
  })
})

describe('timeouts (failure 5)', () => {
  const hanging = (h: Harness) => {
    h.answer = c => new Promise((_r, reject) => c.signal.addEventListener('abort', () => reject(new Error('aborted'))))
  }
  it('no headers in 10 minutes (whole) or 2 minutes (stream): cut, 504, the upstream aborted', async () => {
    expect(FIRST_BYTE_TIMEOUT_MS).toEqual({ stream: 120_000, whole: 600_000 })
    for (const [body, ms] of [[small, 600_000], [{ ...small, stream: true }, 120_000]] as const) {
      const h = await harness()
      hanging(h)
      const pending = call(h, body)
      await until(() => h.upstreamCalls.length === 1, 'the send')
      const t = h.timeouts.find(x => x.ms === ms && !x.cleared)!
      t.fn()
      const res = await pending
      expect(res.status).toBe(504)
      await settle(h)
      expect(h.upstreamCalls[0]!.signal.aborted).toBe(true)
      expect(releases(h)).toEqual([{ usage: { ...ZERO, micro: WORST }, cut: true }])
      expect(h.logs).toContainEqual({ event: 'egress_model_timeout', route: 'model', phase: 'first_byte' })
    }
  })
  it('a stream silent for 5 minutes: cut, the body errors', async () => {
    expect(STREAM_IDLE_TIMEOUT_MS).toBe(300_000)
    const h = await harness()
    const feed = sseFeed()
    h.answer = async () => new Response(feed.stream, sse)
    const res = await call(h, { ...small, stream: true })
    const reader = res.body!.getReader()
    feed.send({ type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 1 } } })
    await reader.read()
    const reading = reader.read()
    await until(() => h.timeouts.some(x => x.ms === 300_000 && !x.cleared), 'the idle timer')
    h.timeouts.find(x => x.ms === 300_000 && !x.cleared)!.fn()
    await expect(reading).rejects.toThrow()
    await settle(h)
    expect(releases(h)).toEqual([{ usage: { ...ZERO, inputTokens: 10, outputTokens: 1, micro: WORST }, cut: true }])
  })
})

describe('the gate and the tally against server-side compaction and unknown betas (failure 6)', () => {
  it('refuses the compaction field and compact_* edits with 400 before any call; clear_* edits pass', async () => {
    for (const body of [
      { ...small, compaction: { type: 'enabled' } },
      { ...small, context_management: { edits: [{ type: 'compact_20260112', trigger: { type: 'input_tokens', value: 50000 } }] } },
    ]) {
      const h = await harness()
      const res = await call(h, body)
      expect(res.status).toBe(400)
      expect(h.upstreamCalls).toEqual([])
      expect(h.rpc.callsOf('admitModelCall')).toEqual([])
    }
    const h = await harness()
    expect((await call(h, { ...small, context_management: { edits: [{ type: 'clear_tool_uses_20250919' }] } })).status).toBe(200)
  })
  it('refuses an anthropic-beta outside the allowlist, alone or in a list', async () => {
    for (const beta of ['compact-2026-01-12', 'claude-code-20250219,fast-mode-2026-02-01', 'mcp-servers-2025-12-04']) {
      const h = await harness()
      const res = await call(h, small, { headers: { 'anthropic-beta': beta } })
      expect(res.status, beta).toBe(400)
      expect(h.upstreamCalls, beta).toEqual([])
    }
  })
  it('bills a response with usage.iterations at their sum (the compaction iteration included)', async () => {
    const h = await harness()
    h.answer = async () => Response.json({ usage: { input_tokens: 23000, output_tokens: 1000, iterations: [
      { type: 'compaction', input_tokens: 180000, output_tokens: 3500 }, { type: 'message', input_tokens: 23000, output_tokens: 1000 },
    ] } })
    await call(h)
    await settle(h)
    // 203,000 × $2 + 4,500 × $10 per MTok = 406,000 + 45,000.
    expect(releases(h)).toEqual([{ usage: { ...ZERO, inputTokens: 203_000, outputTokens: 4_500, micro: 451_000 }, cut: false }])
  })
})

describe('account state stays out of the member\'s view (failure 7)', () => {
  it('an invalid_request_error about credit or billing gets the fixed message', async () => {
    const refused = 'The model refused the request.'
    const notNow = "The model service isn't taking requests right now. Try again later."
    const cases = [
      ['Your credit balance is too low to access the Anthropic API.', notNow], ['You have reached your specified API usage limits.', notNow],
      ['This organization has been disabled.', refused], ['Invalid API key for workspace w1', refused],
      // A request's own field that shares an account word is still the request's fault, never called an outage.
      ['tools.4.custom.input_schema.properties.account: invalid', refused],
    ] as const
    for (const [message, shown] of cases) {
      const h = await harness()
      h.answer = async () => Response.json({ type: 'error', error: { type: 'invalid_request_error', message } }, { status: 400 })
      expect(await (await call(h)).json(), message).toEqual({ type: 'error', error: { type: 'invalid_request_error', message: shown } })
    }
  })
  it("every other way the API says our account can't be served reads the same, is logged as the account's and bills nothing; a rate limit keeps its own words", async () => {
    const notNow = "The model service isn't taking requests right now. Try again later."
    const cases = [
      // 402 is billing whatever its words; a 429 is the spend cap by its code, or by its words where the code is missing.
      { status: 402, type: 'billing_error', message: 'Card ending 4242 was declined.', shown: notNow, account: true },
      { status: 429, type: 'rate_limit_error', message: 'no', details: { error_code: 'enforced_spend_limit_reached' }, shown: notNow, account: true, ends: true },
      { status: 429, type: 'rate_limit_error', message: 'You have reached your API usage limits: ...', shown: notNow, account: true, ends: true },
      { status: 429, type: 'rate_limit_error', message: 'This request would exceed the rate limit of 50 requests per minute.', details: null, shown: 'The model service is rate limiting; try again shortly.', account: false },
      { status: 401, type: 'authentication_error', message: 'invalid x-api-key', shown: notNow, account: false },
    ]
    for (const { status, type, message, details, shown, account, ends } of cases) {
      const h = await harness()
      h.answer = async () => Response.json({ type: 'error', error: { type, message, ...(details === undefined ? {} : { details }) } }, { status })
      const res = await call(h)
      // At the spend cap it's a 400, which the CLI doesn't send again; every other one keeps its status.
      expect([res.status, await res.json()], message).toEqual(ends ? [400, { type: 'error', error: { type: 'invalid_request_error', message: shown } }] : [status, { type: 'error', error: { type, message: shown } }])
      await settle(h)
      expect(releases(h), message).toEqual([{ usage: { ...ZERO, micro: 0, refused: true }, cut: false }])
      expect(h.logs, message).toContainEqual({ event: 'egress_model_refused', route: 'model', call: 'message', status, account })
      expect(JSON.stringify(h.logs), message).not.toContain(message)
    }
  })
})

// The gateway's documented body at a spend limit (its features/policies page), with an invented bucket.
const SPEND_LIMIT = JSON.stringify({ success: false, error: { message: 'Spending limit exceeded', bucket: 'bucket-secret', spent: 1000.42, limit: 1000 } })

describe('an error that is not the API\'s own is closed by its status (failure 8)', () => {
  const BODIES = [
    ['gateway', () => JSON.stringify({ success: false, result: [], messages: [], error: [{ code: 2003, message: 'content-secret' }] })],
    ['html', () => '<!DOCTYPE html><p>content-secret</p>'],
    ['empty', () => ''],
    ['other', () => '{"content-secret":'],
    ['other', () => 'null'],
    // Breaks off while it's read.
    ['other', () => new ReadableStream<Uint8Array>({ start: c => c.error(new Error('content-secret')) })],
  ] as const
  const closed = async (status: number, body: BodyInit | null) => {
    const h = await harness()
    h.answer = async () => new Response(body, { status })
    const res = await call(h)
    const text = await res.text()
    await settle(h)
    expect(JSON.stringify(h.logs) + text).not.toContain('content-secret')
    return { h, res }
  }

  it.each([401, 402, 404, 413, 429])('%i comes only before a generation: zero, marked refused, whatever the body', async status => {
    for (const [shape, body] of BODIES) {
      const { h, res } = await closed(status, body())
      expect(res.status, shape).toBe(status)
      expect(releases(h), shape).toEqual([{ usage: { ...ZERO, micro: 0, refused: true }, cut: false }])
      expect(h.logs.filter(l => l.event === 'egress_model_error_cut'), shape).toEqual([])
    }
  })

  // 400: a blocked answer the model had finished. 403 and 529: the docs don't settle them.
  it.each([400, 403, 408, 409, 499, 500, 502, 503, 504, 520, 524, 529])('%i can follow a billed one: the worst case, logged by its status and shape', async status => {
    for (const [shape, body] of BODIES) {
      const { h } = await closed(status, body())
      expect(releases(h), shape).toEqual([{ usage: { ...ZERO, micro: WORST }, cut: true }])
      expect(h.logs, shape).toContainEqual({ event: 'egress_model_error_cut', route: 'model', status, shape })
    }
  })

  it("the API's shape with a type that isn't a refusal (a 504 timeout) is still the worst case, logged as the API's", async () => {
    const { h } = await closed(504, JSON.stringify({ type: 'error', error: { type: 'timeout_error', message: 'content-secret' } }))
    expect(releases(h)).toEqual([{ usage: { ...ZERO, micro: WORST }, cut: true }])
    expect(h.logs).toContainEqual({ event: 'egress_model_error_cut', route: 'model', status: 504, shape: 'anthropic' })
  })
})

describe("the gateway's spend limit (failure 9)", () => {
  it('is a 400, which the CLI does not send again, in its own words; zero; its amounts reach neither the person nor a log', async () => {
    const h = await harness()
    h.answer = async () => new Response(SPEND_LIMIT, { status: 429, headers: { 'retry-after': '30', 'x-should-retry': 'true' } })
    const res = await call(h)
    expect(res.status).toBe(400)
    expect([res.headers.get('retry-after'), res.headers.get('x-should-retry')]).toEqual([null, null])
    const { error } = await res.json() as { error: { type: string; message: string } }
    expect(error.type).toBe('invalid_request_error')
    expect(error.message).toContain("The service's spending limit is reached")
    expect(error.message).toContain(SUPPORT_NAME)
    expect(error.message).not.toMatch(/try again|1000|bucket/i)
    await settle(h)
    expect(releases(h)).toEqual([{ usage: { ...ZERO, micro: 0, refused: true }, cut: false }])
    expect(h.logs).toContainEqual({ event: 'egress_model_refused', route: 'model', call: 'message', status: 429, account: true, shape: 'gateway', keys: ['success', 'error'], error_keys: ['message', 'bucket', 'spent', 'limit'] })
    expect(JSON.stringify(h.logs)).not.toMatch(/bucket-secret|1000/)
  })

  const limited = async (body: BodyInit, status = 429) => {
    const h = await harness()
    h.answer = async () => new Response(body, { status })
    const res = await call(h)
    const { error } = await res.json() as { error: { type: string; message: string } }
    await settle(h)
    return { h, status: res.status, message: error.message }
  }

  it.each([
    ['error.message', JSON.stringify({ error: { message: 'Spending limit exceeded' } })],
    ['error as a string', JSON.stringify({ success: false, error: 'SPEND LIMIT reached for this gateway' })],
    ['errors[0].message', JSON.stringify({ success: false, errors: [{ code: 1, message: 'Your spending cap is used up' }] })],
    ['error[0].message', JSON.stringify({ success: false, result: [], messages: [], error: [{ code: 1, message: 'Spend limits exceeded' }] })],
    ['message', JSON.stringify({ message: 'spend_limit_exceeded' })],
    ['a plain-text body', 'Request blocked: spending limit exceeded'],
    ['a JSON string', '"Spending limit exceeded"'],
  ])('is read from %s, in any case', async (_where, body) => {
    const { h, status, message } = await limited(body)
    expect(status).toBe(400)
    expect(message).toContain("The service's spending limit is reached")
    expect(releases(h)).toEqual([{ usage: { ...ZERO, micro: 0, refused: true }, cut: false }])
  })

  it.each([
    ["the gateway's rate limit, a list", JSON.stringify({ success: false, result: [], messages: [], error: [{ code: 2003, message: 'Rate limited' }] })],
    ["the gateway's rate limit, an object", JSON.stringify({ success: false, error: { message: 'Rate limit exceeded' } })],
    ['its billing rate limit', JSON.stringify({ success: false, errors: [{ code: 2018, message: 'Unified billing rate limit exceeded for this gateway. Please reduce request rate or use BYOK.' }] })],
    ['plain text', 'Too Many Requests'],
    ['no words at all', JSON.stringify({ success: false })],
    ['a null error', JSON.stringify({ success: false, error: null, errors: [] })],
    ["the API's own rate limit", JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'This request would exceed your rate limit of 50 requests per minute.' } })],
  ])('never matches a rate limit, which keeps its status and words: %s', async (_what, body) => {
    expect(await limited(body)).toMatchObject({ status: 429, message: 'The model service is rate limiting; try again shortly.' })
  })

  it("the CLI's own count at the limit answers the same, and is logged", async () => {
    const h = await harness()
    h.rpc.turns.add(GRANT.turnId)
    h.answer = async () => new Response('Spending limit exceeded', { status: 429 })
    const res = await handleEgress(egressRequest('/model/v1/messages/count_tokens', { body: small }), h.deps, NO_CAPTURE)
    expect(res.status).toBe(400)
    expect(await res.text()).toContain("The service's spending limit is reached")
    expect(h.logs).toContainEqual({ event: 'egress_model_refused', route: 'model', call: 'cli_count', status: 429, account: true, shape: 'other', keys: [], error_keys: [] })
  })

  it("never matches the API's own body, or another status", async () => {
    const own = JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'You reached your spend limit.' } })
    expect(await limited(own)).toMatchObject({ status: 400, message: "The model service isn't taking requests right now. Try again later." })
    const { h, status } = await limited('Spending limit exceeded', 503)
    expect(status).toBe(503)
    expect(releases(h)).toEqual([{ usage: { ...ZERO, micro: WORST }, cut: true }])
  })
})

describe("the field names of an error that isn't the API's own are logged, never a value (failure 9)", () => {
  const logged = async (status: number, body: string) => {
    const h = await harness()
    h.answer = async () => new Response(body, { status })
    await call(h)
    await settle(h)
    return { line: h.logs.find(l => l.event === 'egress_model_refused')!, all: JSON.stringify(h.logs) }
  }
  const base = { event: 'egress_model_refused', route: 'model', call: 'message', account: false }

  it.each([429, 500])('a %i: its own and its error\'s, whether refused or cut', async status => {
    for (const error of [{ message: 'value-secret', bucket: 'value-secret' }, [{ message: 'value-secret', bucket: 'value-secret' }]]) {
      const { line, all } = await logged(status, JSON.stringify({ success: false, error }))
      expect(line).toEqual({ ...base, status, shape: 'gateway', keys: ['success', 'error'], error_keys: ['message', 'bucket'] })
      expect(all).not.toContain('value-secret')
    }
  })

  it("each item of its errors list: its code and field names; a code that isn't a short number is a question mark", async () => {
    const errors = [{ code: 2003, message: 'value-secret' }, { code: '7001', path: 'value-secret' }, { code: 'dana-secret', message: 'value-secret' }, { code: 12_345_678 }, { code: { toString: 1 } }, { message: 'value-secret' }, 'value-secret', null]
    const { line, all } = await logged(429, JSON.stringify({ success: false, errors }))
    expect(line).toEqual({
      ...base, status: 429, shape: 'gateway', keys: ['success', 'errors'], error_keys: [],
      errors: [{ code: 2003, keys: ['code', 'message'] }, { code: 7001, keys: ['code', 'path'] }, { code: '?', keys: ['code', 'message'] }, { code: '?', keys: ['code'] }, { code: '?', keys: ['code'] }, { keys: ['message'] }, { keys: [] }, { keys: [] }],
    })
    expect(all).not.toMatch(/secret|12345678/)
    const many = await logged(429, JSON.stringify({ errors: Array.from({ length: 20 }, () => ({ code: 1 })) }))
    expect(many.line.errors).toHaveLength(8)
  })

  it('odd or long names are a question mark, and only the first few are kept', async () => {
    const odd = { 'dana@example.test': 1, 'two words': 1, '': 1, ['k'.repeat(41)]: 1, ['k'.repeat(40)]: 1, 'line\nbreak': 1, 'ok-name_1': 1, eighth: 1, ninth: 1 }
    const kept = ['?', '?', '?', '?', 'k'.repeat(40), '?', 'ok-name_1', 'eighth']
    const { line } = await logged(429, JSON.stringify({ ...odd, error: odd }))
    expect(line).toEqual({ ...base, status: 429, shape: 'other', keys: kept, error_keys: kept })
  })

  it("a body with no fields says its shape only; the API's own body logs neither", async () => {
    for (const [body, shape] of [['', 'empty'], ['<p>value-secret</p>', 'html'], ['value-secret', 'other'], ['["value-secret"]', 'other']] as const) {
      const { line, all } = await logged(429, body)
      expect(line).toEqual({ ...base, status: 429, shape, keys: [], error_keys: [] })
      expect(all).not.toContain('value-secret')
    }
    const { line } = await logged(429, JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } }))
    expect(line).toEqual({ ...base, status: 429 })
  })
})

// `max_tokens` clamped to the room the BrandAgent gives a lone call: the release says it went out clamped, one as
// asked does not, and a room that fits under the 8,192-token floor leaves the call as asked for admission to refuse.
describe('a clamped call to the room left under the cap', () => {
  const wide = { ...small, max_tokens: 32_000 }
  const counted = (h: Harness) => { h.answer = async c => (c.path === '/v1/messages/count_tokens' ? Response.json({ input_tokens: 9_000 }) : Response.json({ usage: {} })) }
  const sentMax = (h: Harness) => (JSON.parse(h.upstreamCalls.at(-1)!.body) as { max_tokens: number }).max_tokens

  it('a room that fits 7,820 tokens but not the 8,192-token floor leaves the call as asked, for admission to refuse', async () => {
    const h = await harness()
    counted(h)
    // 10,900 input ($0.0218) + 8,192 output ($0.08192) = $0.10372; $0.10 fits 7,820 output tokens.
    h.rpc.modelRoomAnswer = 100_000
    expect((await call(h, wide)).status).toBe(200)
    expect(h.rpc.callsOf('admitModelCall')[0]!.args[2]).toMatchObject({ maxTokens: 32_000, micro: 341_800 })
    expect(sentMax(h)).toBe(32_000)
  })

  it('a clamped call that went out tells the gate it was clamped; one sent as asked does not', async () => {
    for (const [room, clamped] of [[120_000, true], [null, undefined]] as const) {
      const h = await harness()
      counted(h)
      h.rpc.modelRoomAnswer = room
      expect((await call(h, wide)).status).toBe(200)
      await settle(h)
      expect((h.rpc.callsOf('releaseModelCall')[0]!.args[2] as { clamped?: true }).clamped).toBe(clamped)
    }
  })

  it('a clamped call the service refused does not tell the gate it was clamped', async () => {
    const h = await harness()
    counted(h)
    h.rpc.modelRoomAnswer = 120_000
    h.answer = async c => (c.path === '/v1/messages/count_tokens' ? Response.json({ input_tokens: 9_000 }) : Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'no' } }, { status: 400 }))
    expect((await call(h, wide)).status).toBe(400)
    await settle(h)
    expect((h.rpc.callsOf('releaseModelCall')[0]!.args[2] as { clamped?: true }).clamped).toBeUndefined()
  })
})
