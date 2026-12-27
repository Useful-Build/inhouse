// The model route with `ADMIT_ONE_CALL` (model.ts `modelRouteOneCall`). Ways it can go wrong, written down first:
//  1. more than one BrandAgent call before a model call is sent (or the settings read, or a count, when none is needed);
//  2. a request with a loose byte bound that fits is counted anyway, or one over `INPUT_BOUND` or marked `mustCount` is
//     sent on its byte bound; a 700 KB request with ample room isn't sent;
//  3. the count goes upstream before the token is checked; a refused token or another model is told anything but 401
//     or 403 first;
//  4. a caller gone after the grant leaves its hold running (it must be released `unsent`, at zero);
//  5. a call whose real input passes its held input isn't logged;
//  6. with the switch off, anything differs from the checks as before;
//  7. a stream cut on the loose byte bound is booked at that bound after it told its real input (several times what it
//     could cost), or under its usage;
//  8. a call granted beside its extend (`unheld`) waits for the ledger before its request goes out, or keeps running
//     after the ledger refused it;
//  9. a turn that started on a former model id is refused, or runs unpriced, on either path.
import { describe, expect, it } from 'vitest'
import { handleEgress } from './index.ts'
import { deferred, egressRequest, GRANT, harness, NO_CAPTURE, sseFeed, until } from './testing/harness.ts'
import type { Harness } from './testing/harness.ts'
import type { ModelAdmitAsk, ModelCallEnd } from '../do/brand-agent/ports.ts'
import { CATALOG } from '../model/catalog.ts'
import { priceWorst } from '../model/pricing.ts'
import { admitModel } from '../do/brand-agent/admit-model.ts'
import { countGuard } from '../../shared/testing/count-guard.ts'
import { hashOf, partsOf } from '../testing/brand-agent/admit-parts.ts'
import { inAgent, settle, ok } from '../testing/brand-agent/core-harness.ts'
import type { Harness as AgentHarness } from '../testing/brand-agent/core-harness.ts'

const MSG = '/model/v1/messages'
const SONNET = 'claude-sonnet-5-6'
/** Claude Code's usual ask: 32,000 output tokens, which today always pays for an upstream count on Sonnet. */
const usual = { model: SONNET, max_tokens: 32_000, messages: [{ role: 'user', content: 'hi' }] }
const call = (h: Harness, body: unknown = usual, init: { signal?: AbortSignal; token?: string | null } = {}) =>
  handleEgress(egressRequest(MSG, { body, ...init }), h.deps, NO_CAPTURE)
const methods = (h: Harness) => h.rpc.calls.map(c => c.method)
const paths = (h: Harness) => h.upstreamCalls.map(c => c.path)
const asks = (h: Harness) => h.rpc.callsOf('admitModel').map(c => (c.args[0] as ModelAdmitAsk).call.kind)
const timingOf = (h: Harness) => (h.rpc.callsOf('releaseModelCall')[0]!.args[2] as { timing: Record<string, number> }).timing
/** A text request of about `kb` KB of JSON (its byte bound is about that many tokens). */
const sized = (kb: number) => ({ ...usual, messages: [{ role: 'user', content: 'x'.repeat(kb * 1000) }] })
/** A PDF whose pages can't be read from its bytes: always counted (request.ts). */
const packedPdf = () => ({
  ...usual,
  messages: [{ role: 'user', content: [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: btoa(`%PDF-1.5\n${'x'.repeat(9001)}`) } }] }],
})

/** A stepping clock: every read is 5 ms after the last, so each check's time is the number of reads it spans. */
async function oneCall(over: Parameters<typeof harness>[0] = {}): Promise<Harness> {
  let t = 1_800_000_000_000
  return harness({ admitOneCall: true, now: () => (t += 5), ...over })
}

