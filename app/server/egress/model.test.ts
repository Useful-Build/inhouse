// The model route (p3-design 8.1-8.3) against W1's fake BrandAgentRpc and a recording upstream. Expected requests,
// headers and amounts are literals. Ways it can fail, written down first:
//  1. the gateway request carries an `x-api-key`, the run token or a caller's credentials, or misses a cf-aig header;
//  2. a noisy upstream's extra headers, internal error detail or a redirect reach the caller;
//  3. the count is asked about the whole body (not the projection), a small body is counted, a 4xx count blocks the
//     call, or a 5xx count lets it through;
//  4. a call starts upstream before its grant is confirmed, or a cancelled waiter confirms;
//  5. a call is closed twice, never, or not at its worst case when cut (abort, cancel, renew `gone`);
//  6. more upstream requests than granted slots; a refusal answered 429 (the CLI retries those);
//  7. a model switched off mid-turn, or one outside the grant, still runs; the CLI's counts pass 50.
import { afterEach, describe, expect, it } from 'vitest'
import type { AdmitAnswer, ModelCallWorst } from '../do/brand-agent/ports.ts'
import { gatewayRequest, gatewayUpstream } from './gateway.ts'
import { handleEgress } from './index.ts'
import { deferred, egressRequest, GRANT, harness, sseFeed, TOKEN, until, NO_CAPTURE } from './testing/harness.ts'
import type { Harness } from './testing/harness.ts'
import { recordSpans, stopRecordingSpans } from '../testing/trace.ts'

afterEach(stopRecordingSpans)

const MSG = '/model/v1/messages'
const small = { model: 'claude-sonnet-5-6', max_tokens: 1000, messages: [{ role: 'user', content: 'hi' }] }
const call = (h: Harness, body: unknown = small, init: { signal?: AbortSignal; headers?: Record<string, string> } = {}) =>
  handleEgress(egressRequest(MSG, { body, ...init }), h.deps, NO_CAPTURE)
const json = async (r: Response) => (await r.json()) as { type?: string; error?: { type: string; message: string } }
const settle = (h: Harness) => Promise.all(h.waits)
/** Each close's third argument without its timing (the call's checks before the send, tested on its own below). */
const ends = (h: Harness) => h.rpc.callsOf('releaseModelCall').map(c => {
  const { timing: _timing, ...end } = c.args[2] as { timing?: unknown }
  return end
})

describe('the gateway request (failure 1)', () => {
  it('is exactly this: the binding URL + /v1/messages, the cf-aig headers, no x-api-key, no token', async () => {
    const forwarded = new Headers({ 'anthropic-version': '2023-06-01', 'content-type': 'application/json', 'x-api-key': 'sk-caller', authorization: 'Bearer caller' })
    const req = gatewayRequest('https://gateway.ai.cloudflare.com/v1/acct-test/gw-test/anthropic/', '/v1/messages', { body: '{"a":1}', headers: forwarded, signal: new AbortController().signal, meta: { turnId: 't_1', requestId: 'req-1' } }, 'gw-token-test')
    expect(req.url).toBe('https://gateway.ai.cloudflare.com/v1/acct-test/gw-test/anthropic/v1/messages')
    expect(req.method).toBe('POST')
    expect(req.redirect).toBe('manual')
    expect([...req.headers].sort()).toEqual([
      ['anthropic-version', '2023-06-01'], ['cf-aig-authorization', 'Bearer gw-token-test'], ['cf-aig-collect-log-payload', 'false'],
      ['cf-aig-max-attempts', '1'], ['cf-aig-metadata', '{"turn_id":"t_1","request_id":"req-1"}'], ['cf-aig-skip-cache', 'true'],
      ['content-type', 'application/json'],
    ])
    expect(await req.text()).toBe('{"a":1}')
    // A turn no request sent names its turn only.
    const bare = gatewayRequest('https://g.example/a', '/v1/messages', { body: '', headers: new Headers(), signal: new AbortController().signal, meta: { turnId: 't_2' } }, 'x')
    expect(bare.headers.get('cf-aig-metadata')).toBe('{"turn_id":"t_2"}')
    // A call outside any turn (the about line's draft) names its job and request, and no turn.
    const job = gatewayRequest('https://g.example/a', '/v1/messages', { body: '', headers: new Headers(), signal: new AbortController().signal, meta: { job: 'about_draft', requestId: 'req-2' } }, 'x')
    expect(job.headers.get('cf-aig-metadata')).toBe('{"job":"about_draft","request_id":"req-2"}')
  })

  it('through the route: the body clamped, only the Messages headers forwarded, the run token nowhere', async () => {
    const seen: Request[] = []
    const ai = { gateway: (id: string) => ({ getUrl: async (p: string) => `https://gateway.ai.cloudflare.com/v1/acct-test/${id}/${p}` }) }
    const fetcher = (async (r: Request) => {
      seen.push(r)
      // max_tokens clamped to 32,000 puts the worst case over the start hold, so the gate counts first.
      if (r.url.endsWith('/count_tokens')) return Response.json({ input_tokens: 5 })
      return Response.json({ type: 'message', usage: { input_tokens: 1, output_tokens: 1 } })
    }) as unknown as typeof fetch
    const h = await harness()
    h.deps.upstream = gatewayUpstream({ AI: ai, AI_GATEWAY_ID: 'gw-test', AI_GATEWAY_TOKEN: 'gw-token-test' }, fetcher)
    const res = await call(h, { ...small, max_tokens: 99_999 }, { headers: { 'anthropic-version': '2023-06-01', 'anthropic-beta': 'claude-code-20250219, interleaved-thinking-2025-05-14', 'x-api-key': 'sk-x', cookie: 'c=1', 'x-forwarded-for': '10.0.0.1' } })
    expect(res.status).toBe(200)
    expect(seen.map(x => x.url)).toEqual([
      'https://gateway.ai.cloudflare.com/v1/acct-test/gw-test/anthropic/v1/messages/count_tokens',
      'https://gateway.ai.cloudflare.com/v1/acct-test/gw-test/anthropic/v1/messages',
    ])
    const r = seen[1]!
    expect(r.url).toBe('https://gateway.ai.cloudflare.com/v1/acct-test/gw-test/anthropic/v1/messages')
    expect([...r.headers].sort()).toEqual([
      ['anthropic-beta', 'claude-code-20250219,interleaved-thinking-2025-05-14'], ['anthropic-version', '2023-06-01'], ['cf-aig-authorization', 'Bearer gw-token-test'],
      ['cf-aig-collect-log-payload', 'false'], ['cf-aig-max-attempts', '1'], ['cf-aig-metadata', JSON.stringify({ turn_id: GRANT.turnId })],
      ['cf-aig-skip-cache', 'true'], ['content-type', 'application/json'],
    ])
    // The gate's own count names the turn too, so the gateway's log joins both to the turn's trace.
    expect(seen[0]!.headers.get('cf-aig-metadata')).toBe(JSON.stringify({ turn_id: GRANT.turnId }))
    const sent = await r.text()
    expect(JSON.parse(sent)).toEqual({ ...small, max_tokens: 32_000 })
    expect(sent).not.toContain(TOKEN)
    expect(JSON.stringify([...r.headers])).not.toContain(TOKEN)
  })
})

