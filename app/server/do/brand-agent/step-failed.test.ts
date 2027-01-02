// A call that failed or was refused marks its step in the chat's events (core-ingest.ts `recordToolOutcome`), so an open
// tab never says it was done. Ways it can fail: an error result marks nothing; a write refused inside a normal result
// marks nothing; a call that worked is marked; the result of a question answered later marks the resumed turn, or nothing.
// A change that went out marks its step too (`step.ran`), and one still waiting for an OK never does.
// Every answered call of the main agent ends its step (`step.ended`), stored, so a tab that joins mid-answer reads it too.
// Ways that can fail: a call still running is ended; a failed one, or a write's cut result, is not; a helper's call is.
import { describe, expect, it } from 'vitest'
import { ChatEventSchema } from '../../../shared/contract/runs.ts'
import type { RunEventBody } from '../../../shared/protocol/index.ts'
import { MEMBER, MIN, T0, d1Chat, ev, inAgent, settle, ok } from '../../testing/brand-agent/core-harness.ts'
import type { Harness } from '../../testing/brand-agent/core-harness.ts'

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

describe('step.ended', () => {
  const ended = (events: ReturnType<Harness['events']>) => events.filter(e => e.type === 'step.ended').map(e => e.stepId)
  it('follows every answered call, and a tab that joins mid-answer gets it in the replay', () => inAgent(async h => {
    const a = ok(await h.submit('c-end', 'key-end001'))
    await settle()
    h.push(a.turnId,
      ev.started(),
      calls(['toolu_1', 'Read'], ['toolu_2', 'Read'], ['toolu_3', 'mcp__actions__notify'], ['toolu_4', 'Read']),
      results({ tool_use_id: 'toolu_1', content: 'ok' }, { tool_use_id: 'toolu_2', is_error: true, content: 'no such file' }),
      { type: 'sdk', truncated: true, message: { type: 'user', toolResults: [{ id: 'toolu_3', isError: false }] } },
    )
    await settle()
    const over = [0, 1, 2].map(n => `${a.turnId}.s${n}`)
    expect(ended(h.events(a.runId))).toEqual(over)
    const { ws } = h.connect({ kind: 'person', memberId: MEMBER, role: 'member', expMs: T0 + 60 * MIN }, '2')
    await h.say(ws!, { type: 'attach', runId: a.runId, fromSeq: 0 })
    const replayed = ws!.out.flatMap(m => (m.type === 'frame' ? [ChatEventSchema.parse(m.frame.event)] : []))
    expect(replayed.flatMap(e => (e.type === 'step.ended' ? [e.stepId] : []))).toEqual(over)
  }))
  it("says nothing of a helper's own call: the helper's end does", () => inAgent(async h => {
    const a = ok(await h.submit('c-endh', 'key-endh01'))
    await settle()
    const helpers = (b: RunEventBody): RunEventBody => (b.type === 'sdk' ? { ...b, message: { ...b.message, parent_tool_use_id: 'toolu_A' } } : b)
    h.push(a.turnId, ev.started(), calls(['toolu_A', 'Agent']), helpers(calls(['toolu_1', 'Read'])), helpers(results({ tool_use_id: 'toolu_1', content: 'ok' })))
    await settle()
    expect(ended(h.events(a.runId))).toEqual([])
    h.push(a.turnId, results({ tool_use_id: 'toolu_A', content: 'Found it.' }))
    await settle()
    expect(ended(h.events(a.runId))).toEqual([`${a.turnId}.s0`])
  }))
})