describe('one hop before a model call (failure 1)', () => {
  it("the usual ask: one admitModel, no token check, no settings read, no count; the timing record shows the one hop", async () => {
    const h = await oneCall()
    let settingsRead = 0
    h.deps.settings = async () => { settingsRead++; return {} }
    const res = await call(h)
    expect(res.status).toBe(200)
    await Promise.all(h.waits)
    expect(methods(h), countGuard('before a model call', 'BrandAgent calls (one hop, then the close after the call)', 'server/egress/admit-one-call.test.ts')).toEqual(['admitModel', 'releaseModelCall'])
    expect(asks(h)).toEqual(['bytes'])
    expect(paths(h), countGuard('before a model call', 'upstream requests (no token count first)', 'server/egress/admit-one-call.test.ts')).toEqual(['/v1/messages'])
    expect(settingsRead, countGuard('before a model call', 'settings reads', 'server/egress/admit-one-call.test.ts')).toBe(0)
    // Every check is inside the one call: its time is admit_ms, and the other checks are 0.
    expect(timingOf(h)).toEqual({ token_ms: 0, settings_ms: 0, count_ms: 0, room_ms: 0, admit_ms: 5, confirm_ms: 0, asked_max_tokens: 32_000 })
  })

  it('the same ask with the switch off: four BrandAgent calls, a settings read and an upstream count (before)', async () => {
    const h = await harness()
    let settingsRead = 0
    h.deps.settings = async () => { settingsRead++; return {} }
    h.answer = async c => (c.path === '/v1/messages/count_tokens' ? Response.json({ input_tokens: 10 }) : Response.json({ type: 'message', usage: { input_tokens: 10, output_tokens: 5 } }))
    expect((await call(h)).status).toBe(200)
    await Promise.all(h.waits)
    expect(methods(h)).toEqual(['checkRunToken', 'modelRoom', 'admitModelCall', 'renewModelCall', 'releaseModelCall'])
    expect(paths(h)).toEqual(['/v1/messages/count_tokens', '/v1/messages'])
    expect(settingsRead).toBe(1)
  })
})

describe('the checks before the one call (failure 3)', () => {
  it('mustCount: the token is checked before the count goes upstream; a refused token sends nothing', async () => {
    const bad = await oneCall()
    const refused = await call(bad, packedPdf(), { token: 'not-the-run-token-0123456789abcdef' })
    expect(refused.status).toBe(401)
    expect(paths(bad)).toEqual([])
    expect(bad.logs).toContainEqual(expect.objectContaining({ event: 'egress_refused', route: 'model', why: 'unknown' }))
    const h = await oneCall()
    h.answer = async c => (c.path === '/v1/messages/count_tokens' ? Response.json({ input_tokens: 4_000 }) : Response.json({ type: 'message', usage: { input_tokens: 4_000, output_tokens: 5 } }))
    expect((await call(h, packedPdf())).status).toBe(200)
    expect(asks(h)).toEqual(['check', 'counted'])
    expect(paths(h)).toEqual(['/v1/messages/count_tokens', '/v1/messages'])
    // The counted worst case: ceil(4,000 × 1.1) + 1,000 input tokens.
    expect((h.rpc.callsOf('admitModel')[1]!.args[0] as ModelAdmitAsk).call).toMatchObject({ kind: 'counted', worst: { inputTokens: 5_400 } })
  })

  it('a request refused before the one call: 401 for a bad token first, 403 for another model, then its own answer', async () => {
    const h = await oneCall()
    expect((await call(h, '{not json', { token: 'not-the-run-token-0123456789abcdef' })).status).toBe(401)
    expect((await call(h, '{not json')).status).toBe(400)
    // Another model with a refused beta: the model's 403 comes first, as it did.
    const other = { ...usual, model: 'claude-opus-5-6', thinking: { type: 'nope' }, mcp_servers: [] }
    const res = await call(h, other)
    expect(res.status).toBe(403)
    expect(await res.json()).toMatchObject({ error: { type: 'permission_error', message: 'This turn may not use that model.' } })
    expect((await call(h, { ...usual, mcp_servers: [] })).status).toBe(400)
    expect(paths(h)).toEqual([])
  })

  it('the one call\'s refusals: token 401, model 403, web search 400, a cap 400, busy and gone 503', async () => {
    const cases = [
      [{ token: 'expired' }, 401], [{ wrongModel: true }, 403], [{ searchOff: true }, 400], [{ refused: 'cap_reached' }, 400],
      [{ busy: true }, 503], [{ gone: true }, 503],
    ] as const
    for (const [answer, status] of cases) {
      const h = await oneCall()
      h.rpc.admitModelAnswer = answer
      const res = await call(h)
      expect(res.status, JSON.stringify(answer)).toBe(status)
      // Only the wait for the budget is named as our own limit, for the run's end to say.
      expect((await res.text()).includes('"error_code":"budget_wait"'), JSON.stringify(answer)).toBe('busy' in answer)
      expect(paths(h)).toEqual([])
    }
  })
})