describe('the request id to the gateway', () => {
  it('a grant with a request id names it in cf-aig-metadata on the send and the gate\'s count', async () => {
    const seen: Request[] = []
    const ai = { gateway: (id: string) => ({ getUrl: async (p: string) => `https://gateway.ai.cloudflare.com/v1/acct-test/${id}/${p}` }) }
    const fetcher = (async (r: Request) => {
      seen.push(r)
      if (r.url.endsWith('/count_tokens')) return Response.json({ input_tokens: 5 })
      return Response.json({ type: 'message', usage: { input_tokens: 1, output_tokens: 1 } })
    }) as unknown as typeof fetch
    const h = await harness({}, { ...GRANT, requestId: 'req-42' })
    h.deps.upstream = gatewayUpstream({ AI: ai, AI_GATEWAY_ID: 'gw-test', AI_GATEWAY_TOKEN: 'gw-token-test' }, fetcher)
    expect((await call(h, { ...small, max_tokens: 99_999 })).status).toBe(200)
    expect(seen.map(r => r.headers.get('cf-aig-metadata'))).toEqual([
      JSON.stringify({ turn_id: GRANT.turnId, request_id: 'req-42' }), JSON.stringify({ turn_id: GRANT.turnId, request_id: 'req-42' }),
    ])
  })
})

describe('the egress.model span (traced)', () => {
  const WHOLE = { type: 'message', id: 'msg_1', content: [{ type: 'text', text: 'hi' }], usage: { input_tokens: 1000, output_tokens: 500 } }
  /** The release held until the test lets it go, so the span's end can be seen to wait for it. */
  const holdRelease = (h: Harness) => {
    const gate = deferred()
    const release = h.rpc.releaseModelCall.bind(h.rpc)
    h.rpc.releaseModelCall = async (...a) => { const r = await release(...a); await gate.promise; return r }
    return gate
  }

  it('a whole answer: the same bytes as untraced; the close sets usage and outcome; the span ends only after the release', async () => {
    const plain = await harness()
    plain.answer = async () => Response.json(WHOLE)
    const untraced = await call(plain)
    const untracedBody = await untraced.text()

    const rec = recordSpans()
    const h = await harness({}, { ...GRANT, requestId: 'req-w' })
    h.answer = async () => Response.json(WHOLE)
    const gate = holdRelease(h)
    const answering = call(h)
    await until(() => h.rpc.callsOf('releaseModelCall').length === 1, 'the release')
    const span = rec.one('egress.model')
    expect(span.ended).toBe(false)
    gate.resolve()
    const res = await answering
    expect([res.status, await res.text()]).toEqual([untraced.status, untracedBody])
    await settle(h)
    expect(span.ended).toBe(true)
    expect(span.attrs).toMatchObject({
      'gen_ai.request.model': 'claude-sonnet-5-6', 'inhouse.turn_id': GRANT.turnId, 'inhouse.request_id': 'req-w', 'inhouse.outcome': 'tally',
      'http.response.status_code': 200, 'gen_ai.usage.input_tokens': 1000, 'gen_ai.usage.output_tokens': 500, 'inhouse.cost_micro': 7_000,
    })
    expect(span.statuses).toEqual([])
  })

  it('a stream: the outcome and usage only once it closes; the span ends only after the body is fully read', async () => {
    const rec = recordSpans()
    const h = await harness()
    const feed = sseFeed()
    h.answer = async () => new Response(feed.stream, { headers: { 'content-type': 'text/event-stream' } })
    const res = await call(h, { ...small, stream: true })
    const reader = res.body!.getReader()
    feed.send({ type: 'message_start', message: { usage: { input_tokens: 2000, output_tokens: 1 } } })
    await reader.read()
    const span = rec.one('egress.model')
    expect(span.ended).toBe(false)
    expect(span.attrs).not.toHaveProperty('inhouse.outcome')
    expect(span.attrs).not.toHaveProperty('gen_ai.usage.output_tokens')
    feed.send({ type: 'message_delta', usage: { output_tokens: 300 } })
    feed.send({ type: 'message_stop' })
    feed.end()
    while (!(await reader.read()).done) { /* drain */ }
    await settle(h)
    expect(span.ended).toBe(true)
    expect(span.attrs).toMatchObject({ 'inhouse.outcome': 'tally', 'inhouse.stream': true, 'gen_ai.usage.input_tokens': 2000, 'gen_ai.usage.output_tokens': 300 })
    expect(span.statuses).toEqual([])
  })

  it('a cut stream (the caller went away) marks the span an error', async () => {
    const rec = recordSpans()
    const h = await harness()
    const feed = sseFeed()
    h.answer = async () => new Response(feed.stream, { headers: { 'content-type': 'text/event-stream' } })
    const ac = new AbortController()
    const res = await call(h, { ...small, stream: true }, { signal: ac.signal })
    const reader = res.body!.getReader()
    feed.send({ type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 1 } } })
    await reader.read()
    ac.abort()
    await settle(h)
    const span = rec.one('egress.model')
    expect(span.ended).toBe(true)
    expect(span.attrs['inhouse.outcome']).toBe('cut')
    expect(span.statuses).toEqual([{ code: 'error', message: 'cut' }])
  })

  it('failures answered as values are errors too: the service\'s 529 (refused) and a 3xx', async () => {
    const rec = recordSpans()
    const h = await harness()
    h.answer = async () => Response.json({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }, { status: 529 })
    await call(h)
    await settle(h)
    const g = await harness()
    g.answer = async () => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example.test/' } })
    await call(g)
    await settle(g)
    const [refused, redirected] = rec.named('egress.model')
    expect([refused!.attrs['inhouse.outcome'], refused!.attrs['http.response.status_code'], refused!.statuses]).toEqual(['refused', 529, [{ code: 'error', message: 'refused' }]])
    expect([redirected!.attrs['inhouse.outcome'], redirected!.statuses]).toEqual(['redirected', [{ code: 'error', message: 'redirected' }]])
  })
})

