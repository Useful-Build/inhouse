// A call that may run web search, near the brand's monthly cap, on the real gate and the ledger fake in cap mode, on
// both model routes (the one check, `ADMIT_ONE_CALL`, and the checks before it). Ways it can go wrong, written down first:
//  1. its hold is an estimate under what its searches bill, so a call that fit goes out and the month settles past the
//     cap (at $9.60 of $10, a search held at $0.40 billing $0.408);
//  2. it rides on the loose byte bound (granted beside its extend), so it runs unheld while the ledger decides;
//  3. it is refused while its bounded worst case fits, or sent while it doesn't;
//  4. it asks for more searches than the hold covers.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { handleEgress } from './index.ts'
import { egressRequest, GRANT, harness, NO_CAPTURE } from './testing/harness.ts'
import type { Harness as EgressHarness } from './testing/harness.ts'
import { admitModel } from '../do/brand-agent/admit-model.ts'
import type { ModelAdmitAsk, ModelCallWorst } from '../do/brand-agent/ports.ts'
import { CATALOG } from '../model/catalog.ts'
import type { Price } from '../model/catalog.ts'
import { priceWorst } from '../model/pricing.ts'
import { inspectRequest, MAX_SEARCH_USES, SEARCH_INPUT_ALLOWANCE } from '../model/request.ts'
import type { Inspected } from '../model/request.ts'
import { hashOf, partsOf } from '../testing/brand-agent/admit-parts.ts'
import { ev, inAgent, MEMBER, settle } from '../testing/brand-agent/core-harness.ts'
import type { Harness as AgentHarness } from '../testing/brand-agent/core-harness.ts'
import { runs } from '../../shared/testing/prop-runs.ts'

const SONNET = 'claude-sonnet-5-5'
const SONNET_PRICE = CATALOG.find(m => m.apiId === SONNET)!.price as Price
const CAP = 10_000_000
const ROUTES = ['one-call', 'checks'] as const
type Route = (typeof ROUTES)[number]

/** A live Sonnet turn with web search on, `spent` already booked this month; null when the cap can't take its start hold. */
async function searchTurn(a: AgentHarness, spent: number, unitMicro: number): Promise<string | null> {
  a.usage.capMicro = CAP
  a.usage.spent = spent
  a.usage.ceilings = { [SONNET]: 14_680_000 }
  a.usage.unitMicro = unitMicro
  const r = await a.core.submitTurn({
    chatId: 'c1', by: { kind: 'person', memberId: MEMBER }, model: SONNET, pickerId: 'sonnet', effort: 'medium', sideModel: 'claude-haiku-5-5',
    maxTurns: 25, webFetchDomains: null, webSearch: true,
    input: { clientTurnKey: 'key-search1', text: 'look it up', priority: 'next', model: 'sonnet', attachments: [] },
  })
  if ('refused' in r) return null
  await settle()
  // Refused at its start instead (the reserve answered cap_reached): it never runs, so it has no token to call with.
  return a.turn(r.turnId).state === 'live' ? r.turnId : null
}

/** The egress on `route`, its BrandAgent calls answered by the harness's core (the real gate, room and ledger queue). */
async function egressOver(a: AgentHarness, turnId: string, route: Route): Promise<EgressHarness> {
  if (route === 'one-call') {
    const e = await harness({ admitOneCall: true })
    e.rpc.admitModelAnswer = ask => admitModel(partsOf(a), { ...ask, tokenHash: hashOf(a, turnId) })
    e.rpc.renewModelCall = async (t, c, u) => a.core.renewModelCallHeld(t, c, u)
    e.rpc.releaseModelCall = async (t, c, end) => a.core.releaseModelCall(t, c, end)
    return e
  }
  const e = await harness({}, { ...GRANT, turnId })
  e.settings['t:websearch'] = true
  e.rpc.admitAnswer = (t, c, w) => a.core.admitModelCall(t, c, w)
  e.rpc.renewModelCall = async (t, c, u) => a.core.renewModelCall(t, c, u)
  e.rpc.releaseModelCall = async (t, c, end) => a.core.releaseModelCall(t, c, end)
  e.rpc.modelRoomAnswer = (t, w) => a.core.modelRoom(t, w)
  return e
}

/** The worst cases the gate was asked to hold, in order (the one check's `check` asks carry none). */
function heldWorsts(e: EgressHarness, route: Route): ModelCallWorst[] {
  if (route === 'checks') return e.rpc.callsOf('admitModelCall').map(c => c.args[2] as ModelCallWorst)
  return e.rpc.callsOf('admitModel').flatMap(c => {
    const call = (c.args[0] as ModelAdmitAsk).call
    return call.kind === 'check' ? [] : [call.worst]
  })
}

/** What one request asks, and what the model then does with it (its searches each bring `results[i]` tokens). */
interface Ask { promptTokens: number; maxTokens: number; maxUses: number | undefined; results: number[]; outputTokens: number }