describe('when the count runs (failure 2)', () => {
  it('the gate answers `count` (refused on the byte bound, or over a quarter of the room): counted, then admitted on the count', async () => {
    const h = await oneCall()
    const grant = h.rpc.grants.values().next().value!
    h.rpc.admitModelAnswer = async ask => (ask.call.kind === 'counted' ? { granted: true, grant, worst: ask.call.worst } : { count: true, grant })
    h.answer = async c => (c.path === '/v1/messages/count_tokens' ? Response.json({ input_tokens: 10 }) : Response.json({ type: 'message', usage: { input_tokens: 10, output_tokens: 5 } }))
    expect((await call(h)).status).toBe(200)
    expect(asks(h)).toEqual(['bytes', 'counted'])
    expect(paths(h)).toEqual(['/v1/messages/count_tokens', '/v1/messages'])
    await Promise.all(h.waits)
    // Two hops and the count, each timed: 5 ms per clock read.
    expect(timingOf(h)).toMatchObject({ token_ms: 0, settings_ms: 0, room_ms: 0, confirm_ms: 0, count_ms: 5, admit_ms: 10 })
  })

  it('a count the model service refuses (4xx): held on the byte bound again, and a second `count` answers that refusal, never a fence', async () => {
    const h = await oneCall()
    const grant = h.rpc.grants.values().next().value!
    h.rpc.admitModelAnswer = async () => ({ count: true, grant })
    h.answer = async () => Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'no' } }, { status: 400 })
    const res = await call(h)
    expect([res.status, await res.json()]).toMatchObject([400, { error: { message: 'no' } }])
    expect(asks(h)).toEqual(['bytes', 'bytes'])
    expect(paths(h)).toEqual(['/v1/messages/count_tokens'])
  })

  it('the count unanswered: 503, nothing held', async () => {
    const h = await oneCall()
    h.rpc.admitModelAnswer = async () => ({ count: true, grant: h.rpc.grants.values().next().value! })
    h.answer = async () => new Response('down', { status: 502 })
    expect((await call(h)).status).toBe(503)
    expect(asks(h)).toEqual(['bytes'])
  })

  it('a mustCount request whose count answers 429 (503, sent again) or 400 (that refusal): never held on its byte bound, nothing sent', async () => {
    for (const status of [429, 400]) {
      const h = await oneCall()
      h.answer = async () => Response.json({ type: 'error', error: { type: status === 429 ? 'rate_limit_error' : 'invalid_request_error', message: 'no' } }, { status })
      const res = await call(h, packedPdf())
      expect(res.status, String(status)).toBe(status === 429 ? 503 : 400)
      expect(await res.json()).toMatchObject({ error: { message: status === 429 ? "The model service didn't answer. Try again in a moment." : 'no' } })
      // Only the check before the count (no money): no byte-bound ask, nothing held.
      expect(asks(h)).toEqual(['check'])
      expect(paths(h)).toEqual(['/v1/messages/count_tokens'])
    }
  })

  it('a count that answers 429 is the count unanswered (503, nothing more held), never a fallback to the byte bound', async () => {
    const h = await oneCall()
    h.rpc.admitModelAnswer = async () => ({ count: true, grant: h.rpc.grants.values().next().value! })
    h.answer = async () => Response.json({ type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } }, { status: 429 })
    expect((await call(h)).status).toBe(503)
    expect(asks(h)).toEqual(['bytes'])
  })

  it('a counted call clamped to the room is sent with its clamped max_tokens', async () => {
    const h = await oneCall()
    const grant = h.rpc.grants.values().next().value!
    h.rpc.admitModelAnswer = async ask => (ask.call.kind !== 'counted' ? { count: true, grant } : { granted: true, grant, worst: { ...ask.call.worst, maxTokens: 20_000, micro: 1 } })
    h.answer = async c => (c.path === '/v1/messages/count_tokens' ? Response.json({ input_tokens: 10 }) : Response.json({ type: 'message', usage: { input_tokens: 10, output_tokens: 5 } }))
    expect((await call(h)).status).toBe(200)
    expect((h.rpc.callsOf('admitModel')[1]!.args[0] as ModelAdmitAsk).call).toMatchObject({ kind: 'counted', clamp: { rate: 'input', modifiers: { fast: false, geo: null } } })
    expect(JSON.parse(h.upstreamCalls[1]!.body)).toMatchObject({ max_tokens: 20_000 })
  })
})