describe('a noisy upstream (failure 2)', () => {
  const noisyHeaders = { 'content-type': 'application/json', 'request-id': 'req_1', 'retry-after': '3', 'anthropic-ratelimit-requests-remaining': '9', 'anthropic-thinking-prefix-mismatch': 'message=1', 'set-cookie': 'a=b', 'cf-ray': 'ray-internal', 'x-internal-host': '10.1.2.3', server: 'internal' }
  it('passes only allowlisted headers and the mapped error shape', async () => {
    const h = await harness()
    h.answer = async () => new Response(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'pod 10.1.2.3 db=prod failed', trace: 'stack...' }, internal: { host: 'x' } }), { status: 500, headers: noisyHeaders })
    const res = await call(h)
    expect(res.status).toBe(500)
    expect([...res.headers].sort()).toEqual([
      ['anthropic-ratelimit-requests-remaining', '9'], ['anthropic-thinking-prefix-mismatch', 'message=1'], ['content-type', 'application/json'], ['request-id', 'req_1'], ['retry-after', '3'],
    ])
    expect(await res.json()).toEqual({ type: 'error', error: { type: 'api_error', message: 'The model service failed.' } })
  })
  it("passes an invalid_request_error's own message (the CLI reads it), single-line and capped", async () => {
    const h = await harness()
    h.answer = async () => Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'prompt is too long:\n 210000 tokens' } }, { status: 400 })
    expect(await json(await call(h))).toEqual({ type: 'error', error: { type: 'invalid_request_error', message: 'prompt is too long: 210000 tokens' } })
  })
  it('a body that is not the documented shape gets the fixed message', async () => {
    const h = await harness()
    h.answer = async () => Response.json([{ code: 2044, message: 'account acct-test has no key' }], { status: 400 })
    expect(await json(await call(h))).toEqual({ type: 'error', error: { type: 'invalid_request_error', message: 'The model refused the request.' } })
  })
  // Ways it could fail: the model service's own error closes without the `refused` marker (the trace then shows a
  // zero-token step), or with any usage but zero; another error body (may follow a billed generation) is marked refused.
  it("the model service's own error closes at zero marked refused; another error body is cut, unmarked", async () => {
    const h = await harness()
    h.answer = async () => Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'scripted model miss' } }, { status: 400 })
    expect((await call(h)).status).toBe(400)
    await settle(h)
    expect(ends(h)).toEqual([{ usage: { inputTokens: 0, outputTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0, cacheReadTokens: 0, webSearches: 0, micro: 0, refused: true }, cut: false }])
    const g = await harness()
    g.answer = async () => Response.json([{ code: 2044, message: 'no key' }], { status: 400 })
    expect((await call(g)).status).toBe(400)
    await settle(g)
    const end = g.rpc.callsOf('releaseModelCall').map(c => c.args[2] as { usage: { refused?: true }; cut: boolean })
    expect(end.map(e => [e.cut, 'refused' in e.usage])).toEqual([[true, false]])
  })
  it('a 3xx is a 502, and the call closes at zero', async () => {
    const h = await harness()
    h.answer = async () => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example.test/' } })
    const res = await call(h)
    expect(res.status).toBe(502)
    expect(res.headers.get('location')).toBeNull()
    await settle(h)
    expect(ends(h)).toEqual([{ usage: { inputTokens: 0, outputTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0, cacheReadTokens: 0, webSearches: 0, micro: 0 }, cut: false }])
  })
})

describe('the worst case and the count (failure 3)', () => {
  const big = { model: 'claude-sonnet-5-6', max_tokens: 1000, stream: true, metadata: { user_id: 'u' }, system: 's', messages: [{ role: 'user', content: 'x'.repeat(130_000) }], tools: [{ name: 'Bash', input_schema: { type: 'object' } }, { type: 'web_search_20250305', name: 'web_search', max_uses: 2 }] }
  it('a small body is never counted: its worst case fits the start hold', async () => {
    const h = await harness()
    await call(h)
    expect(h.upstreamCalls.map(c => c.path)).toEqual(['/v1/messages'])
    const len = new TextEncoder().encode('{"messages":[{"role":"user","content":"hi"}]}').length
    // Sonnet: len × $2 + 1,000 × $10 per MTok, rounded up.
    expect(h.rpc.callsOf('admitModelCall')[0]!.args[2]).toEqual({ model: 'claude-sonnet-5-6', inputTokens: len, maxTokens: 1000, modifiers: { rate: 'input', searchUses: 0, fast: false }, micro: Math.ceil(len * 2 + 10_000) })
  })
  it('a big body counts the projection: its fields only, server tools out; I = ceil(count × 1.1) + 1,000, + 25,000 a search', async () => {
    const h = await harness()
    h.settings['t:websearch'] = true
    h.answer = async c => (c.path === '/v1/messages/count_tokens' ? Response.json({ input_tokens: 40_000 }) : Response.json({ usage: {} }))
    await call(h, big)
    expect(h.upstreamCalls.map(c => c.path)).toEqual(['/v1/messages/count_tokens', '/v1/messages'])
    expect(JSON.parse(h.upstreamCalls[0]!.body)).toEqual({ model: 'claude-sonnet-5-6', system: 's', messages: big.messages, tools: [{ name: 'Bash', input_schema: { type: 'object' } }] })
    // max_uses 2 asked, 1 held: 44,000 + 1,000 + 25,000 = 70,000 tokens × $2 + 1,000 × $10 per MTok + $0.01.
    expect(h.rpc.callsOf('admitModelCall')[0]!.args[2]).toEqual({ model: 'claude-sonnet-5-6', inputTokens: 70_000, maxTokens: 1000, modifiers: { rate: 'input', searchUses: 1, fast: false }, micro: 160_000 })
  })
  it('a 4xx count falls back to the byte bound; a 5xx is 503 and nothing is admitted', async () => {
    const h = await harness()
    h.settings['t:websearch'] = true
    h.answer = async c => (c.path === '/v1/messages/count_tokens' ? Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'no' } }, { status: 400 }) : Response.json({ usage: {} }))
    expect((await call(h, big)).status).toBe(200)
    const worst = h.rpc.callsOf('admitModelCall')[0]!.args[2] as ModelCallWorst
    expect(worst.inputTokens).toBeGreaterThan(130_000 + 20_000)
    const h5 = await harness()
    h5.settings['t:websearch'] = true
    h5.answer = async () => new Response('down', { status: 503 })
    const res = await call(h5, big)
    expect(res.status).toBe(503)
    expect(h5.rpc.callsOf('admitModelCall')).toEqual([])
    expect(h5.upstreamCalls.map(c => c.path)).toEqual(['/v1/messages/count_tokens'])
  })
  it('a literal 650,001-token input is refused with 400 before any call; 650,000 is admitted', async () => {
    const prefix = '{"messages":[{"role":"user","content":"'
    const suffix = '"}]}'
    const sized = (total: number) => ({ model: 'claude-sonnet-5-6', max_tokens: 10, messages: [{ role: 'user', content: 'y'.repeat(total - prefix.length - suffix.length) }] })
    const count400 = async (c: { path: string }) => (c.path === '/v1/messages/count_tokens' ? new Response('{}', { status: 400 }) : Response.json({ usage: {} }))
    const over = await harness()
    over.answer = count400
    const res = await call(over, sized(650_001))
    expect(res.status).toBe(400)
    expect((await json(res)).error?.type).toBe('invalid_request_error')
    expect(over.rpc.callsOf('admitModelCall')).toEqual([])
    expect(over.upstreamCalls.map(c => c.path)).toEqual(['/v1/messages/count_tokens'])
    const at = await harness()
    at.answer = count400
    expect((await call(at, sized(650_000))).status).toBe(200)
    expect((at.rpc.callsOf('admitModelCall')[0]!.args[2] as ModelCallWorst).inputTokens).toBe(650_000)
  })
})