/**
 * Sends one search request through the egress and ends the turn. The body's text is as many bytes as the prompt has
 * tokens, so its byte bound is a true bound; the upstream's count is the prompt, and its answer runs as many searches as
 * the sent `max_uses` lets it, each adding its results to the input.
 */
async function searchOnce(a: AgentHarness, e: EgressHarness, turnId: string, ask: Ask, o: { countRefused?: boolean } = {}): Promise<Response> {
  e.answer = async c => {
    if (c.path === '/v1/messages/count_tokens') {
      return o.countRefused === true
        ? Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'no' } }, { status: 400 })
        : Response.json({ input_tokens: ask.promptTokens })
    }
    const sent = JSON.parse(c.body) as { max_tokens: number; tools: { max_uses: number }[] }
    const results = ask.results.slice(0, sent.tools[0]!.max_uses)
    const usage = {
      input_tokens: ask.promptTokens + results.reduce((s, r) => s + r, 0), output_tokens: Math.min(ask.outputTokens, sent.max_tokens),
      server_tool_use: { web_search_requests: results.length },
    }
    return Response.json({ type: 'message', role: 'assistant', content: [], stop_reason: 'end_turn', usage })
  }
  const tool = { type: 'web_search_20250305', name: 'web_search', ...(ask.maxUses === undefined ? {} : { max_uses: ask.maxUses }) }
  const body = { model: SONNET, max_tokens: ask.maxTokens, messages: [{ role: 'user', content: 'x'.repeat(ask.promptTokens) }], tools: [tool] }
  const res = await handleEgress(egressRequest('/model/v1/messages', { body }), e.deps, NO_CAPTURE)
  await Promise.all(e.waits)
  await settle()
  a.push(turnId, ev.started(), ev.finished('error_during_execution'), ev.released(null))
  await settle()
  return res
}

const sentCalls = (e: EgressHarness) => e.upstreamCalls.filter(c => c.path === '/v1/messages')

describe('at $9.60 of a $10 cap (failure 1)', () => {
  // Sonnet 5.5, a 9,000-token prompt, one search: I = ceil(9,000 × 1.1) + 1,000 + 25,000 = 35,900 × $2 per MTok
  // ($0.0718) + 32,000 × $10 per MTok ($0.32) + $0.01 a search = $0.4018, over the $0.40 left. Held at the earlier
  // 10,000-token estimate it was $0.3718 and went out; its search then brought 30,000 tokens (39,000 input), billing
  // $0.078 + $0.32 + $0.01 = $0.408, and the month ended at $10.008.
  it.each(ROUTES)('a search call quoted over the room is refused cap_reached before it runs (%s)', route => inAgent(async a => {
    const turnId = (await searchTurn(a, 9_600_000, 50_000))!
    const e = await egressOver(a, turnId, route)
    const res = await searchOnce(a, e, turnId, { promptTokens: 9_000, maxTokens: 32_000, maxUses: 1, results: [30_000], outputTokens: 32_000 })
    expect(res.status).toBe(400)
    expect(sentCalls(e)).toEqual([])
    expect(heldWorsts(e, route).at(-1)!.micro).toBe(401_800)
    expect(a.turn(turnId)).toMatchObject({ failure: 'cap_reached' })
    expect(a.usage.spent + a.usage.monthReserved).toBeLessThanOrEqual(CAP)
  }))
})