describe('a stream whose cap clamp cut the answer', () => {
  it('ends only once the gate has its close, so the turn\'s end can\'t land before the cap\'s cut', async () => {
    const h = await oneCall()
    const grant = h.rpc.grants.values().next().value!
    h.rpc.admitModelAnswer = async ask => (ask.call.kind !== 'counted' ? { count: true, grant } : { granted: true, grant, worst: { ...ask.call.worst, maxTokens: 9_000 } })
    const feed = sseFeed()
    h.answer = async c => (c.path === '/v1/messages/count_tokens' ? Response.json({ input_tokens: 10 }) : new Response(feed.stream, { headers: { 'content-type': 'text/event-stream' } }))
    const answered = deferred()
    const release = h.rpc.releaseModelCall.bind(h.rpc)
    h.rpc.releaseModelCall = async (...a) => { const r = await release(...a); await answered.promise; return r }
    const res = await call(h, { ...usual, stream: true })
    feed.send({ type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 1 } } })
    feed.send({ type: 'message_delta', delta: { stop_reason: 'max_tokens', stop_sequence: null }, usage: { output_tokens: 9_000 } })
    feed.send({ type: 'message_stop' })
    feed.end()
    let ended = false
    const reader = res.body!.getReader()
    const drained = (async () => { while (!(await reader.read()).done) { /* drain */ } ended = true })()
    await until(() => h.rpc.callsOf('releaseModelCall').length === 1, 'the release')
    // Past a macrotask, so an end already on its way to the reader would have got there.
    await new Promise(r => setTimeout(r, 0))
    expect(ended).toBe(false)
    expect(h.rpc.callsOf('releaseModelCall')[0]!.args[2]).toMatchObject({ cut: false, capCut: true })
    answered.resolve()
    await drained
    await Promise.all(h.waits)
  })
})

describe('the confirm merged in (failure 4)', () => {
  it('the caller gone while the one call was out: released unsent at zero, nothing sent upstream, 499', async () => {
    const h = await oneCall()
    const ac = new AbortController()
    const grant = h.rpc.grants.values().next().value!
    h.rpc.admitModelAnswer = async ask => {
      ac.abort()
      if (ask.call.kind === 'check') throw new Error('not counted here')
      return { granted: true, grant, worst: ask.call.worst }
    }
    const res = await call(h, usual, { signal: ac.signal })
    expect(res.status).toBe(499)
    await Promise.all(h.waits)
    expect(paths(h)).toEqual([])
    expect(h.rpc.callsOf('releaseModelCall').map(c => c.args[2])).toEqual([expect.objectContaining({ cut: false, usage: expect.objectContaining({ micro: 0 }) })])
  })
})

describe('the bound logged when it didn\'t hold (failure 5)', () => {
  it('real input past the held input: egress_model_over_bound, the call still priced from its usage', async () => {
    const h = await oneCall()
    h.answer = async () => Response.json({ type: 'message', usage: { input_tokens: 9_000, cache_read_input_tokens: 1_000, output_tokens: 5 } })
    expect((await call(h)).status).toBe(200)
    await Promise.all(h.waits)
    const held = (h.rpc.callsOf('admitModel')[0]!.args[0] as ModelAdmitAsk & { call: { worst: { inputTokens: number } } }).call.worst.inputTokens
    expect(h.logs).toContainEqual({ event: 'egress_model_over_bound', route: 'model', bound: 'bytes', held_input: held, real_input: 10_000 })
    // Under the bound: nothing logged.
    const under = await oneCall()
    expect((await call(under)).status).toBe(200)
    await Promise.all(under.waits)
    expect(under.logs.filter(l => l.event === 'egress_model_over_bound')).toEqual([])
  })
})