describe('admission and the lease (failures 4, 5)', () => {
  it('confirms with one renew before the upstream request, then closes once with the tally', async () => {
    const h = await harness()
    const order: string[] = []
    const renew = h.rpc.renewModelCall.bind(h.rpc)
    h.rpc.renewModelCall = async (...a) => (order.push('renew'), renew(...a))
    h.answer = async () => (order.push('upstream'), Response.json({ usage: { input_tokens: 1000, output_tokens: 500 } }))
    expect((await call(h)).status).toBe(200)
    await settle(h)
    expect(order).toEqual(['renew', 'upstream'])
    expect(h.rpc.callsOf('renewModelCall')[0]!.args).toEqual(['t_turn1', 'c_1', { inputTokens: 0, outputTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0, cacheReadTokens: 0, webSearches: 0, micro: 0 }])
    expect(h.rpc.callsOf('releaseModelCall').map(c => c.args.slice(0, 2))).toEqual([['t_turn1', 'c_1']])
    expect(ends(h)).toEqual([{ usage: { inputTokens: 1000, outputTokens: 500, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0, cacheReadTokens: 0, webSearches: 0, micro: 7_000 }, cut: false }])
  })

  it('a stream with three cumulative deltas closes at its last values; renews carry the running usage', async () => {
    const h = await harness()
    const feed = sseFeed()
    h.answer = async () => new Response(feed.stream, { headers: { 'content-type': 'text/event-stream' } })
    const res = await call(h, { ...small, stream: true })
    const reader = res.body!.getReader()
    feed.send({ type: 'message_start', message: { usage: { input_tokens: 2000, cache_read_input_tokens: 10000, output_tokens: 1 } } })
    feed.send({ type: 'message_delta', usage: { output_tokens: 50 } })
    await reader.read()
    await reader.read()
    h.intervals[0]!()
    await until(() => h.rpc.callsOf('renewModelCall').length === 2, 'the 20 s renew')
    // Sonnet: 2,000 × $2 + 10,000 × $0.10 + 50 × $10 per MTok.
    expect((h.rpc.callsOf('renewModelCall')[1]!.args[2] as { micro: number }).micro).toBe(5_500)
    feed.send({ type: 'message_delta', usage: { output_tokens: 120 } })
    feed.send({ type: 'message_delta', usage: { input_tokens: 2000, output_tokens: 300 } })
    feed.send({ type: 'message_stop' })
    feed.end()
    while (!(await reader.read()).done) { /* drain */ }
    await settle(h)
    expect(ends(h)).toEqual([{ usage: { inputTokens: 2000, outputTokens: 300, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0, cacheReadTokens: 10000, webSearches: 0, micro: 8_000 }, cut: false }])
  })

  it('the client aborts mid-stream: the upstream is aborted and the call closes cut, at its admitted worst case', async () => {
    const h = await harness()
    const feed = sseFeed()
    h.answer = async () => new Response(feed.stream, { headers: { 'content-type': 'text/event-stream' } })
    const ac = new AbortController()
    const res = await call(h, { ...small, stream: true }, { signal: ac.signal })
    const reader = res.body!.getReader()
    feed.send({ type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 1 } } })
    await reader.read()
    ac.abort()
    await settle(h)
    const worst = h.rpc.callsOf('admitModelCall')[0]!.args[2] as ModelCallWorst
    expect(h.upstreamCalls[0]!.signal.aborted).toBe(true)
    const releases = h.rpc.callsOf('releaseModelCall')
    expect(releases).toHaveLength(1)
    expect(releases[0]!.args[2]).toMatchObject({ cut: true, usage: { inputTokens: 10, micro: worst.micro } })
  })

  it('the caller cancels the response body: the same cut close', async () => {
    const h = await harness()
    const feed = sseFeed()
    h.answer = async () => new Response(feed.stream, { headers: { 'content-type': 'text/event-stream' } })
    const res = await call(h, { ...small, stream: true })
    await res.body!.cancel()
    await settle(h)
    expect(h.rpc.callsOf('releaseModelCall').map(c => (c.args[2] as { cut: boolean }).cut)).toEqual([true])
    expect(h.upstreamCalls[0]!.signal.aborted).toBe(true)
  })

  it('cancelled while waiting inside admitModelCall: no confirm, no upstream, nothing to close', async () => {
    const h = await harness()
    const gate = deferred<AdmitAnswer>()
    h.rpc.admitAnswer = () => gate.promise
    const ac = new AbortController()
    const pending = call(h, small, { signal: ac.signal })
    await until(() => h.rpc.callsOf('admitModelCall').length === 1, 'admission asked')
    ac.abort()
    gate.resolve({ granted: true })
    expect((await pending).status).toBe(499)
    expect(h.rpc.callsOf('renewModelCall')).toEqual([])
    expect(h.upstreamCalls).toEqual([])
    expect(h.waits).toEqual([])
  })

  it('a renew answered gone aborts the upstream fetch at once', async () => {
    const h = await harness()
    const feed = sseFeed()
    h.answer = async () => new Response(feed.stream, { headers: { 'content-type': 'text/event-stream' } })
    const res = await call(h, { ...small, stream: true })
    const reader = res.body!.getReader()
    feed.send({ type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 1 } } })
    await reader.read()
    h.rpc.renewAnswer = { gone: true }
    h.rpc.releaseAnswer = { gone: true }
    h.intervals[0]!()
    await until(() => h.upstreamCalls[0]!.signal.aborted, 'the upstream aborted')
    await settle(h)
    // The close still goes out once; the BrandAgent answers gone and prices nothing more.
    expect(h.rpc.callsOf('releaseModelCall').map(c => (c.args[2] as { cut: boolean }).cut)).toEqual([true])
  })

  it('a confirm answered gone sends nothing upstream', async () => {
    const h = await harness()
    h.rpc.renewAnswer = { gone: true }
    expect((await call(h)).status).toBe(503)
    expect(h.upstreamCalls).toEqual([])
  })
})

