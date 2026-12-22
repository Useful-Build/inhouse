// A call that failed or was refused marks its step in the chat's events (core-ingest.ts `recordToolOutcome`), so an open
// tab never says it was done. Ways it can fail: an error result marks nothing; a write refused inside a normal result
// marks nothing; a call that worked is marked.
import { describe, expect, it } from 'vitest'
import type { SendTurnResult } from '../../../shared/contract/runs.ts'
import type { RunEventBody } from '../../../shared/protocol/index.ts'
import type { Refusal } from './ports.ts'
import { ev, inAgent, settle } from '../../testing/brand-agent/core-harness.ts'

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
})