describe('a cut on the loose byte bound (failure 7)', () => {
  const sse = { headers: { 'content-type': 'text/event-stream' } }
  const sonnet = CATALOG.find(m => m.apiId === SONNET)!.price!
  const releaseEnd = (h: Harness) => h.rpc.callsOf('releaseModelCall')[0]!.args[2] as ModelCallEnd
  const heldWorst = (h: Harness) => (h.rpc.callsOf('admitModel')[0]!.args[0] as ModelAdmitAsk & { call: { worst: { micro: number } } }).call.worst.micro

  it('a 450 KB stream stopped after message_start told 120k real input: booked on that input, not its byte bound', async () => {
    const h = await oneCall()
    const feed = sseFeed()
    h.answer = async () => new Response(feed.stream, sse)
    const ac = new AbortController()
    const res = await call(h, { ...sized(450), stream: true }, { signal: ac.signal })
    expect(asks(h)).toEqual(['bytes'])
    const reader = res.body!.getReader()
    feed.send({ type: 'message_start', message: { usage: { input_tokens: 120_000, output_tokens: 1 } } })
    feed.send({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'partial' } })
    await reader.read()
    ac.abort()
    await Promise.all(h.waits)
    const end = releaseEnd(h)
    // The counted worst case for the same request, had it been counted (ceil(120,000 × 1.1) + 1,000 input tokens).
    const counted = priceWorst(sonnet, { fast: false, geo: null }, { inputTokens: 133_000, rate: 'input', maxTokens: 32_000, searchUses: 0 })
    // The tally so far: 120,000 input and 1 output token.
    const tally = priceWorst(sonnet, { fast: false, geo: null }, { inputTokens: 120_000, rate: 'input', maxTokens: 1, searchUses: 0 })
    expect(end).toMatchObject({ cut: true, cutWorst: end.usage.micro })
    expect(end.usage.micro).toBeLessThanOrEqual(counted)
    expect(end.usage.micro).toBeGreaterThanOrEqual(tally)
    // Well under the loose worst case it was held on (about 450,000 input tokens).
    expect(end.usage.micro).toBeLessThan(heldWorst(h) / 2)
  })

  it('stopped before message_start: nothing better is known, booked at the loose worst case it held', async () => {
    const h = await oneCall()
    const feed = sseFeed()
    h.answer = async () => new Response(feed.stream, sse)
    const ac = new AbortController()
    await call(h, { ...sized(450), stream: true }, { signal: ac.signal })
    ac.abort()
    await Promise.all(h.waits)
    const end = releaseEnd(h)
    expect(end).not.toHaveProperty('cutWorst')
    expect(end).toMatchObject({ cut: true, usage: { micro: heldWorst(h) } })
  })

  it('a counted call cut after message_start: booked at its counted worst case, as before', async () => {
    const h = await oneCall()
    const grant = h.rpc.grants.values().next().value!
    h.rpc.admitModelAnswer = async ask => (ask.call.kind === 'counted' ? { granted: true, grant, worst: ask.call.worst } : { count: true, grant })
    const feed = sseFeed()
    h.answer = async c => (c.path === '/v1/messages/count_tokens' ? Response.json({ input_tokens: 10 }) : new Response(feed.stream, sse))
    const ac = new AbortController()
    const res = await call(h, { ...usual, stream: true }, { signal: ac.signal })
    const reader = res.body!.getReader()
    feed.send({ type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 1 } } })
    await reader.read()
    ac.abort()
    await Promise.all(h.waits)
    const held = (h.rpc.callsOf('admitModel')[1]!.args[0] as ModelAdmitAsk & { call: { worst: { micro: number } } }).call.worst.micro
    expect(releaseEnd(h)).not.toHaveProperty('cutWorst')
    expect(releaseEnd(h)).toMatchObject({ cut: true, usage: { micro: held } })
  })
})