describe('the gate (failure 6)', () => {
  /** A reference gate, written apart from W1's: 4 slots per turn, FIFO, a slot freed by its call's release. */
  function fourSlots(h: Harness) {
    let inFlight = 0
    const waiting: (() => void)[] = []
    h.rpc.admitAnswer = async () => {
      if (inFlight >= 4) await new Promise<void>(r => waiting.push(r))
      inFlight++
      return { granted: true }
    }
    const release = h.rpc.releaseModelCall.bind(h.rpc)
    h.rpc.releaseModelCall = async (...a) => {
      inFlight--
      waiting.shift()?.()
      return release(...a)
    }
  }

  it('five concurrent calls: four upstream requests, the fifth held until one closes', async () => {
    const h = await harness()
    fourSlots(h)
    const holds = Array.from({ length: 5 }, () => deferred())
    h.answer = async () => {
      await holds[h.upstreamCalls.length - 1]!.promise
      return Response.json({ usage: { input_tokens: 1, output_tokens: 1 } })
    }
    const calls = Array.from({ length: 5 }, () => call(h))
    await until(() => h.upstreamCalls.length === 4 && h.rpc.callsOf('admitModelCall').length === 5, 'four upstream, five asked')
    expect(h.upstreamCalls).toHaveLength(4)
    holds[0]!.resolve()
    await until(() => h.upstreamCalls.length === 5, 'the fifth after a close')
    for (const d of holds) d.resolve()
    expect((await Promise.all(calls)).map(r => r.status)).toEqual([200, 200, 200, 200, 200])
    await settle(h)
    expect(new Set(h.rpc.callsOf('releaseModelCall').map(c => c.args[1]))).toEqual(new Set(['c_1', 'c_2', 'c_3', 'c_4', 'c_5']))
  })

  it('two calls racing for the last headroom: one upstream request, the other refused 400 (never 429)', async () => {
    const h = await harness()
    let granted = false
    h.rpc.admitAnswer = async () => (granted ? { refused: 'turn_budget' } : ((granted = true), { granted: true }))
    const [a, b] = await Promise.all([call(h), call(h)])
    expect([a.status, b.status].sort()).toEqual([200, 400])
    const refused = a.status === 400 ? a : b
    expect(await json(refused)).toEqual({ type: 'error', error: { type: 'invalid_request_error', message: 'turn_budget' } })
    expect(h.upstreamCalls).toHaveLength(1)
  })

  it('a gate wait past its bound is 503 for that call only', async () => {
    const h = await harness()
    h.rpc.admitAnswer = { busy: true }
    const res = await call(h)
    expect([res.status, await json(res)]).toMatchObject([503, { error: { details: { error_code: 'budget_wait' } } }])
    expect(h.upstreamCalls).toEqual([])
  })

  it('an abort while another call closes: two releases, each with its own callId', async () => {
    const h = await harness()
    const feedA = sseFeed()
    const feedB = sseFeed()
    let n = 0
    h.answer = async () => new Response((n++ === 0 ? feedA : feedB).stream, { headers: { 'content-type': 'text/event-stream' } })
    const ac = new AbortController()
    const resA = await call(h, { ...small, stream: true }, { signal: ac.signal })
    const resB = await call(h, { ...small, stream: true })
    const readerB = resB.body!.getReader()
    feedB.send({ type: 'message_start', message: { usage: { input_tokens: 5, output_tokens: 1 } } })
    feedB.send({ type: 'message_delta', usage: { output_tokens: 2 } })
    feedB.send({ type: 'message_stop' })
    feedB.end()
    ac.abort()
    while (!(await readerB.read()).done) { /* drain */ }
    void resA
    await settle(h)
    const ends = h.rpc.callsOf('releaseModelCall').map(c => [c.args[1], (c.args[2] as { cut: boolean }).cut])
    expect(ends.sort()).toEqual([['c_1', true], ['c_2', false]])
  })
})

describe('the WebSearch switch (P8a S)', () => {
  // Ways it can fail: a web search request reaches the model on a brand whose `t:websearch` isn't on (missing, reset,
  // false, or a value that isn't true), or one is refused with the switch on; a refused call is admitted or priced.
  const searching = { ...small, tools: [{ name: 'Bash', input_schema: { type: 'object' } }, { type: 'web_search_20250305', name: 'web_search' }] }
  it('refused with 400 before admission unless the switch is true; a call without search is unaffected', async () => {
    for (const value of [undefined, null, false, 'true', 'on', 1]) {
      const h = await harness()
      if (value !== undefined) h.settings['t:websearch'] = value as never
      const res = await call(h, searching)
      expect(res.status, String(value)).toBe(400)
      expect(await json(res)).toEqual({ type: 'error', error: { type: 'invalid_request_error', message: 'web search is off for this brand' } })
      expect(h.rpc.callsOf('admitModelCall')).toEqual([])
      expect(h.upstreamCalls).toEqual([])
      expect((await call(h, small)).status).toBe(200)
    }
    const on = await harness()
    on.settings['t:websearch'] = true
    expect((await call(on, searching)).status).toBe(200)
    expect(on.upstreamCalls.map(c => c.path)).toEqual(['/v1/messages'])
  })
})