describe('the one check never holds a search call on its byte bound (failure 2)', () => {
  it('a small search ask with ample room is counted first, then held on the count', () => inAgent(async a => {
    const turnId = (await searchTurn(a, 0, 50_000))!
    const e = await egressOver(a, turnId, 'one-call')
    const res = await searchOnce(a, e, turnId, { promptTokens: 200, maxTokens: 1_000, maxUses: undefined, results: [1_000], outputTokens: 100 })
    expect(res.status).toBe(200)
    expect(e.rpc.callsOf('admitModel').map(c => (c.args[0] as ModelAdmitAsk).call.kind)).toEqual(['check', 'counted'])
    expect(e.upstreamCalls.map(c => c.path)).toEqual(['/v1/messages/count_tokens', '/v1/messages'])
    expect(a.sql.exec<{ loose: number; ride: string | null }>('SELECT loose, ride FROM model_calls WHERE turn_id = ?', turnId).toArray()).toEqual([{ loose: 0, ride: null }])
  }))

  it('a count the model service refuses (a 4xx): the byte bound is held firm, never loose, and the call goes out', () => inAgent(async a => {
    const turnId = (await searchTurn(a, 0, 50_000))!
    const e = await egressOver(a, turnId, 'one-call')
    const ask: Ask = { promptTokens: 200, maxTokens: 1_000, maxUses: undefined, results: [1_000], outputTokens: 100 }
    const res = await searchOnce(a, e, turnId, ask, { countRefused: true })
    expect(res.status).toBe(200)
    expect(e.upstreamCalls.map(c => c.path)).toEqual(['/v1/messages/count_tokens', '/v1/messages'])
    const asked = e.rpc.callsOf('admitModel').map(c => (c.args[0] as ModelAdmitAsk).call)
    expect(asked.map(c => c.kind)).toEqual(['check', 'counted'])
    const sent = JSON.parse(sentCalls(e)[0]!.body) as Record<string, unknown>
    const { byteBound } = inspectRequest(sent, SONNET_PRICE) as Inspected
    expect(asked[1]).toMatchObject({ kind: 'counted', clamp: null, worst: { inputTokens: byteBound + SEARCH_INPUT_ALLOWANCE, maxTokens: 1_000 } })
    expect(a.sql.exec<{ loose: number; ride: string | null }>('SELECT loose, ride FROM model_calls WHERE turn_id = ?', turnId).toArray()).toEqual([{ loose: 0, ride: null }])
  }))

  it('a count the model service refuses near the cap: the firm byte bound is refused cap_reached, nothing sent', () => inAgent(async a => {
    const turnId = (await searchTurn(a, 9_700_000, 50_000))!
    const e = await egressOver(a, turnId, 'one-call')
    const res = await searchOnce(a, e, turnId, { promptTokens: 200, maxTokens: 32_000, maxUses: 1, results: [1_000], outputTokens: 100 }, { countRefused: true })
    expect(res.status).toBe(400)
    expect(sentCalls(e)).toEqual([])
    expect(a.turn(turnId)).toMatchObject({ failure: 'cap_reached' })
    expect(a.usage.spent + a.usage.monthReserved).toBeLessThanOrEqual(CAP)
  }))
})

// Any month so far, any search ask, any results within the allowance, on either route: the call is sent only when the
// hold covering its bounded worst case fits under the cap, it is refused (never sent) otherwise, and the month never
// settles past the cap. The ledger's extend unit is 1 micro-USD here, so "fits" is exact.
const askArb: fc.Arbitrary<Ask> = fc.record({
  promptTokens: fc.integer({ min: 50, max: 120_000 }),
  maxTokens: fc.integer({ min: 1, max: 40_000 }),
  maxUses: fc.option(fc.integer({ min: 1, max: 8 }), { nil: undefined }),
  results: fc.array(fc.integer({ min: 0, max: SEARCH_INPUT_ALLOWANCE }), { maxLength: 8 }),
  outputTokens: fc.integer({ min: 0, max: 40_000 }),
})

// Half the months are within $1 of the cap, where a search is as likely refused as sent.
const spentArb = fc.oneof(fc.integer({ min: 0, max: CAP }), fc.integer({ min: CAP - 1_000_000, max: CAP }))

test.prop([fc.constantFrom(...ROUTES), spentArb, askArb], { numRuns: runs('default') })(
  'a call that may search is sent only when its bounded worst case fits under the cap, never loose, and the month never settles past it (failures 1 to 4)',
  (route, spent, ask) => inAgent(async a => {
    const turnId = await searchTurn(a, spent, 1)
    // A cap that can't take the start hold refuses the turn: nothing is asked.
    if (turnId === null) return
    const e = await egressOver(a, turnId, route)
    const res = await searchOnce(a, e, turnId, ask)
    const held = heldWorsts(e, route).at(-1)!
    const room = CAP - spent
    const sent = sentCalls(e)
    if (sent.length === 0) {
      expect(res.status).toBe(400)
      expect(held.micro).toBeGreaterThan(room)
      expect(a.turn(turnId)).toMatchObject({ failure: 'cap_reached' })
    } else {
      expect(res.status).toBe(200)
      expect(held.micro).toBeLessThanOrEqual(room)
      const body = JSON.parse(sent[0]!.body) as { max_tokens: number; tools: { max_uses: number }[] }
      const uses = body.tools[0]!.max_uses
      expect(uses).toBeLessThanOrEqual(MAX_SEARCH_USES)
      // The hold covers the bounded worst case: the prompt, every search the call may make at its allowance, the
      // output it may write, and the search fees.
      const bounded = priceWorst(SONNET_PRICE, { fast: false, geo: null }, { inputTokens: ask.promptTokens + uses * SEARCH_INPUT_ALLOWANCE, rate: 'input', maxTokens: body.max_tokens, searchUses: uses })
      expect(held.micro).toBeGreaterThanOrEqual(bounded)
    }
    // Never held on the loose byte bound, where it could ride unheld while the ledger decides.
    expect(a.sql.exec<{ loose: number }>('SELECT loose FROM model_calls WHERE turn_id = ?', turnId).toArray().every(r => r.loose === 0)).toBe(true)
    expect(a.usage.spent).toBeLessThanOrEqual(CAP)
    expect(a.usage.spent + a.usage.monthReserved).toBeLessThanOrEqual(CAP)
  }),
)