describe('on the real gate and the ledger fake (failure 2)', () => {
  /** The egress over the harness's BrandAgent: its token, gate, lease and close, the money in cap mode. */
  async function wired(a: AgentHarness, cap: number, spent = 0): Promise<{ h: Harness; turnId: string }> {
    a.usage.capMicro = cap
    a.usage.spent = spent
    a.usage.ceilings = { [SONNET]: 14_680_000 }
    a.usage.unitMicro = 50_000
    const turnId = ok(await a.submit('c1', 'key-egress1')).turnId
    await settle()
    const h = await oneCall()
    h.rpc.admitModelAnswer = ask => admitModel(partsOf(a), { ...ask, tokenHash: hashOf(a, turnId) })
    h.rpc.renewModelCall = async (t, c, u) => a.core.renewModelCallHeld(t, c, u)
    h.rpc.releaseModelCall = async (t, c, end) => a.core.releaseModelCall(t, c, end)
    h.answer = async c => (c.path === '/v1/messages/count_tokens' ? Response.json({ input_tokens: 180_000 }) : Response.json({ type: 'message', usage: { input_tokens: 180_000, output_tokens: 5 } }))
    return { h, turnId }
  }

  it('a 700 KB request with ample room is sent: over INPUT_BOUND, so counted first, then held on the count', () => inAgent(async a => {
    const { h, turnId } = await wired(a, 100_000_000)
    const res = await call(h, sized(700))
    expect(res.status).toBe(200)
    await Promise.all(h.waits)
    expect(asks(h)).toEqual(['check', 'counted'])
    expect(paths(h)).toEqual(['/v1/messages/count_tokens', '/v1/messages'])
    expect(a.turn(turnId)).toMatchObject({ state: 'live', fenced: 0 })
  }))

  it('a 600 KB request (under INPUT_BOUND) and a 700 KB one that is mostly an image, with ample room: sent with no count', () => inAgent(async a => {
    const { h, turnId } = await wired(a, 100_000_000)
    expect((await call(h, sized(600))).status).toBe(200)
    const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: btoa('x'.repeat(520_000)) } }
    const pictured = { ...usual, messages: [{ role: 'user', content: [image, { type: 'text', text: 'what is this?' }] }] }
    expect(JSON.stringify(pictured).length).toBeGreaterThan(690_000)
    expect((await call(h, pictured)).status).toBe(200)
    await Promise.all(h.waits)
    expect(asks(h)).toEqual(['bytes', 'bytes'])
    expect(paths(h)).toEqual(['/v1/messages', '/v1/messages'])
    // Both held on the loose bound, closed from their usage.
    expect(a.sql.exec<{ state: string; loose: number }>('SELECT state, loose FROM model_calls WHERE turn_id = ? ORDER BY n', turnId).toArray())
      .toEqual([{ state: 'done', loose: 1 }, { state: 'done', loose: 1 }])
  }))

  it('near the cap: the loose bound is counted, then held on the count and sent, the turn lives', () => inAgent(async a => {
    // $10 cap, $8.50 spent: the room is $1.50, a quarter $0.375; the 600 KB byte bound is about $1.52 on Sonnet.
    const { h, turnId } = await wired(a, 10_000_000, 8_500_000)
    h.answer = async c => (c.path === '/v1/messages/count_tokens' ? Response.json({ input_tokens: 100_000 }) : Response.json({ type: 'message', usage: { input_tokens: 100_000, output_tokens: 5 } }))
    expect((await call(h, sized(600))).status).toBe(200)
    await Promise.all(h.waits)
    expect(asks(h)).toEqual(['bytes', 'counted'])
    expect(paths(h)).toEqual(['/v1/messages/count_tokens', '/v1/messages'])
    expect(a.turn(turnId)).toMatchObject({ state: 'live', fenced: 0 })
    expect(a.usage.spent + a.usage.monthReserved).toBeLessThanOrEqual(10_000_000)
  }))
})