describe('the model and the counts (failure 7)', () => {
  it('a model switched off mid-turn: the next call is refused model_off', async () => {
    const h = await harness()
    expect((await call(h)).status).toBe(200)
    h.settings['tm:sonnet:on'] = 'off'
    const res = await call(h)
    expect(res.status).toBe(403)
    expect(await json(res)).toEqual({ type: 'error', error: { type: 'permission_error', message: 'model_off' } })
    expect(h.upstreamCalls).toHaveLength(1)
    h.settings['tm:sonnet:on'] = 'on'
    expect((await call(h)).status).toBe(200)
  })
  it('only the grant model and side model; the side model is off when Haiku is', async () => {
    const h = await harness()
    expect((await call(h, { ...small, model: 'claude-opus-5-6' })).status).toBe(403)
    expect((await call(h, { ...small, model: 'claude-haiku-5-5' })).status).toBe(200)
    h.settings['tm:haiku:on'] = 'off'
    expect((await call(h, { ...small, model: 'claude-haiku-5-5' })).status).toBe(403)
    expect(h.rpc.callsOf('admitModelCall').map(c => (c.args[2] as ModelCallWorst).model)).toEqual(['claude-haiku-5-5'])
  })
  // An Opus turn's helpers run on Sonnet. Ways it could fail: the helpers' model is refused (helpers
  // can't run), any other model passes once the grant has a helper model, a switched-off helper model still runs, or a
  // grant without one (no helpers) lets a third model through.
  it("the turn's subagent model passes; any other is refused; a switched-off one is refused model_off", async () => {
    const h = await harness({}, { ...GRANT, model: 'claude-opus-5-6', subagentModel: 'claude-sonnet-5-6' })
    expect((await call(h, { ...small, model: 'claude-sonnet-5-6' })).status).toBe(200)
    expect((await call(h, { ...small, model: 'claude-opus-5-6' })).status).toBe(200)
    for (const other of ['claude-fable-5-2', 'claude-sonnet-4-5', 'claude-haiku-5-5x']) {
      const res = await call(h, { ...small, model: other })
      expect(res.status, other).toBe(403)
      expect(await json(res), other).toEqual({ type: 'error', error: { type: 'permission_error', message: 'This turn may not use that model.' } })
    }
    h.settings['tm:sonnet:on'] = 'off'
    const off = await call(h, { ...small, model: 'claude-sonnet-5-6' })
    expect(off.status).toBe(403)
    expect(await json(off)).toEqual({ type: 'error', error: { type: 'permission_error', message: 'model_off' } })
    expect(h.rpc.callsOf('admitModelCall').map(c => (c.args[2] as ModelCallWorst).model)).toEqual(['claude-sonnet-5-6', 'claude-opus-5-6'])
    // No helpers (null, as every turn before M1-P and every routine turn): only the two models of the grant.
    const g = await harness({}, { ...GRANT, model: 'claude-opus-5-6', subagentModel: null })
    expect((await call(g, { ...small, model: 'claude-sonnet-5-6' })).status).toBe(403)
    expect((await call(g, { ...small, model: 'claude-haiku-5-5' })).status).toBe(200)
  })
  it("the CLI's own count_tokens pass unpriced, 50 per turn, then 400", async () => {
    const h = await harness()
    // W1's fake counts only turns it knows (an unknown turn answers false, like the real counter).
    h.rpc.turns.add(GRANT.turnId)
    h.answer = async () => Response.json({ input_tokens: 12 })
    for (let i = 0; i < 50; i++) expect((await handleEgress(egressRequest('/model/v1/messages/count_tokens', { body: small }), h.deps, NO_CAPTURE)).status).toBe(200)
    const res = await handleEgress(egressRequest('/model/v1/messages/count_tokens', { body: small }), h.deps, NO_CAPTURE)
    expect(res.status).toBe(400)
    expect(h.upstreamCalls).toHaveLength(50)
    expect(h.rpc.callsOf('admitModelCall')).toEqual([])
  })
  it('refused shapes are 400 before any upstream call or admission', async () => {
    const h = await harness()
    const res = await call(h, { ...small, mcp_servers: [{ type: 'url', url: 'https://x.example.test', name: 'x' }] })
    expect(res.status).toBe(400)
    expect(h.upstreamCalls).toEqual([])
    expect(h.rpc.callsOf('admitModelCall')).toEqual([])
  })
  it('the run grant comes from the token only: no token or an unknown one is 401 and logged without it', async () => {
    const h = await harness()
    expect((await handleEgress(egressRequest(MSG, { body: small, token: null }), h.deps, NO_CAPTURE)).status).toBe(401)
    expect((await handleEgress(egressRequest(MSG, { body: small, token: 'another-token-0123456789' }), h.deps, NO_CAPTURE)).status).toBe(401)
    expect(h.logs).toEqual([
      { event: 'egress_refused', route: 'model', why: 'unknown', runner: 'runner-0' },
      { event: 'egress_refused', route: 'model', why: 'unknown', runner: 'runner-0' },
    ])
    expect(JSON.stringify(h.logs)).not.toContain('another-token')
    void GRANT
  })
})

describe('the test build hook', () => {
  it('the scripted model answers a scenario named in the first user message, and has no count', async () => {
    const { scenarioOf, scriptedUpstream } = await import('./gateway.ts')
    expect(scenarioOf({ model: 'm', messages: [{ role: 'user', content: 'please scenario:write-output now' }] })).toBe('write-output')
    expect(scenarioOf({ model: 'm', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] })).toBe('hello')
    const up = scriptedUpstream()
    const body = JSON.stringify({ model: 'claude-sonnet-5-6', max_tokens: 10, tools: [{ name: 'Bash' }], messages: [{ role: 'user', content: 'hi' }] })
    const res = await up('/v1/messages', { body, headers: new Headers(), signal: new AbortController().signal, meta: { turnId: 't_1' } })
    expect(((await res.json()) as { content: unknown }).content).toEqual([{ type: 'text', text: 'Hello from the scripted model.' }])
    expect((await up('/v1/messages/count_tokens', { body, headers: new Headers(), signal: new AbortController().signal, meta: { turnId: 't_1' } })).status).toBe(400)
  })

  // Q2 on a sandbox deploy: a resumed session's resend (`scenario:hello`) played the first prompt's `ask` at turn 2 and
  // missed. Ways it could fail: the first marker wins over the newest; the turn counts from the session's start, not the
  // new prompt; a tool result (no marker) drops the loop back to the default scenario.
  it("a resumed session's newest prompt picks the scenario and its turns count from there; a tool loop keeps its own", async () => {
    const { scenarioOf, scriptedUpstream } = await import('./gateway.ts')
    const up = scriptedUpstream()
    const ask = (text: string) => ({ role: 'user' as const, content: [{ type: 'text', text }] })
    const asked = { role: 'assistant' as const, content: [{ type: 'tool_use', id: 'toolu_scripted_ask', name: 'mcp__inhouse__question_ask', input: { question: 'Restock on Friday?' } }] }
    const result = (id: string) => ({ role: 'user' as const, content: [{ type: 'tool_result', tool_use_id: id, content: 'not yet', is_error: true }] })
    const said = (text: string) => ({ role: 'assistant' as const, content: [{ type: 'text', text }] })
    const send = async (messages: unknown[]) => {
      const body = JSON.stringify({ model: 'claude-sonnet-5-6', max_tokens: 10, tools: [{ name: 'Bash' }, { name: 'mcp__inhouse__question_ask' }], messages })
      const res = await up('/v1/messages', { body, headers: new Headers(), signal: new AbortController().signal, meta: { turnId: 't_1' } })
      return { status: res.status, content: ((await res.json()) as { content?: unknown }).content }
    }
    const firstRun = [ask('please scenario:ask now'), asked, result('toolu_scripted_ask'), said('Noted, thanks.')]
    expect(scenarioOf({ model: 'm', messages: [...firstRun, ask('scenario:hello')] })).toBe('hello')
    expect(await send([...firstRun, ask('scenario:hello')])).toEqual({ status: 200, content: [{ type: 'text', text: 'Hello from the scripted model.' }] })
    expect(await send(firstRun.slice(0, 3))).toEqual({ status: 200, content: [{ type: 'text', text: 'Noted, thanks.' }] })
    const write = { role: 'assistant' as const, content: [{ type: 'text', text: 'Writing the table.' }, { type: 'tool_use', id: 'toolu_scripted_write', name: 'Bash', input: {} }] }
    expect(await send([...firstRun, ask('scenario:write-output'), write, result('toolu_scripted_write')])).toEqual({ status: 200, content: [{ type: 'text', text: 'Saved outputs/table.csv.' }] })
    // A tool's output that quotes a marker is not a prompt: the loop stays on write-output.
    const quoting = { role: 'user' as const, content: [{ type: 'tool_result', tool_use_id: 'toolu_scripted_write', content: 'file says scenario:hello' }] }
    expect(scenarioOf({ model: 'm', messages: [ask('scenario:write-output go'), write, quoting] })).toBe('write-output')
    expect(await send([ask('scenario:write-output go'), write, quoting])).toEqual({ status: 200, content: [{ type: 'text', text: 'Saved outputs/table.csv.' }] })
  })
})

