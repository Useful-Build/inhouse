// A kept session process's turn (the runner's `SESSION_KEEP`) on the Worker's money path, over the real BrandAgent
// core and the ledger fake in cap mode (W4's rules, held to the real ledger by ledger-contract.test.ts). On a kept
// process the SDK's own budget covers a whole query of several turns (runner/src/session/keep.ts `KEEP_BUDGET_TURNS`,
// 5 per-turn ceilings), so on the runner a kept turn could run past its own ceiling. What holds each turn to its
// ceiling is the ledger: every turn has its own row and its own ceiling, and each model call is admitted against it.
// The runner can't tell the Worker a turn is kept, and needn't: the chat's next turn is a turn like any other here.
// Ways it could fail, written first:
//  1. the chat's second turn (the one a kept process serves) is admitted past its own per-turn ceiling;
//  2. it gets less than a fresh turn would (the first turn's spend counted against it), so keeping cuts a turn short.
import { describe, expect, it } from 'vitest'
import { harness as egressHarness, egressRequest, GRANT, NO_CAPTURE } from './testing/harness.ts'
import type { Harness as EgressHarness } from './testing/harness.ts'
import { handleEgress } from './index.ts'
import { fullAnswer, inAgent, settle } from '../testing/brand-agent/core-harness.ts'
import type { Harness } from '../testing/brand-agent/core-harness.ts'

/** Sonnet's per-turn ceiling here: $0.50. The runner's kept query would get 5 of them, $2.50, from the SDK. */
const CEILING = 500_000
const KEPT_QUERY_BUDGET = 5 * CEILING

async function turnOn(h: Harness, key: string): Promise<string> {
  const a = await h.submit('c1', key)
  if ('refused' in a) throw new Error(`refused ${JSON.stringify(a.refused)}`)
  await settle()
  expect(h.turn(a.turnId).state).toBe('live')
  return a.turnId
}

/** The egress with its BrandAgent calls answered by the core (the real gate, room and ledger queue). */
async function wired(h: Harness, turnId: string): Promise<EgressHarness> {
  const e = await egressHarness({}, { ...GRANT, turnId })
  e.rpc.admitModelCall = (t, c, w) => h.core.admitModelCall(t, c, w)
  e.rpc.renewModelCall = async (t, c, u) => h.core.renewModelCall(t, c, u)
  e.rpc.releaseModelCall = async (t, c, end) => h.core.releaseModelCall(t, c, end)
  e.rpc.modelRoom = (t, w) => h.core.modelRoom(t, w)
  return e
}

/** One model call as a CLI makes it: a short message, up to 10,000 tokens out, all of them used. */
const body = { model: 'claude-sonnet-5-5', max_tokens: 10_000, messages: [{ role: 'user', content: 'go on' }] }

/** Identical calls until the gate refuses one: how many went upstream, and the refusal. */
async function spendOut(h: Harness, turnId: string) {
  const e = await wired(h, turnId)
  e.answer = async c => (c.path === '/v1/messages/count_tokens'
    ? Response.json({ input_tokens: 10 })
    : Response.json({ type: 'message', role: 'assistant', content: [], stop_reason: 'max_tokens', usage: { input_tokens: 10, output_tokens: 10_000 } }))
  let refused: { status: number; text: string } | null = null
  for (let i = 0; i < 50 && refused === null; i++) {
    const res = await handleEgress(egressRequest('/model/v1/messages', { body }), e.deps, NO_CAPTURE)
    await Promise.all(e.waits)
    await settle()
    if (res.status !== 200) refused = { status: res.status, text: await res.text() }
    else await res.body?.cancel()
  }
  return { sent: e.upstreamCalls.filter(c => c.path === '/v1/messages').length, refused }
}

describe("a kept turn's money is held by the ledger, per turn", () => {
  it('the chat’s second turn gets exactly a fresh turn’s allowance: refused at its own ceiling, never the kept query’s budget', () => inAgent(async h => {
    h.usage.capMicro = 100_000_000
    h.usage.spent = 0
    h.usage.ceilings = { 'claude-sonnet-5-5': CEILING }
    h.usage.unitMicro = 50_000

    const first = await turnOn(h, 'key-k1')
    const one = await spendOut(h, first)
    h.push(first, ...fullAnswer('one', 2))
    await settle()
    const afterFirst = h.usage.spent
    // At its ceiling (each call is held on its worst case; the input's estimate can leave a few micro-dollars over).
    expect(afterFirst).toBeGreaterThan(CEILING - body.max_tokens * 10)

    // The kept process's next turn: on the runner its SDK budget still has KEPT_QUERY_BUDGET less the first turn's
    // spend left, far more than a ceiling.
    expect(KEPT_QUERY_BUDGET - afterFirst).toBeGreaterThan(3 * CEILING)
    const second = await turnOn(h, 'key-k2')
    const two = await spendOut(h, second)
    h.push(second, ...fullAnswer('two', 4))
    await settle()

    // Refused before the call went upstream, as any turn at its ceiling is, and no later than a fresh turn.
    expect(one.refused).not.toBeNull()
    expect(two.refused).toEqual(one.refused)
    expect(two.sent).toBe(one.sent)
    expect(two.sent).toBeGreaterThan(0)
    // The second turn booked what the first did: its own ceiling's worth, nowhere near the kept query's budget.
    expect(h.usage.spent - afterFirst).toBe(afterFirst)
  }))
})
