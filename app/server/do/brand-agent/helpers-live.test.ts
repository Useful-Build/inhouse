// The helpers a turn starts, as the chat's events tell them (core-ingest.ts `mapSdk` and `recordToolOutcome`), on the
// BrandAgent's real SQLite. Ways it can fail, written down first:
//  1. a helper's start doesn't follow its `Agent` step, or carries the agent's raw words (uncut, with control marks);
//  2. a helper's own step doesn't name its helper, or the main agent's step names one;
//  3. a helper's end isn't the `Agent` call's result (an error read as done), comes for another tool's result or a
//     helper's own call, or doesn't come after a restart (it is read from SQLite, not memory).
import { describe, expect, it } from 'vitest'
import type { SendTurnResult } from '../../../shared/contract/runs.ts'
import type { RunEventBody } from '../../../shared/protocol/index.ts'
import type { Refusal } from './ports.ts'
import { ev, fullAnswer, inAgent, settle } from '../../testing/brand-agent/core-harness.ts'

const ok = (r: SendTurnResult | Refusal): SendTurnResult => {
  if ('refused' in r) throw new Error(`refused ${JSON.stringify(r.refused)}`)
  return r
}
const assistant = (parent: string | null, ...content: Record<string, unknown>[]): RunEventBody =>
  ({ type: 'sdk', truncated: false, message: { type: 'assistant', parent_tool_use_id: parent, message: { content } } })
const results = (parent: string | null, ...blocks: Record<string, unknown>[]): RunEventBody =>
  ({ type: 'sdk', truncated: false, message: { type: 'user', parent_tool_use_id: parent, message: { content: blocks.map(b => ({ type: 'tool_result', ...b })) } } })
const agentCall = (id: string, description: string, type: string) => ({ type: 'tool_use', id, name: 'Agent', input: { description, subagent_type: type, prompt: 'Do the work.' } })

describe('helpers in the chat events', () => {
  it('starts each helper after its Agent step, names its steps and ends it by the call\'s result', () => inAgent(async h => {
    const a = ok(await h.submit('c-help', 'key-help01'))
    await settle()
    h.push(a.turnId,
      ev.started(),
      assistant(null,
        agentCall('toolu_A', 'Read refund reasons', 'researcher'),
        agentCall('toolu_B', 'Compare\u202e last\n4 weeks', 'analyst'),
      ),
      assistant('toolu_A', { type: 'tool_use', id: 'toolu_a1', name: 'mcp__inhouse__history_search', input: {} }),
      assistant('toolu_B', { type: 'tool_use', id: 'toolu_b1', name: 'Read', input: {} }),
      results('toolu_A', { tool_use_id: 'toolu_a1', content: 'found' }),
      results(null, { tool_use_id: 'toolu_A', content: 'Refunds are mostly sizing.' }),
      results(null, { tool_use_id: 'toolu_B', is_error: true, content: 'Ran out of steps.' }),
    )
    await settle()
    const T = a.turnId
    const shown = h.events(a.runId).filter(e => e.type === 'step' || e.type.startsWith('helper.')).map(({ seq: _, ...e }) => e)
    expect(shown).toEqual([
      { type: 'step', turnId: T, stepId: `${T}.s0`, label: 'Asking a helper', tool: 'Agent' },
      { type: 'helper.started', turnId: T, helperId: 'toolu_A', name: 'Read refund reasons', work: 'reading' },
      { type: 'step', turnId: T, stepId: `${T}.s1`, label: 'Asking a helper', tool: 'Agent' },
      { type: 'helper.started', turnId: T, helperId: 'toolu_B', name: 'Compare last 4 weeks', work: 'files' },
      { type: 'step', turnId: T, stepId: `${T}.s2`, label: 'Searching past tasks', tool: 'mcp__inhouse__history_search', helper: 'toolu_A' },
      { type: 'step', turnId: T, stepId: `${T}.s3`, label: 'Reading a file', tool: 'Read', helper: 'toolu_B' },
      // The helper's own call answered: no end. Its Agent call answered: its end.
      { type: 'helper.ended', turnId: T, helperId: 'toolu_A', outcome: 'done' },
      { type: 'helper.ended', turnId: T, helperId: 'toolu_B', outcome: 'failed' },
    ])
  }))

  it('ends a helper whose result comes after a restart, and no other tool\'s result ends anything', () => inAgent(async h => {
    const a = ok(await h.submit('c-help2', 'key-help02'))
    await settle()
    h.push(a.turnId, ev.started(), assistant(null, agentCall('toolu_C', 'Pull Klaviyo flows', 'researcher'), { type: 'tool_use', id: 'toolu_R', name: 'Read', input: {} }))
    await settle()
    const h2 = h.restart()
    // A truncated message keeps each result's id and error flag: enough to end the helper.
    h2.push(a.turnId,
      results(null, { tool_use_id: 'toolu_R', is_error: true, content: 'no such file' }),
      { type: 'sdk', truncated: true, message: { type: 'user', toolResults: [{ id: 'toolu_C', isError: false }] } },
      ...fullAnswer('done', 2).slice(1),
    )
    await settle()
    const ends = h2.events(a.runId).filter(e => e.type === 'helper.ended').map(({ seq: _, ...e }) => e)
    expect(ends).toEqual([{ type: 'helper.ended', turnId: a.turnId, helperId: 'toolu_C', outcome: 'done' }])
  }))
})