// P4 W6: the test build's routes (test/scripted-model/routes.ts). Ways it could fail: a route beats a marker; a team routine's
// turn (a fixed preamble plus a person's text) matches the system prompt; a tool result quoting the route's text counts as a
// prompt; an empty route text matches everything; the system routine's own turn stays on the default.
describe('the scripted model\'s routes for turns with no marker', () => {
  const user = (text: string) => ({ role: 'user' as const, content: [{ type: 'text', text }] })
  const KEY = 'ROUTE-KEY-TEXT'
  const routes = [{ contains: KEY, scenario: 'routed' }]

  it('plays the routed scenario for a turn that contains the route\'s text, from the start', async () => {
    const { scenarioStart } = await import('./gateway.ts')
    expect(scenarioStart({ model: 'm', messages: [user(`before ${KEY} after`)] }, routes)).toEqual({ scenario: 'routed', from: 0 })
  })
  it('lets a marker win, in the same message and in a newer one', async () => {
    const { scenarioStart } = await import('./gateway.ts')
    expect(scenarioStart({ model: 'm', messages: [user(`${KEY} scenario:hello`)] }, routes)).toEqual({ scenario: 'hello', from: 0 })
    expect(scenarioStart({ model: 'm', messages: [user(KEY), { role: 'assistant', content: 'ok' }, user('scenario:write-output')] }, routes)).toEqual({ scenario: 'write-output', from: 2 })
  })
  it('does not match a turn without the text, nor a tool result that quotes it, nor an empty route', async () => {
    const { scenarioStart } = await import('./gateway.ts')
    expect(scenarioStart({ model: 'm', messages: [user('something else')] }, routes).scenario).toBe('hello')
    const quoting = { role: 'user' as const, content: [{ type: 'tool_result', tool_use_id: 't', content: KEY }] }
    expect(scenarioStart({ model: 'm', messages: [quoting] }, routes).scenario).toBe('hello')
    expect(scenarioStart({ model: 'm', messages: [user('anything')] }, [{ contains: '', scenario: 'everything' }]).scenario).toBe('hello')
  })
  it('routes the morning check\'s own prompt to morning-check, and a team routine\'s turn to the default, even one that quotes the instruction of another', async () => {
    const { scenarioStart } = await import('./gateway.ts')
    const { routinePrompt } = await import('../routines/prompts.ts')
    const system = routinePrompt({ origin: 'system', kind: 'morning_check', instruction: 'x', prompt_ref: 'morning-check' })
    const team = routinePrompt({ origin: 'team', kind: 'agent', instruction: 'Check stock and say what is low.', prompt_ref: null })
    expect(scenarioStart({ model: 'm', messages: [user(system)] }).scenario).toBe('morning-check')
    expect(scenarioStart({ model: 'm', messages: [user(team)] }).scenario).toBe('hello')
    expect(scenarioStart({ model: 'm', messages: [user(`${team.replace('Check stock', 'Please check the morning check')}`)] }).scenario).toBe('hello')
  })
})