describe('a call granted beside its extend (failure 8)', () => {
  /** The egress over the harness's BrandAgent, $10 cap, nothing spent, the ledger's extends held until `out()`. */
  async function riding(a: AgentHarness): Promise<{ h: Harness; turnId: string; out: () => void; renews: string[] }> {
    a.usage.capMicro = 10_000_000
    a.usage.ceilings = { [SONNET]: 14_680_000 }
    a.usage.unitMicro = 50_000
    const turnId = ok(await a.submit('c1', 'key-egress1')).turnId
    await settle()
    let out!: () => void
    const through = new Promise<void>(r => { out = r })
    const extend = a.usage.extend.bind(a.usage)
    a.usage.extend = async (...x) => { await through; return extend(...x) }
    const h = await oneCall()
    h.rpc.admitModelAnswer = ask => admitModel(partsOf(a), { ...ask, tokenHash: hashOf(a, turnId) })
    const renews: string[] = []
    h.rpc.renewModelCall = async (t, c, u) => { renews.push(c); return a.core.renewModelCallHeld(t, c, u) }
    h.rpc.releaseModelCall = async (t, c, end) => a.core.releaseModelCall(t, c, end)
    return { h, turnId, out, renews }
  }
  const callRow = (a: AgentHarness, turnId: string) =>
    a.sql.exec<{ state: string; micro: number | null; ride: string | null }>('SELECT state, micro, ride FROM model_calls WHERE turn_id = ?', turnId).one()

  it('the usual ask over the start hold: its request goes out before the ledger answers its extend, then it\'s held and runs whole', () => inAgent(async a => {
    const { h, turnId, out, renews } = await riding(a)
    const res = call(h)
    await settle()
    // Sent upstream while the extend is still out, with a renew beside it; no room read before it.
    expect(paths(h)).toEqual(['/v1/messages'])
    expect(renews).toHaveLength(1)
    expect(a.usage.calls.filter(c => c.method === 'extend' || c.method === 'headroom')).toEqual([])
    out()
    expect((await res).status).toBe(200)
    await Promise.all(h.waits)
    await settle()
    expect(a.usage.calls.filter(c => c.method === 'extend').length).toBe(1)
    expect(callRow(a, turnId)).toMatchObject({ state: 'done', ride: 'held' })
  }))

  it('the renew sent beside the request fails (the BrandAgent reset): the request is stopped at once and booked cut, never run unheld', async () => {
    const h = await oneCall()
    const grant = h.rpc.grants.values().next().value!
    h.rpc.admitModelAnswer = async ask => {
      if (ask.call.kind !== 'bytes') throw new Error('not counted here')
      return { granted: true, grant, worst: ask.call.worst, unheld: true }
    }
    h.rpc.renewModelCall = async () => { throw new Error('the BrandAgent reset') }
    h.answer = c => new Promise((_, reject) => c.signal.addEventListener('abort', () => reject(new Error('aborted'))))
    const res = call(h)
    await settle()
    expect(h.upstreamCalls[0]!.signal.aborted).toBe(true)
    expect((await res).status).toBe(504)
    await Promise.all(h.waits)
    expect(h.rpc.callsOf('releaseModelCall').map(c => c.args[2])).toEqual([expect.objectContaining({ cut: true })])
  })

  it('its extend refused while the request is out: the renew answers gone, the request is stopped, and the call is booked once, cut at its worst case', () => inAgent(async a => {
    const { h, turnId, out } = await riding(a)
    h.answer = c => new Promise((_, reject) => c.signal.addEventListener('abort', () => reject(new Error('aborted'))))
    const res = call(h)
    await settle()
    expect(paths(h)).toEqual(['/v1/messages'])
    const worst = (h.rpc.callsOf('admitModel')[0]!.args[0] as ModelAdmitAsk & { call: { worst: { micro: number } } }).call.worst.micro
    // Another turn spends the brand's room while the request is out.
    a.usage.spent = 9_800_000
    out()
    expect((await res).status).toBe(504)
    await Promise.all(h.waits)
    expect(h.upstreamCalls[0]!.signal.aborted).toBe(true)
    expect(callRow(a, turnId)).toEqual({ state: 'cut', micro: worst, ride: 'refused' })
    // The egress's own close found it closed: booked once, by the gate.
    const callId = (h.rpc.callsOf('admitModel')[0]!.args[0] as ModelAdmitAsk).callId
    expect(a.usage.closed.get(`${turnId} ${callId}`)).toBe(worst)
    expect(a.turn(turnId)).toMatchObject({ state: 'live', fenced: 0 })
  }))
})

describe('a turn that started on a former model id (failure 9)', () => {
  it.each([true, false])('finishes on it, admitted under its own id (one-call switch %s)', async admitOneCall => {
    const former = 'claude-sonnet-5-5'
    const h = await harness({ admitOneCall }, { ...GRANT, model: former })
    expect((await call(h, { ...usual, max_tokens: 1000, model: former })).status).toBe(200)
    await Promise.all(h.waits)
    expect(h.upstreamCalls.map(c => c.path)).toEqual([MSG.replace('/model', '')])
    const admitted = admitOneCall
      ? h.rpc.callsOf('admitModel').map(c => (c.args[0] as ModelAdmitAsk).model)
      : h.rpc.callsOf('admitModelCall').map(c => (c.args[2] as { model: string }).model)
    expect(admitted).toEqual([former])
  })
})
