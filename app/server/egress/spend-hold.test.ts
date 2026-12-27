// The egress's model route over the real BrandAgent core and the ledger fake in cap mode (W4's rules, $0.05
// extend unit), so a call goes from its worst case through admission, the upstream answer and the turn's settlement.
// House's $10 cap with $9.70 spent: the room a lone call may hold is $0.30. Ways it can fail, written down first:
//  1. a call that can run web search is clamped to the room: its search results can bill more input than the 10,000-token
//     allowance, so the month books past the cap (the search allowance is an estimate, not a ceiling);
//  2. a clamp lets a call through whose hold is under what settlement books;
//  3. a turn rate limited over and over books a worst case for each try.
import { describe, expect, it } from 'vitest'
import { egressRequest, NO_CAPTURE } from './testing/harness.ts'
import { handleEgress } from './index.ts'
import { ev, inAgent, MEMBER, settle } from '../testing/brand-agent/core-harness.ts'
import type { Harness } from '../testing/brand-agent/core-harness.ts'
import { wired } from '../testing/brand-agent/egress-core.ts'

const CAP = 10_000_000

async function tightTurn(h: Harness): Promise<string> {
  h.usage.capMicro = CAP
  h.usage.spent = 9_700_000
  h.usage.ceilings = { 'claude-sonnet-5-6': 14_680_000 }
  h.usage.unitMicro = 50_000
  const a = await h.submit('c1', 'key-s45')
  if ('refused' in a) throw new Error(`refused ${JSON.stringify(a.refused)}`)
  await settle()
  expect(h.turn(a.turnId).state).toBe('live')
  return a.turnId
}

describe('a turn the gateway rate limits over and over (failure 3)', () => {
  // Three real calls of 1,000 input and 100 output tokens on Sonnet 5.6 ($2 / $10 per MTok): 3,000 micro-USD each.
  it('costs its three real calls: the 11 tries refused after them book nothing, and the trace says they were refused', () => inAgent(async h => {
    const t = await tightTurn(h)
    const e = await wired(h, t)
    let n = 0
    e.answer = async () => (++n <= 3
      ? Response.json({ type: 'message', role: 'assistant', content: [], stop_reason: 'tool_use', usage: { input_tokens: 1_000, output_tokens: 100 } })
      : Response.json({ success: false, result: [], messages: [], error: [{ code: 2003, message: 'Rate limited' }] }, { status: 429 }))
    const statuses: number[] = []
    for (let i = 0; i < 14; i++) {
      const body = { model: 'claude-sonnet-5-6', max_tokens: 1_000, messages: [{ role: 'user', content: 'hi' }] }
      statuses.push((await handleEgress(egressRequest('/model/v1/messages', { body }), e.deps, NO_CAPTURE)).status)
      await Promise.all(e.waits)
    }
    await settle()
    h.push(t, ev.started(), ev.finished('error_during_execution'), ev.released(null))
    await settle()
    expect(statuses).toEqual([200, 200, 200, ...Array<number>(11).fill(429)])
    expect(h.usage.spent).toBe(9_700_000 + 3 * 3_000)
    expect(h.usage.monthReserved).toBe(0)
    const models = h.core.readTrace(t, { owner: MEMBER })!.steps.filter(s => s.kind === 'model')
    expect(models.map(s => s.detail)).toEqual([
      ...Array<string>(3).fill('1000 in · 100 out'), ...Array<string>(11).fill('claude-sonnet-5-6 · refused by the model service'),
    ])
  }))
})
