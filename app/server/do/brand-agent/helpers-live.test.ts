// The helpers a turn starts, as the chat's events tell them (core-ingest.ts `mapSdk` and `recordToolOutcome`), on the
// BrandAgent's real SQLite. Ways it can fail, written down first:
//  1. a helper's start doesn't follow its `Agent` step, or carries the agent's raw words (uncut, with control marks);
//  2. a helper's own step doesn't name its helper, or the main agent's step names one;
//  3. a helper's end isn't the `Agent` call's result (an error read as done), comes for another tool's result or a
//     helper's own call, or doesn't come after a restart (it is read from SQLite, not memory);
//  4. a reopened task's trace loses a helper's name, kind or end, so the chat can't draw its rows.
import { describe, expect, it } from 'vitest'
import type { RunEventBody } from '../../../shared/protocol/index.ts'
import { stepsSummaryOf } from '../../../shared/steps-summary.ts'
import { MEMBER, SEC, T0, ev, fullAnswer, inAgent, settle, ok } from '../../testing/brand-agent/core-harness.ts'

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
      { type: 'step', turnId: T, stepId: `${T}.s0`, label: 'Bringing in helpers', tool: 'Agent' },
      { type: 'helper.started', turnId: T, helperId: 'toolu_A', name: 'Read refund reasons', work: 'reading' },
      { type: 'step', turnId: T, stepId: `${T}.s1`, label: 'Bringing in helpers', tool: 'Agent' },
      { type: 'helper.started', turnId: T, helperId: 'toolu_B', name: 'Compare last 4 weeks', work: 'files' },
      { type: 'step', turnId: T, stepId: `${T}.s2`, label: 'Looking at past tasks', tool: 'mcp__inhouse__history_search', helper: 'toolu_A' },
      { type: 'helper.progress', turnId: T, helperId: 'toolu_A', steps: 1 },
      { type: 'step', turnId: T, stepId: `${T}.s3`, label: 'Reading a file', tool: 'Read', helper: 'toolu_B' },
      { type: 'helper.progress', turnId: T, helperId: 'toolu_B', steps: 1 },
      // The helper's own call answered: no end. Its Agent call answered: its end (done with finding, failed with reason, both with steps).
      { type: 'helper.ended', turnId: T, helperId: 'toolu_A', outcome: 'done', summary: 'Refunds are mostly sizing.', steps: 1 },
      { type: 'helper.ended', turnId: T, helperId: 'toolu_B', outcome: 'failed', steps: 1, reason: 'Ran out of steps.' },
    ])
  }))

  it('a connected tool that only reads and asks first is a read in its step and its trace; any other call keeps its words', () => inAgent(async h => {
    const a = ok(await h.submit('c-reads', 'key-reads1'))
    await settle()
    const calls = ['mcp__actions__notion_notion_fetch', 'mcp__actions__notion_notion_move_pages', 'Read']
    h.push(a.turnId, ev.started(), assistant(null, ...calls.map((name, i) => ({ type: 'tool_use', id: `toolu_${i}`, name, input: {} }))))
    await settle()
    const want = ['Asking to read in one of your tools', 'Using one of your tools', 'Reading a file']
    expect(h.events(a.runId).flatMap(e => (e.type === 'step' ? [e.label] : []))).toEqual(want)
    expect(h.core.readTrace(a.turnId, { owner: MEMBER })!.steps.filter(s => s.kind === 'tool').map(s => s.label)).toEqual(want)
  }, { asksToRead: tool => tool === 'mcp__actions__notion_notion_fetch' || tool === 'Read' }))

  it('a call that only asks a connected tool what it takes says that, never that it asked to read or got a change ready', () => inAgent(async h => {
    const a = ok(await h.submit('c-inputs', 'key-input1'))
    await settle()
    const calls: [string, Record<string, unknown>][] = [
      ['mcp__actions__notion_notion_fetch', { input_schema: true }], ['mcp__actions__notion_notion_move_pages', { input_schema: true }],
      ['mcp__actions__notion_notion_fetch', { input_schema: true, id: 'x' }], ['mcp__actions__shopify_order_tag_add', { input_schema: true }],
    ]
    h.push(a.turnId, ev.started(), assistant(null, ...calls.map(([name, input], i) => ({ type: 'tool_use', id: `toolu_${i}`, name, input }))))
    await settle()
    const want = ["Looking up a tool's inputs", "Looking up a tool's inputs", 'Asking to read in one of your tools', 'Getting a change ready in Shopify']
    expect(h.events(a.runId).flatMap(e => (e.type === 'step' ? [e.label] : []))).toEqual(want)
    expect(h.core.readTrace(a.turnId, { owner: MEMBER })!.steps.filter(s => s.kind === 'tool').map(s => s.label)).toEqual(want)
  }, { asksToRead: tool => tool === 'mcp__actions__notion_notion_fetch' }))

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

  it('keeps each helper with the trace: its name, kind and how it ended, or no end when the turn ended first', () => inAgent(async h => {
    const a = ok(await h.submit('c-help3', 'key-help03'))
    await settle()
    h.clock.now = T0 + 1 * SEC
    h.push(a.turnId, ev.started(), assistant(null,
      agentCall('toolu_A', 'Read refund reasons', 'researcher'),
      agentCall('toolu_B', 'Compare\u202e last\n4 weeks', 'analyst'),
      agentCall('toolu_C', 'Pull Klaviyo flows', 'researcher'),
    ))
    h.clock.now = T0 + 4 * SEC
    h.push(a.turnId, results(null, { tool_use_id: 'toolu_A', content: 'Refunds are mostly sizing.' }))
    h.clock.now = T0 + 6 * SEC
    h.push(a.turnId, results(null, { tool_use_id: 'toolu_B', is_error: true, content: 'Ran out of steps.' }))
    // Its result again (a replay after a restart): the first end stands.
    h.clock.now = T0 + 7 * SEC
    h.push(a.turnId, results(null, { tool_use_id: 'toolu_B', content: 'done after all' }))
    h.clock.now = T0 + 9 * SEC
    h.push(a.turnId, ...fullAnswer('done', 2).slice(1))
    await settle()
    const trace = h.core.readTrace(a.turnId, { owner: MEMBER })!
    const start = h.sql.exec<{ ms: number }>('SELECT COALESCE(started_at_ms, created_at_ms) AS ms FROM turns WHERE turn_id = ?', a.turnId).one().ms
    const at = (s: number) => T0 + s * SEC - start
    expect(trace.steps.filter(s => s.helper !== undefined).map(s => s.helper)).toEqual([
      { id: 'toolu_A', name: 'Read refund reasons', work: 'reading', ended: { ms: at(4), outcome: 'done', summary: 'Refunds are mostly sizing.' } },
      { id: 'toolu_B', name: 'Compare last 4 weeks', work: 'files', ended: { ms: at(6), outcome: 'failed', reason: 'Ran out of steps.' } },
      { id: 'toolu_C', name: 'Pull Klaviyo flows', work: 'reading' },
    ])
  }))

  it("links each helper's steps to it in the trace, and no other step", () => inAgent(async h => {
    const a = ok(await h.submit('c-help5', 'key-help05'))
    await settle()
    h.push(a.turnId,
      ev.started(),
      assistant(null, agentCall('toolu_A', 'Read refund reasons', 'researcher'), agentCall('toolu_B', 'Compare last 4 weeks', 'analyst')),
      assistant('toolu_A', { type: 'tool_use', id: 'toolu_R', name: 'WebSearch', input: {} }),
      assistant('toolu_B', { type: 'tool_use', id: 'toolu_S', name: 'Read', input: {} }),
      assistant('toolu_gone', { type: 'tool_use', id: 'toolu_U', name: 'Glob', input: {} }),
      assistant(null, { type: 'tool_use', id: 'toolu_V', name: 'Grep', input: {} }),
      results(null, { tool_use_id: 'toolu_A', content: 'Done.' }),
      ...fullAnswer('done', 2).slice(1),
    )
    await settle()
    const trace = h.core.readTrace(a.turnId, { owner: MEMBER })!
    expect(trace.steps.filter(s => s.kind === 'tool' && s.helper === undefined).map(s => [s.detail, s.by])).toEqual([
      ['WebSearch', 'toolu_A'], ['Read', 'toolu_B'], ['Glob', undefined], ['Grep', undefined],
    ])
    expect(stepsSummaryOf(trace).helpers).toEqual({ count: 2, failed: 0, crew: [{ tool: 'WebSearch', end: 'done' }, { tool: 'Read', end: 'stopped' }] })
  }))

  it('keeps a cleaned, cut finding on a done helper, scrubbed of known secrets; no finding for a failed or cut result', () => inAgent(async h => {
    const KNOWN = 'wrk-secret-value-9f8e7d6c5b'
    const a = ok(await h.submit('c-help4', 'key-help04'))
    await settle()
    h.push(a.turnId,
      ev.started(),
      assistant(null,
        agentCall('toolu_A', 'Read refund reasons', 'researcher'),
        agentCall('toolu_B', 'Pull Klaviyo flows', 'researcher'),
        agentCall('toolu_C', 'Compare last 4 weeks', 'analyst'),
      ),
      results(null,
        { tool_use_id: 'toolu_A', content: `## Refunds\n\n**Refunds** are mostly [sizing](https://example.test/sizing), key ${KNOWN}. More detail.` },
        { tool_use_id: 'toolu_B', is_error: true, content: 'Refunds are mostly sizing.' },
      ),
      { type: 'sdk', truncated: true, message: { type: 'user', toolResults: [{ id: 'toolu_C', isError: false }] } },
      ...fullAnswer('done', 2).slice(1),
    )
    await settle()
    const ends = h.events(a.runId).filter(e => e.type === 'helper.ended').map(({ seq: _, ...e }) => e)
    expect(ends).toEqual([
      { type: 'helper.ended', turnId: a.turnId, helperId: 'toolu_A', outcome: 'done', summary: 'Refunds are mostly sizing, key [secret:known].' },
      { type: 'helper.ended', turnId: a.turnId, helperId: 'toolu_B', outcome: 'failed', reason: 'Refunds are mostly sizing.' },
      { type: 'helper.ended', turnId: a.turnId, helperId: 'toolu_C', outcome: 'done' },
    ])
    const helpers = h.core.readTrace(a.turnId, { owner: MEMBER })!.steps.flatMap(s => (s.helper === undefined ? [] : [s.helper]))
    expect(helpers.map(x => x.ended?.summary ?? null)).toEqual(['Refunds are mostly sizing, key [secret:known].', null, null])
    expect(helpers.map(x => x.ended?.reason ?? null)).toEqual([null, 'Refunds are mostly sizing.', null])
  }, { knownSecrets: ['wrk-secret-value-9f8e7d6c5b'] }))

  it('counts N progress steps without double-counting, survives a restart, and keeps a capped scrubbed failure reason', () => inAgent(async h => {
    const KNOWN = 'wrk-secret-value-9f8e7d6c5b'
    const sys = (m: Record<string, unknown>): RunEventBody => ({ type: 'sdk', truncated: false, message: { type: 'system', ...m } })
    const a = ok(await h.submit('c-help6', 'key-help06'))
    await settle()
    h.push(a.turnId,
      ev.started(),
      assistant(null,
        agentCall('toolu_A', 'Check Stripe payouts', 'researcher'),
        agentCall('toolu_B', 'Pull orders', 'researcher'),
      ),
      sys({ subtype: 'task_started', task_id: 'tk_a', task_type: 'local_agent', tool_use_id: 'toolu_A' }),
      // Bare task_progress messages linked by task_id (no usage.tool_uses).
      sys({ subtype: 'task_progress', task_id: 'tk_a', last_tool_name: 'Read' }),
      sys({ subtype: 'task_progress', task_id: 'tk_a', last_tool_name: 'Read' }),
      sys({ subtype: 'task_progress', task_id: 'tk_a', last_tool_name: 'Read' }),
      // Tool call plus matching usage.tool_uses: must not double-count.
      assistant('toolu_B', { type: 'tool_use', id: 'toolu_b1', name: 'Read', input: {} }),
      sys({ subtype: 'task_progress', task_id: 'tk_b', tool_use_id: 'toolu_B', usage: { tool_uses: 1 } }),
      sys({ subtype: 'task_progress', task_id: 'tk_b', tool_use_id: 'toolu_B', usage: { tool_uses: 4 } }),
    )
    await settle()
    const h2 = h.restart()
    const longReason = `**Stripe** stopped [answering](https://example.test/docs) with key ${KNOWN} ` + 'detail '.repeat(30)
    h2.push(a.turnId,
      results(null,
        { tool_use_id: 'toolu_A', is_error: true, content: longReason },
        { tool_use_id: 'toolu_B', content: 'Orders look normal.' },
      ),
      ...fullAnswer('done', 2).slice(1),
    )
    await settle()
    const ends = h2.events(a.runId).filter(e => e.type === 'helper.ended').map(({ seq: _, ...e }) => e)
    const endA = ends.find(e => e.helperId === 'toolu_A')!
    const endB = ends.find(e => e.helperId === 'toolu_B')!
    expect(endA.outcome).toBe('failed')
    expect(endA.steps).toBe(3)
    expect(endA.summary).toBeUndefined()
    expect(endA.reason).toBeDefined()
    expect(endA.reason!.length).toBeLessThanOrEqual(140)
    expect(endA.reason!).toContain('Stripe stopped answering with key [secret:known]')
    expect(endA.reason!).not.toContain(KNOWN)
    expect(endA.reason!).not.toContain('**')
    expect(endA.reason!).not.toContain('https://')
    expect(endB).toEqual({ type: 'helper.ended', turnId: a.turnId, helperId: 'toolu_B', outcome: 'done', summary: 'Orders look normal.', steps: 4 })
    const traceHelpers = h2.core.readTrace(a.turnId, { owner: MEMBER })!.steps.flatMap(s => (s.helper === undefined ? [] : [s.helper]))
    expect(traceHelpers).toEqual([
      expect.objectContaining({ id: 'toolu_A', steps: 3, ended: expect.objectContaining({ outcome: 'failed', steps: 3, reason: endA.reason }) }),
      expect.objectContaining({ id: 'toolu_B', steps: 4, ended: expect.objectContaining({ outcome: 'done', steps: 4, summary: 'Orders look normal.' }) }),
    ])
    // A task_progress whose count does not advance past the recorded count writes no trace row.
    const progressB = h2.sql.exec<{ json: string }>(
      "SELECT json FROM turn_trace WHERE turn_id = ? AND json_extract(json, '$.helperProgress') = 'toolu_B'",
      a.turnId,
    ).toArray().map(r => (JSON.parse(r.json) as { steps: number }).steps)
    expect(progressB).toEqual([1, 4])
  }, { knownSecrets: ['wrk-secret-value-9f8e7d6c5b'] }))

  it('maps raw SDK failure text to plain words or drops it in both live events and stored traces', () => inAgent(async h => {
    const a = ok(await h.submit('c-help9', 'key-help09'))
    await settle()
    h.push(a.turnId,
      ev.started(),
      assistant(null,
        agentCall('toolu_api', 'Check API', 'researcher'),
        agentCall('toolu_lim', 'Check limit', 'researcher'),
        agentCall('toolu_raw', 'Check raw', 'researcher'),
      ),
      results(null,
        { tool_use_id: 'toolu_api', is_error: true, content: 'Agent terminated early due to an API error: API Error: 529 Overloaded' },
        { tool_use_id: 'toolu_lim', is_error: true, content: 'Concurrent subagent limit reached.' },
        { tool_use_id: 'toolu_raw', is_error: true, content: '[Request interrupted by user for tool use]' },
      ),
      ...fullAnswer('done', 2).slice(1),
    )
    await settle()
    const ends = h.events(a.runId).filter(e => e.type === 'helper.ended').map(({ seq: _, ...e }) => e)
    expect(ends).toEqual([
      { type: 'helper.ended', turnId: a.turnId, helperId: 'toolu_api', outcome: 'failed', reason: 'The AI service stopped answering' },
      { type: 'helper.ended', turnId: a.turnId, helperId: 'toolu_lim', outcome: 'failed', reason: 'Too many helpers at once' },
      { type: 'helper.ended', turnId: a.turnId, helperId: 'toolu_raw', outcome: 'failed' },
    ])
    // Old or edited trace rows holding raw SDK errors are also rewritten or dropped on read.
    h.sql.exec("UPDATE turn_trace SET json = json_set(json, '$.reason', ?) WHERE turn_id = ? AND json_extract(json, '$.helperEnded') = 'toolu_raw'", 'connect ECONNREFUSED 127.0.0.1:443', a.turnId)
    const traceHelpers = h.core.readTrace(a.turnId, { owner: MEMBER })!.steps.flatMap(s => (s.helper === undefined ? [] : [s.helper]))
    expect(traceHelpers.map(x => [x.id, x.ended?.reason ?? null])).toEqual([
      ['toolu_api', 'The AI service stopped answering'],
      ['toolu_lim', 'Too many helpers at once'],
      ['toolu_raw', null],
    ])
  }))

  it('reads an old trace without helperProgress, steps or reason cleanly', () => inAgent(async h => {
    const a = ok(await h.submit('c-help7', 'key-help07'))
    await settle()
    h.push(a.turnId, ev.started(), assistant(null, agentCall('toolu_old', 'Old helper', 'researcher')))
    await settle()
    h.sql.exec(
      'INSERT INTO turn_trace (turn_id, n, at_ms, json) VALUES (?, 99, ?, ?)',
      a.turnId, T0 + 5 * SEC, JSON.stringify({ helperEnded: 'toolu_old', outcome: 'failed' }),
    )
    const old = h.core.readTrace(a.turnId, { owner: MEMBER })!.steps.find(s => s.helper?.id === 'toolu_old')!.helper!
    expect('steps' in old).toBe(false)
    expect('steps' in old.ended!).toBe(false)
    expect('reason' in old.ended!).toBe(false)
  }))

  it('does not attach a reason for a failed cut result', () => inAgent(async h => {
    const a = ok(await h.submit('c-help8', 'key-help08'))
    await settle()
    h.push(a.turnId,
      ev.started(),
      assistant(null, agentCall('toolu_cut', 'Cut helper', 'researcher')),
      { type: 'sdk', truncated: true, message: { type: 'user', toolResults: [{ id: 'toolu_cut', isError: true }] } },
      ...fullAnswer('done', 2).slice(1),
    )
    await settle()
    const ended = h.events(a.runId).find(e => e.type === 'helper.ended')!
    expect(ended).toMatchObject({ type: 'helper.ended', turnId: a.turnId, helperId: 'toolu_cut', outcome: 'failed' })
    expect('reason' in ended).toBe(false)
    expect('steps' in ended).toBe(false)
  }))
})