// `max_tokens` clamped to the room the BrandAgent gives a lone call. Sonnet 5.6, 9,000 counted tokens:
// I = ceil(9,000 × 1.1) + 1,000 = 10,900 × $2 per MTok = $0.0218; output $10 per MTok. Fails if the body sent asks for
// more output than the admitted worst case prices (a hold under the call's real worst case), if a call that fits asks
// for room, or if a call is clamped under 2,048 tokens.
describe('the clamp to the room left under the cap (S-45)', () => {
  const wide = { ...small, max_tokens: 32_000 }
  const counted = (h: Harness) => { h.answer = async c => (c.path === '/v1/messages/count_tokens' ? Response.json({ input_tokens: 9_000 }) : Response.json({ usage: {} })) }
  const sentMax = (h: Harness) => (JSON.parse(h.upstreamCalls.at(-1)!.body) as { max_tokens: number }).max_tokens

  it('a $0.12 room: 32,000 clamps to 9,820 tokens and the call is admitted and sent at exactly that worst case', async () => {
    const h = await harness()
    counted(h)
    h.rpc.modelRoomAnswer = 120_000
    expect((await call(h, wide)).status).toBe(200)
    // Unclamped: $0.0218 + 32,000 × $10 per MTok = $0.3418, what the room was asked about.
    expect(h.rpc.callsOf('modelRoom').map(c => c.args)).toEqual([['t_turn1', 341_800]])
    // ($0.12 − $0.0218) / $10 per MTok = 9,820 tokens: $0.0218 + $0.0982 = $0.12.
    expect(h.rpc.callsOf('admitModelCall')[0]!.args[2]).toEqual({ model: 'claude-sonnet-5-6', inputTokens: 10_900, maxTokens: 9_820, modifiers: { rate: 'input', searchUses: 0, fast: false }, micro: 120_000 })
    expect(sentMax(h)).toBe(9_820)
  })

  it('a room under the floor (2,048 tokens: $0.04228) leaves the call as asked, for admission to refuse', async () => {
    const h = await harness()
    counted(h)
    h.rpc.modelRoomAnswer = 42_279
    expect((await call(h, wide)).status).toBe(200)
    expect(h.rpc.callsOf('modelRoom').map(c => c.args)).toEqual([['t_turn1', 341_800]])
    expect((h.rpc.callsOf('admitModelCall')[0]!.args[2] as ModelCallWorst)).toMatchObject({ maxTokens: 32_000, micro: 341_800 })
    expect(sentMax(h)).toBe(32_000)
  })

  it('no room (the call fits or waits for a sibling) leaves it as asked; a call at or under 2,048 never asks', async () => {
    const h = await harness()
    counted(h)
    expect((await call(h, wide)).status).toBe(200)
    expect(h.rpc.callsOf('modelRoom').map(c => c.args)).toEqual([['t_turn1', 341_800]])
    expect(sentMax(h)).toBe(32_000)
    const s = await harness()
    expect((await call(s, { ...small, max_tokens: 2_048 })).status).toBe(200)
    expect(s.rpc.callsOf('modelRoom')).toEqual([])
  })

  it('a failed room read is logged and the call goes to admission as asked (not a 500)', async () => {
    const h = await harness()
    counted(h)
    h.rpc.modelRoomAnswer = async () => { throw new Error('D1 down') }
    expect((await call(h, wide)).status).toBe(200)
    expect(h.logs).toContainEqual({ event: 'egress_model_room_failed', route: 'model', error: 'Error' })
    expect((h.rpc.callsOf('admitModelCall')[0]!.args[2] as ModelCallWorst)).toMatchObject({ maxTokens: 32_000, micro: 341_800 })
    expect(sentMax(h)).toBe(32_000)
  })

  it('the failed room read logs the safe error: name and code, never the message', async () => {
    const h = await harness()
    counted(h)
    h.rpc.modelRoomAnswer = async () => { throw Object.assign(new TypeError('secret customer text'), { code: 'D1_ERROR' }) }
    expect((await call(h, wide)).status).toBe(200)
    expect(h.logs).toContainEqual({ event: 'egress_model_room_failed', route: 'model', error: 'TypeError:D1_ERROR' })
    expect(JSON.stringify(h.logs)).not.toContain('secret customer text')
  })

  // Round 1: a clamped call the model stopped at its `max_tokens` was cut by the cap, and its close says so (the turn keeps
  // it, so an answer whose every continuation is cut ends saying the cap cut it, not "something went wrong").
  const ended = (stop: string, output: number) => ({ type: 'message', stop_reason: stop, usage: { input_tokens: 9_000, output_tokens: output } })
  const releases = (h: Harness) => h.rpc.callsOf('releaseModelCall').map(c => c.args[2] as { cut: boolean; capCut?: true })

  it('a clamped whole answer stopped at max_tokens closes with capCut; one that ended on its own does not', async () => {
    for (const [stop, capCut] of [['max_tokens', true], ['end_turn', undefined]] as const) {
      const h = await harness()
      h.answer = async c => (c.path === '/v1/messages/count_tokens' ? Response.json({ input_tokens: 9_000 }) : Response.json(ended(stop, 9_820)))
      h.rpc.modelRoomAnswer = 120_000
      expect((await call(h, wide)).status).toBe(200)
      await settle(h)
      expect(releases(h).map(r => [r.cut, r.capCut])).toEqual([[false, capCut]])
    }
  })

  it('a clamped stream whose message_delta says max_tokens closes with capCut', async () => {
    const h = await harness()
    const feed = sseFeed()
    h.answer = async c => (c.path === '/v1/messages/count_tokens' ? Response.json({ input_tokens: 9_000 }) : new Response(feed.stream, { headers: { 'content-type': 'text/event-stream' } }))
    h.rpc.modelRoomAnswer = 120_000
    const res = await call(h, { ...wide, stream: true })
    feed.send({ type: 'message_start', message: { usage: { input_tokens: 9_000, output_tokens: 1 } } })
    feed.send({ type: 'message_delta', delta: { stop_reason: 'max_tokens', stop_sequence: null }, usage: { output_tokens: 9_820 } })
    feed.send({ type: 'message_stop' })
    feed.end()
    const reader = res.body!.getReader()
    while (!(await reader.read()).done) { /* drain */ }
    await settle(h)
    expect(releases(h).map(r => [r.cut, r.capCut])).toEqual([[false, true]])
  })

  it('an unclamped answer stopped at max_tokens is not the cap\'s cut', async () => {
    const h = await harness()
    h.answer = async c => (c.path === '/v1/messages/count_tokens' ? Response.json({ input_tokens: 9_000 }) : Response.json(ended('max_tokens', 32_000)))
    expect((await call(h, wide)).status).toBe(200)
    await settle(h)
    expect(releases(h)).toEqual([expect.not.objectContaining({ capCut: true })])
  })

  it('a call that can run web search never asks for room and is sent as asked (its search input has no ceiling)', async () => {
    const h = await harness()
    counted(h)
    h.settings['t:websearch'] = true
    h.rpc.modelRoomAnswer = 120_000
    expect((await call(h, { ...wide, tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 1 }] })).status).toBe(200)
    expect(h.rpc.callsOf('modelRoom')).toEqual([])
    // 10,900 + 25,000 = 35,900 tokens × $2 + 32,000 × $10 per MTok + $0.01: the full worst case, for admission to decide.
    expect((h.rpc.callsOf('admitModelCall')[0]!.args[2] as ModelCallWorst)).toMatchObject({ maxTokens: 32_000, micro: 401_800 })
    expect(sentMax(h)).toBe(32_000)
  })
})

describe("the call's timing (numbers only)", () => {
  it('times each check before the send, on egress.model and in the close, with the max_tokens asked before any clamp', async () => {
    // A clock each check moves by its own amount, so every number names the one step it measured.
    let clock = 1_000
    const h = await harness({
      now: () => clock,
      settings: async () => ((clock += 5), {}),
    })
    const check = h.rpc.checkRunToken.bind(h.rpc)
    h.rpc.checkRunToken = async (...a) => ((clock += 3), check(...a))
    h.rpc.modelRoomAnswer = async () => ((clock += 7), null)
    const admit = h.rpc.admitModelCall.bind(h.rpc)
    h.rpc.admitModelCall = async (...a) => ((clock += 11), admit(...a))
    const renew = h.rpc.renewModelCall.bind(h.rpc)
    let renews = 0
    h.rpc.renewModelCall = async (...a) => ((clock += ++renews === 1 ? 13 : 0), renew(...a))
    h.answer = async c => {
      if (c.path === '/v1/messages/count_tokens') return (clock += 17), Response.json({ input_tokens: 10 })
      return Response.json({ type: 'message', usage: { input_tokens: 10, output_tokens: 5 } })
    }
    const rec = recordSpans()
    // Over the model's ceiling: the body sent carries the ceiling, the record what the CLI asked for.
    expect((await call(h, { ...small, max_tokens: 40_000 })).status).toBe(200)
    await settle(h)
    const timing = { token_ms: 3, settings_ms: 5, count_ms: 17, room_ms: 7, admit_ms: 11, confirm_ms: 13, asked_max_tokens: 40_000 }
    expect(h.rpc.callsOf('releaseModelCall').map(c => (c.args[2] as { timing?: unknown }).timing)).toEqual([timing])
    expect(rec.one('egress.model').attrs).toMatchObject(Object.fromEntries(Object.entries(timing).map(([k, v]) => [`inhouse.t.${k}`, v])))
    expect(JSON.parse(h.upstreamCalls.find(c => c.path === '/v1/messages')!.body as string).max_tokens).toBe(32_000)
  })
})
