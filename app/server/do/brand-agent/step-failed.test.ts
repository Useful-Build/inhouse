// A call that failed or was refused marks its step in the chat's events (core-ingest.ts `recordToolOutcome`), so an open
// tab never says it was done. Ways it can fail: an error result marks nothing; a write refused inside a normal result
// marks nothing; a call that worked is marked; the result of a question answered later marks the resumed turn, or nothing.
// A change that went out marks its step too (`step.ran`), and one still waiting for an OK never does.
import { describe, expect, it } from 'vitest'
import type { SendTurnResult } from '../../../shared/contract/runs.ts'
import type { RunEventBody } from '../../../shared/protocol/index.ts'
import type { Refusal } from './ports.ts'
import { MEMBER, d1Chat, ev, inAgent, settle } from '../../testing/brand-agent/core-harness.ts'

const ok = (r: SendTurnResult | Refusal): SendTurnResult => {
  if ('refused' in r) throw new Error(`refused ${JSON.stringify(r.refused)}`)
  return r
}
const calls = (...uses: [string, string][]): RunEventBody =>
  ({ type: 'sdk', truncated: false, message: { type: 'assistant', parent_tool_use_id: null, message: { content: uses.map(([id, name]) => ({ type: 'tool_use', id, name, input: {} })) } } })
const results = (...blocks: Record<string, unknown>[]): RunEventBody =>
  ({ type: 'sdk', truncated: false, message: { type: 'user', parent_tool_use_id: null, message: { content: blocks.map(b => ({ type: 'tool_result', ...b })) } } })

describe('step.failed', () => {
  it('follows an error and a refused write, never a call that worked', () => inAgent(async h => {
    const a = ok(await h.submit('c-fail', 'key-fail01'))
    await settle()
    h.push(a.turnId,
      ev.started(),
      calls(['toolu_1', 'Read'], ['toolu_2', 'mcp__actions__notify'], ['toolu_3', 'Read']),
      results(
        { tool_use_id: 'toolu_1', is_error: true, content: 'no such file' },
        { tool_use_id: 'toolu_2', content: JSON.stringify({ approval_id: 'ac_1', status: 'failed', message: 'Not sent.' }) },
        { tool_use_id: 'toolu_3', content: 'ok' },
      ),
    )
    await settle()
    const T = a.turnId
    expect(h.events(a.runId).filter(e => e.type === 'step.failed').map(({ seq: _, ...e }) => e)).toEqual([
      { type: 'step.failed', turnId: T, stepId: `${T}.s0` },
      { type: 'step.failed', turnId: T, stepId: `${T}.s1` },
    ])
  }))
  it('names the parked turn\'s step when its answer comes back in the resumed turn', () => inAgent(async h => {
    await d1Chat('c-park', MEMBER)
    const a = ok(await h.submit('c-park', 'key-park01'))
    await settle()
    h.push(a.turnId, ev.started(), calls(['tu_9', 'mcp__inhouse__question_ask']), ev.deferred(), ev.checkpoint(2, 'u2', 1), ev.success(), ev.released({ mainEntries: 2, lastUuid: 'u2', lastUuidIndex: 1 }))
    await settle()
    const back = ok(await h.core.resumeDeferred('c-park', 'allow', `q_${a.turnId.slice(2)}`))
    await settle()
    h.push(back.turnId, ev.started(), results({ tool_use_id: 'tu_9', is_error: true, content: 'The person said no' }))
    await settle()
    expect(h.events(back.runId).filter(e => e.type === 'step.failed').map(({ seq: _, ...e }) => e)).toEqual([
      { type: 'step.failed', turnId: a.turnId, stepId: `${a.turnId}.s0` },
    ])
  }))
})

describe('step.ran', () => {
  it('follows a change that went out, live and in the saved trace, never one still waiting', () => inAgent(async h => {
    const a = ok(await h.submit('c-ran', 'key-ran001'))
    await settle()
    const state = (status: string) => JSON.stringify({ approval_id: 'ac_1', status, message: 'x' })
    h.push(a.turnId,
      ev.started(),
      calls(['toolu_1', 'mcp__actions__shopify_order_tag_add'], ['toolu_2', 'mcp__actions__shopify_order_tag_add']),
      results({ tool_use_id: 'toolu_1', content: state('sent') }, { tool_use_id: 'toolu_2', content: state('waiting') }),
    )
    await settle()
    expect(h.events(a.runId).filter(e => e.type === 'step.ran').map(({ seq: _, ...e }) => e)).toEqual([{ type: 'step.ran', turnId: a.turnId, stepId: `${a.turnId}.s0` }])
    expect(h.core.readTrace(a.turnId, { owner: MEMBER })!.steps.filter(s => s.kind === 'tool').map(s => [s.outcome, s.ran])).toEqual([['ok', true], ['ok', undefined]])
  }))
})
