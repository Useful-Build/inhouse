// Routes 32 and 33's reads and the runs signal (p3-design 3, 4.1; p3-w1.md "Runs signal") on the BrandAgent's real
// SQLite with the port fakes. Expected values are literals from the script (its clock, its calls, its events). Ways it
// can fail, written down first:
//  1. a person sees another person's run or trace (scope ignored), or Inhouse's `all` misses one;
//  2. an ended run whose turns are all in D1 is still listed, or one with an unflushed turn isn't;
//  3. a trace's times, cost or tokens aren't the script's; a waiting call or an allowed hook shows as a step;
//  5. route 24's steps summaries leave out a stored turn within their reach, take one at or past the cursor or another
//     person's, or say other than the turn's trace (its steps, the root left out, and its length);
//  4. `runs_failed` counts stops, interrupts or cap refusals, or turns older than an hour; `runs_stuck` misses a turn
//     the watchdog should have ended; `session_damaged` misses damage in the last 24 h; a quarantined task isn't red.
import { describe, expect, it, vi } from 'vitest'
import { createAgentTables } from './schema.ts'
import type { SendTurnResult } from '../../../shared/contract/runs.ts'
import type { Refusal } from './ports.ts'
import { MEMBER, OTHER, SEC, T0, d1Chat, ev, fullAnswer, inAgent, settle } from '../../testing/brand-agent/core-harness.ts'
import type { RunEventBody } from '../../../shared/protocol/index.ts'
import type { TraceStep } from '../../../shared/contract/trace.ts'
import { ACTION_WORDS } from '../../egress/actions.ts'
import { SERVER_TURN_SOURCES, serverTurnTitle } from '../../../shared/server-turn-text.ts'

const ok = (r: SendTurnResult | Refusal): SendTurnResult => {
  if ('refused' in r) throw new Error(`refused ${JSON.stringify(r.refused)}`)
  return r
}
const uses = (...calls: [string, string][]): RunEventBody =>
  ({ type: 'sdk', truncated: false, message: { type: 'assistant', message: { content: calls.map(([id, name]) => ({ type: 'tool_use', id, name, input: {} })) } } })
const results = (...blocks: Record<string, unknown>[]): RunEventBody =>
  ({ type: 'sdk', truncated: false, message: { type: 'user', message: { content: blocks.map(b => ({ type: 'tool_result', ...b })) } } })
/** What the trace window counts as Problems (and Errors): a `fail` step or a tool step that failed. */
const problems = (steps: TraceStep[]) => steps.filter(s => s.kind === 'fail' || s.outcome === 'error').length
const outcomes = (steps: TraceStep[]) => steps.filter(s => s.kind === 'tool').map(s => [s.detail, s.outcome ?? null, s.errorText ?? null])
const usage = (input: number, output: number, micro: number, cache: { read?: number; w5m?: number; w1h?: number } = {}) =>
  ({ inputTokens: input, outputTokens: output, cacheWrite5mTokens: cache.w5m ?? 0, cacheWrite1hTokens: cache.w1h ?? 0, cacheReadTokens: cache.read ?? 0, webSearches: 0, micro })

describe('route 32: active runs', () => {
  it('live runs and ended runs with an unflushed turn, in scope', () => inAgent(async h => {
    const a = ok(await h.submit('c-a', 'key-act01'))
    await settle()
    const b = ok(await h.submit('c-b', 'key-act02'))
    await settle()
    h.push(b.turnId, ...fullAnswer('done', 2))
    const c = ok(await h.submit('c-c', 'key-act03'))
    await settle()
    h.push(c.turnId, ...fullAnswer('done', 2))
    // c's turn is in D1 (PR 3 flushes it): its ended run is no longer one to attach to.
    h.sql.exec('UPDATE turns SET d1_flushed = 1 WHERE turn_id = ?', c.turnId)
    const o = ok(await h.submit('c-o', 'key-act04', { member: OTHER }))
    await settle()
    const mine = h.core.activeRuns({ owner: MEMBER })
    expect(mine).toEqual([
      { runId: a.runId, chatId: 'c-a', lastSeq: 3, live: true },
      { runId: b.runId, chatId: 'c-b', lastSeq: 6, live: false },
    ])
    expect(h.core.activeRuns({ owner: OTHER })).toEqual([{ runId: o.runId, chatId: 'c-o', lastSeq: 3, live: true }])
  }))
})

describe("route 24: the steps summaries beside the chat's runs", () => {
  it("each stored turn newest first within the reach below the cursor, as its trace says; another person's none", () => inAgent(async h => {
    // The chat in D1, so each turn's rows land there (a turn that isn't flushed is on no page).
    await d1Chat('c-sum', MEMBER)
    const turns: string[] = []
    for (let k = 0; k < 3; k++) {
      const t = ok(await h.submit('c-sum', `key-sum0${k}`))
      await settle()
      h.clock.now += SEC
      // One more tool step each turn: the summaries can't all be alike.
      h.push(t.turnId, ev.started(), ...Array.from({ length: k + 1 }, () => ev.tool('Read')))
      h.clock.now += (k + 1) * SEC
      h.push(t.turnId, ...fullAnswer('done', 2).slice(1))
      await settle()
      turns.push(t.turnId)
    }
    const scope = { owner: MEMBER }
    const all = h.core.chatSteps('c-sum', scope, null, 100)
    expect(Object.keys(all).sort()).toEqual([...turns].sort())
    for (const id of turns) {
      const trace = h.core.readTrace(id, scope)!
      expect(all[id], id).toEqual({ count: trace.steps.filter(x => x.kind !== 'root').length, durationMs: trace.durationMs, outcome: 'done' })
    }
    expect(turns.map(id => all[id].count)).toEqual([1, 2, 3].map(n => all[turns[0]].count - 1 + n))
    const from = (id: string) => h.sql.exec<{ pos_from: number }>('SELECT pos_from FROM turns WHERE turn_id = ?', id).one().pos_from
    // An older page (its cursor the newest turn's first position): the two turns below it.
    expect(Object.keys(h.core.chatSteps('c-sum', scope, from(turns[2]), 100)).sort()).toEqual([turns[0], turns[1]].sort())
    // A reach of one position: the newest turn holds it.
    expect(Object.keys(h.core.chatSteps('c-sum', scope, null, 1))).toEqual([turns[2]])
    expect(h.core.chatSteps('c-sum', { owner: OTHER }, null, 100)).toEqual({})
    // A question's resume turn: its first row (the resume) is on no page, so the reach of its rows takes one turn more.
    const span = (id: string) => h.sql.exec<{ n: number }>('SELECT pos_to - pos_from + 1 AS n FROM turns WHERE turn_id = ?', id).one().n
    expect(Object.keys(h.core.chatSteps('c-sum', scope, null, span(turns[2])))).toEqual([turns[2]])
    // A cursor inside the newest turn: only its first row is on this page, so it holds one position and the oldest turn
    // is still reached (the page's rows, newest first: that one, the middle turn's, then the oldest's last).
    const reach = 1 + span(turns[1]) + 1
    expect(Object.keys(h.core.chatSteps('c-sum', scope, from(turns[2]) + 1, reach)).sort()).toEqual([...turns].sort())
    h.sql.exec("UPDATE turns SET source = 'question' WHERE turn_id = ?", turns[2])
    expect(Object.keys(h.core.chatSteps('c-sum', scope, null, span(turns[2]))).sort()).toEqual([turns[1], turns[2]].sort())
    // A turn with no rows is on no page: skipped, its trace never read.
    h.sql.exec('UPDATE turns SET pos_to = pos_from - 1 WHERE turn_id = ?', turns[1])
    expect(Object.keys(h.core.chatSteps('c-sum', scope, null, 100)).sort()).toEqual([turns[0], turns[2]].sort())
  }))

  it("a turn whose records can't be read has no summary and is logged; the chat's other turns still do; an unflushed turn has none", () => inAgent(async h => {
    await d1Chat('c-bad', MEMBER)
    const turns: string[] = []
    for (let k = 0; k < 3; k++) {
      const t = ok(await h.submit('c-bad', `key-bad0${k}`))
      await settle()
      h.push(t.turnId, ev.started(), ev.tool('Read'))
      h.push(t.turnId, ...fullAnswer('done', 2).slice(1))
      await settle()
      turns.push(t.turnId)
    }
    const scope = { owner: MEMBER }
    expect(Object.keys(h.core.chatSteps('c-bad', scope, null, 100)).sort()).toEqual([...turns].sort())
    // The middle turn's step row corrupt (its trace can't be built), the newest turn's rows not in D1 yet.
    h.sql.exec("UPDATE turn_trace SET json = '{not json' WHERE turn_id = ?", turns[1])
    h.sql.exec('UPDATE turns SET d1_flushed = 0 WHERE turn_id = ?', turns[2])
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(Object.keys(h.core.chatSteps('c-bad', scope, null, 100))).toEqual([turns[0]])
      expect(logged.mock.calls.map(c => c[0])).toEqual([expect.objectContaining({ event: 'chat_steps_unreadable', chatId: 'c-bad', turnId: turns[1] })])
    } finally { logged.mockRestore() }
  }))
})

describe('route 33: the trace', () => {
  it("a turn's steps, model calls, cost and tokens from its records; another person's is null", () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-trc01'))
    await settle()
    h.clock.now = T0 + 1 * SEC
    h.push(a.turnId, ev.started(), ev.tool('Read'))
    h.push(a.turnId, { type: 'audit', entry: { hook: 'PreToolUse', toolName: 'Read', decision: 'allow', input: {} } })
    h.push(a.turnId, { type: 'audit', entry: { hook: 'PreToolUse', toolName: 'Bash', decision: 'deny', input: {} } })
    h.clock.now = T0 + 2 * SEC
    void h.core.admitModelCall(a.turnId, 'c1', { model: 'claude-sonnet-5-6', inputTokens: 2000, maxTokens: 1000, modifiers: {}, micro: 100_000 })
    await settle()
    h.core.renewModelCall(a.turnId, 'c1', usage(0, 0, 0))
    h.clock.now = T0 + 5 * SEC
    h.core.releaseModelCall(a.turnId, 'c1', { usage: usage(1200, 300, 7_000), cut: false })
    await settle()
    h.clock.now = T0 + 8 * SEC
    h.push(a.turnId, ...fullAnswer('done', 2))
    await settle()
    const want = {
      title: 'question key-trc01', durationMs: 8000, cost: { minor: 1, currency: 'USD' }, tokens: '1.5k',
      usage: { inputTokens: 1200, outputTokens: 300, cacheReadTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0 },
      outcome: 'done',
      steps: [
        { label: 'Inhouse agent', kind: 'root', startMs: 0, endMs: 8000, depth: 0, detail: '1 question' },
        { label: 'Reading a file', kind: 'tool', startMs: 1000, endMs: 1000, depth: 1, detail: 'Read' },
        { label: 'Bash', kind: 'fail', startMs: 1000, endMs: 1000, depth: 1, detail: 'PreToolUse · deny' },
        { label: 'claude-sonnet-5-6', kind: 'model', startMs: 2000, endMs: 5000, depth: 1, detail: '1200 in · 300 out' },
      ],
    }
    expect(h.core.readTrace(a.turnId, { owner: MEMBER })).toEqual({ id: a.turnId, ...want })
    expect(h.core.readTrace(a.runId, { owner: MEMBER })).toEqual({ id: a.runId, ...want })
    expect(h.core.readTrace(a.turnId, { owner: OTHER })).toBeNull()
    expect(h.core.readTrace('t_AAAAAAAAAAAAAAAAAAAAAA', { owner: MEMBER })).toBeNull()
  }))

  // Q2 on a sandbox deploy: calls the model service refused (closed at zero) and calls still open both read
  // "0 in · 0 out", like a finished call that used no tokens. Ways it could fail: a refused close shows token counts; an
  // open call shows as a finished step; a normal close changes shape.
  it('a refused call and an open call say so (only an open one is marked costUpTo); a finished call keeps its counts', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-trc02'))
    await settle()
    h.clock.now = T0 + 1 * SEC
    h.push(a.turnId, ev.started())
    const worst = { model: 'claude-sonnet-5-6', inputTokens: 2000, maxTokens: 1000, modifiers: {}, micro: 10_000 }
    for (const id of ['c1', 'c2', 'c3', 'c4']) {
      void h.core.admitModelCall(a.turnId, id, worst)
      await settle()
      h.core.renewModelCall(a.turnId, id, usage(0, 0, 0))
    }
    h.clock.now = T0 + 3 * SEC
    h.core.releaseModelCall(a.turnId, 'c1', { usage: usage(1200, 300, 7_000), cut: false })
    h.core.releaseModelCall(a.turnId, 'c2', { usage: { ...usage(0, 0, 0), refused: true }, cut: false })
    h.core.renewModelCall(a.turnId, 'c4', usage(400, 50, 1_000))
    await settle()
    h.clock.now = T0 + 6 * SEC
    expect(h.core.readTrace(a.turnId, { owner: MEMBER })!.steps.filter(s => s.kind === 'model')).toEqual([
      { label: 'claude-sonnet-5-6', kind: 'model', startMs: 1000, endMs: 3000, depth: 1, detail: '1200 in · 300 out' },
      { label: 'claude-sonnet-5-6', kind: 'model', startMs: 1000, endMs: 3000, depth: 1, detail: 'claude-sonnet-5-6 · refused by the model service' },
      { label: 'claude-sonnet-5-6', kind: 'model', startMs: 1000, endMs: 6000, depth: 1, detail: 'claude-sonnet-5-6 · in progress', costUpTo: true },
      { label: 'claude-sonnet-5-6', kind: 'model', startMs: 1000, endMs: 6000, depth: 1, detail: 'claude-sonnet-5-6 · in progress · 400 in · 50 out so far', costUpTo: true },
    ])
  }))

  it('failedTools: a tool whose every call failed; not one that worked once, nor one whose outcome never came', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-failed-tools'))
    await settle()
    const use = (id: string, name: string) => ({ type: 'tool_use', id, name, input: {} })
    const back = (id: string, isError: boolean) => ({ type: 'tool_result', tool_use_id: id, is_error: isError, content: 'x' })
    h.push(a.turnId,
      ev.started(),
      { type: 'sdk', truncated: false, message: { type: 'assistant', message: { content: [
        use('tu_1', 'mcp__apps__returns_search'), use('tu_2', 'mcp__apps__returns_search'), use('tu_3', 'mcp__apps__orders_search'),
        use('tu_4', 'mcp__apps__orders_search'), use('tu_5', 'mcp__apps__products_search'), use('tu_6', 'mcp__apps__refunds_search'),
      ] } } },
      { type: 'sdk', truncated: false, message: { type: 'user', message: { content: [
        back('tu_1', true), back('tu_2', true), back('tu_3', true), back('tu_4', false), back('tu_5', false),
      ] } } },
    )
    await settle()
    expect(h.core.failedTools(a.turnId)).toEqual(['mcp__apps__returns_search'])
    expect(h.core.failedTools('t_other')).toEqual([])
  }))

  it('pairs tool_result outcomes (out of order, late batch, subagent, 2 KiB cap) and ignores unrecorded or truncated results', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-trc-out'))
    await settle()
    h.clock.now = T0 + 1 * SEC
    const longErr = 'X'.repeat(2500)
    // Batch 1: two top-level tools, a subagent tool call, and StructuredOutput (not recorded); first result arrives out of order.
    h.push(a.turnId,
      ev.started(),
      { type: 'sdk', truncated: false, message: { type: 'assistant', message: { content: [
        { type: 'tool_use', id: 'tu_a', name: 'Read', input: {} },
        { type: 'tool_use', id: 'tu_b', name: 'Bash', input: {} },
        { type: 'tool_use', id: 'tu_sub_parent', name: 'Agent', input: {} },
        { type: 'tool_use', id: 'tu_so', name: 'StructuredOutput', input: {} },
      ] } } },
      { type: 'sdk', truncated: false, message: { type: 'assistant', parent_tool_use_id: 'tu_sub_parent', message: { content: [
        { type: 'tool_use', id: 'tu_sub_child', name: 'WebFetch', input: {} },
      ] } } },
      // tu_b finishes first (with an oversized error), StructuredOutput & unknown id are ignored, truncated message is ignored.
      { type: 'sdk', truncated: false, message: { type: 'user', message: { content: [
        { type: 'tool_result', tool_use_id: 'tu_b', is_error: true, content: longErr },
        { type: 'tool_result', tool_use_id: 'tu_so', is_error: true, content: 'SECRET_STRUCTURED_ERR' },
        { type: 'tool_result', tool_use_id: 'tu_unknown', is_error: true, content: 'ignored' },
      ] } } },
      { type: 'sdk', truncated: true, message: { type: 'user', message: { content: [
        { type: 'tool_result', tool_use_id: 'tu_a', is_error: true, content: 'truncated should not apply' },
      ] } } },
    )
    await settle()

    // Restart the DO to prove late results pair purely from SQLite across batches and restarts.
    const h2 = h.restart()
    h2.clock.now = T0 + 2 * SEC
    h2.push(a.turnId,
      { type: 'sdk', truncated: false, message: { type: 'user', parent_tool_use_id: 'tu_sub_parent', message: { content: [
        { type: 'tool_result', tool_use_id: 'tu_sub_child', is_error: true, content: '404 Not Found' },
      ] } } },
      { type: 'sdk', truncated: false, message: { type: 'user', message: { content: [
        { type: 'tool_result', tool_use_id: 'tu_a', content: 'file body' },
        { type: 'tool_result', tool_use_id: 'tu_sub_parent', content: 'subagent done' },
      ] } } },
      ...fullAnswer('done', 2),
    )
    await settle()

    const toolSteps = h2.core.readTrace(a.turnId, { owner: MEMBER })!.steps.filter(s => s.kind === 'tool')
    expect(toolSteps).toEqual([
      { label: 'Reading a file', kind: 'tool', startMs: 1000, endMs: 1000, depth: 1, detail: 'Read', outcome: 'ok' },
      { label: 'Working it out', kind: 'tool', startMs: 1000, endMs: 1000, depth: 1, detail: 'Bash', outcome: 'error', errorText: 'X'.repeat(2048) },
      { label: 'Bringing in helpers', kind: 'tool', startMs: 1000, endMs: 1000, depth: 1, detail: 'Agent', outcome: 'ok' },
      { label: 'Reading a web page', kind: 'tool', startMs: 1000, endMs: 1000, depth: 1, detail: 'WebFetch', outcome: 'error', errorText: '404 Not Found' },
    ])
    // Neither StructuredOutput nor unknown tool_use_ids leaked into turn_trace.
    const rawTrace = h2.sql.exec<{ json: string; error_text: string | null }>('SELECT json, error_text FROM turn_trace WHERE turn_id = ?', a.turnId).toArray()
    expect(rawTrace).toHaveLength(4)
    expect(JSON.stringify(rawTrace)).not.toContain('SECRET_STRUCTURED_ERR')
  }))

  it('a write whose own answer says it failed or needs a check reads as failed; a sent one, or another tool\'s look-alike, as ok', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-trc-wr'))
    await settle()
    h.clock.now = T0 + 1 * SEC
    const W = 'mcp__actions__order_tag_add'
    h.push(a.turnId,
      ev.started(),
      uses(['tu_w1', W], ['tu_w2', W], ['tu_w3', W], ['tu_b', 'Bash']),
      results(
        // The CLI's form: the structuredContent as JSON, in place of the text.
        { tool_use_id: 'tu_w1', content: JSON.stringify({ message: `${ACTION_WORDS.failed} (approval_id: ac_1)`, approval_id: 'ac_1', status: 'failed' }) },
        // A client that passes the text blocks on: the words, then the data.
        { tool_use_id: 'tu_w2', content: [{ type: 'text', text: `${ACTION_WORDS.needsCheck('Sam')} (approval_id: ac_2)` }, { type: 'text', text: JSON.stringify({ approval_id: 'ac_2', status: 'needs_check' }) }] },
        { tool_use_id: 'tu_w3', content: JSON.stringify({ message: 'Sent. (approval_id: ac_3)', approval_id: 'ac_3', status: 'sent' }) },
        { tool_use_id: 'tu_b', content: JSON.stringify({ approval_id: 'ac_4', status: 'failed' }) },
      ),
      ...fullAnswer('done', 2),
    )
    await settle()
    const steps = h.core.readTrace(a.turnId, { owner: MEMBER })!.steps
    expect(outcomes(steps)).toEqual([
      [W, 'error', `${ACTION_WORDS.failed} (approval_id: ac_1)`],
      [W, 'error', `${ACTION_WORDS.needsCheck('Sam')} (approval_id: ac_2)`],
      [W, 'ok', null],
      ['Bash', 'ok', null],
    ])
    expect(problems(steps)).toBe(2)
  }))

  it('a failed tool\'s error text is scrubbed of credentials when stored and when read; ordinary text is unchanged', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-trc-scrub'))
    await settle()
    h.clock.now = T0 + 1 * SEC
    const KEY = 'sk-ant-api03-abcdefghijklmnop'
    h.push(a.turnId,
      ev.started(),
      uses(['tu_k', 'Bash'], ['tu_b', 'Bash'], ['tu_p', 'Bash']),
      results(
        { tool_use_id: 'tu_k', is_error: true, content: `401 from the vendor, key ${KEY} was refused` },
        { tool_use_id: 'tu_b', is_error: true, content: 'GET /orders failed: Authorization: Bearer abcdef0123456789abcdef' },
        { tool_use_id: 'tu_p', is_error: true, content: 'Exit code 1: order 4821 not found' },
      ),
      ...fullAnswer('done', 2),
    )
    await settle()
    const stored = h.sql.exec<{ error_text: string | null }>('SELECT error_text FROM turn_trace WHERE error_text IS NOT NULL').toArray().map(r => r.error_text).join('\n')
    const shown = outcomes(h.core.readTrace(a.turnId, { owner: MEMBER })!.steps).map(o => o[2])
    for (const text of [stored, shown.join('\n')]) {
      expect(text).not.toContain(KEY)
      expect(text).not.toContain('abcdef0123456789abcdef')
      expect(text).toContain('[secret:anthropic]')
      expect(text).toContain('[secret:bearer]')
      expect(text).toContain('Exit code 1: order 4821 not found')
    }
    expect(shown[2]).toBe('Exit code 1: order 4821 not found')
    expect(shown[0]).toBe('401 from the vendor, key [secret:anthropic] was refused')
  }))

  it('a known secret value is scrubbed from an error text at write and at read', () => inAgent(async h => {
    const KNOWN = 'wrk-secret-value-9f8e7d6c5b'
    const a = ok(await h.submit('c1', 'key-trc-known'))
    await settle()
    h.clock.now = T0 + 1 * SEC
    h.push(a.turnId, ev.started(), uses(['tu_v', 'Bash']),
      results({ tool_use_id: 'tu_v', is_error: true, content: `bad header ${KNOWN} sent` }), ...fullAnswer('done', 2))
    await settle()
    expect(h.sql.exec<{ error_text: string }>('SELECT error_text FROM turn_trace WHERE error_text IS NOT NULL').one().error_text).toBe('bad header [secret:known] sent')
    expect(outcomes(h.core.readTrace(a.turnId, { owner: MEMBER })!.steps)[0]![2]).toBe('bad header [secret:known] sent')
  }, { knownSecrets: ['wrk-secret-value-9f8e7d6c5b'] }))

  it('a row stored unscrubbed before the fix reads scrubbed', () => inAgent(async h => {
    const KEY = 'sk-ant-api03-abcdefghijklmnop'
    const a = ok(await h.submit('c1', 'key-trc-old'))
    await settle()
    h.clock.now = T0 + 1 * SEC
    h.push(a.turnId, ev.started(), uses(['tu_o', 'Bash']), results({ tool_use_id: 'tu_o', is_error: true, content: 'x' }), ...fullAnswer('done', 2))
    await settle()
    h.sql.exec("UPDATE turn_trace SET error_text = ? WHERE error_text IS NOT NULL", `failed with ${KEY}`)
    const read = outcomes(h.core.readTrace(a.turnId, { owner: MEMBER })!.steps)[0]![2]
    expect(read).toBe('failed with [secret:anthropic]')
    // A full-length old row whose short credential becomes a longer marker still reads within the schema's 2 KiB.
    h.sql.exec("UPDATE turn_trace SET error_text = ? WHERE error_text IS NOT NULL", 'x'.repeat(2030) + ' password=hunter2 ')
    const long = outcomes(h.core.readTrace(a.turnId, { owner: MEMBER })!.steps)[0]![2]!
    expect(new TextEncoder().encode(long).byteLength).toBeLessThanOrEqual(2048)
    expect(long).not.toContain('hunter2')
  }))

  it('a result over the runner\'s cap keeps its error from the stub; a cut write result stays unknown', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-trc-cut'))
    await settle()
    h.clock.now = T0 + 1 * SEC
    h.push(a.turnId,
      ev.started(),
      uses(['tu_big', 'Bash'], ['tu_read', 'Read'], ['tu_w', 'mcp__actions__order_tag_add']),
      { type: 'sdk', truncated: true, message: { type: 'user', bytes: 300 * 1024, toolResults: [{ id: 'tu_big', isError: true }, { id: 'tu_read', isError: false }, { id: 'tu_w', isError: false }] } },
      ...fullAnswer('done', 2),
    )
    await settle()
    const steps = h.core.readTrace(a.turnId, { owner: MEMBER })!.steps
    expect(outcomes(steps)).toEqual([['Bash', 'error', null], ['Read', 'ok', null], ['mcp__actions__order_tag_add', null, null]])
    expect(problems(steps)).toBe(1)
  }))

  it('a call a hook denied counts once: its fail step, not also its error result', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-trc-deny'))
    await settle()
    h.clock.now = T0 + 1 * SEC
    h.push(a.turnId,
      ev.started(),
      uses(['tu_d', 'WebFetch'], ['tu_e', 'Bash']),
      { type: 'audit', entry: { hook: 'PreToolUse', toolName: 'WebFetch', decision: 'deny', input: {}, toolUseId: 'tu_d' } },
      results({ tool_use_id: 'tu_d', is_error: true, content: 'Blocked by a hook' }, { tool_use_id: 'tu_e', is_error: true, content: 'Exit code 1' }),
      ...fullAnswer('done', 2),
    )
    await settle()
    const steps = h.core.readTrace(a.turnId, { owner: MEMBER })!.steps
    expect(outcomes(steps)).toEqual([['WebFetch', null, null], ['Bash', 'error', 'Exit code 1']])
    expect(steps.filter(s => s.kind === 'fail')).toHaveLength(1)
    expect(problems(steps)).toBe(2)
    // Its own step says it was refused, so no page words it as done.
    expect(steps.filter(s => s.kind === 'tool').map(s => s.refused)).toEqual([true, undefined])
  }))

  it.each(SERVER_TURN_SOURCES)('a turn the server wrote (%s) is titled in words for a person, never its instructions', source => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-trc-src'))
    await settle()
    h.sql.exec("UPDATE turns SET source = ?, text = 'Automatic note from Inhouse: do this next.' WHERE turn_id = ?", source, a.turnId)
    for (const id of [a.turnId, a.runId]) {
      const { title } = h.core.readTrace(id, { owner: MEMBER })!
      expect(title).toBe(serverTurnTitle(source))
      expect(title).toMatch(/^Your Inhouse agent /)
    }
  }))

  it('a trace says it is still running until its turn and its run end', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-trc-run'))
    await settle()
    h.push(a.turnId, ev.started(), ev.tool('Read'))
    await settle()
    const running = () => [a.turnId, a.runId].map(id => h.core.readTrace(id, { owner: MEMBER })!.running)
    expect(running()).toEqual([true, true])
    h.push(a.turnId, ...fullAnswer('done', 2).slice(1))
    await settle()
    expect(running()).toEqual([undefined, undefined])
  }))

  it('a deferred call\'s result, which comes in the resume turn, pairs onto the parked turn\'s step', () => inAgent(async h => {
    await d1Chat('c-def', MEMBER)
    const a = ok(await h.submit('c-def', 'key-trc-def'))
    await settle()
    h.clock.now = T0 + 1 * SEC
    h.push(a.turnId, ev.started(), uses(['tu_9', 'mcp__inhouse__question_ask']), ev.deferred(), ev.checkpoint(2, 'u2', 1), ev.success(), ev.released({ mainEntries: 2, lastUuid: 'u2', lastUuidIndex: 1 }))
    await settle()
    const r = ok(await h.core.resumeDeferred('c-def', 'allow', `q_${a.turnId.slice(2)}`))
    await settle()
    h.push(r.turnId, ev.started(), results({ tool_use_id: 'tu_9', is_error: true, content: 'The person said no' }), ...fullAnswer('ok', 4).slice(1))
    await settle()
    expect(outcomes(h.core.readTrace(a.turnId, { owner: MEMBER })!.steps)).toEqual([['mcp__inhouse__question_ask', 'error', 'The person said no']])
  }))

  it('a tool call timed by the runner keeps its length on its trace step, within the trace', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-trc-ms01'))
    await settle()
    h.clock.now = T0 + 1 * SEC
    const msg = (ids: string[]): RunEventBody => ({ type: 'sdk', truncated: false, message: { type: 'assistant', message: { content: ids.map(id => ({ type: 'tool_use', id, name: 'Read', input: {} })) } } })
    h.push(a.turnId, ev.started(), msg(['tu_1', 'tu_2']))
    h.clock.now = T0 + 2 * SEC
    h.push(a.turnId, { ...ev.success(), timing: { marks: { user: 0, end: 1000 }, sdk: {}, tools: [{ id: 'tu_1', at: 0, ms: 400 }, { id: 'tu_2', at: 0, ms: 4_500 }] } } as RunEventBody)
    await settle()
    expect(h.core.readTrace(a.turnId, { owner: MEMBER })!.steps.filter(s => s.kind === 'tool')).toEqual([
      { label: 'Reading a file', kind: 'tool', startMs: 1000, endMs: 1400, depth: 1, detail: 'Read' },
      { label: 'Reading a file', kind: 'tool', startMs: 1000, endMs: 2000, depth: 1, detail: 'Read' },
    ])
  }))

  it('a stopped or failed turn keeps its outcome on its trace and in the chat steps summary', () => inAgent(async h => {
    await d1Chat('c-out', MEMBER)
    const stopped = ok(await h.submit('c-out', 'key-out01'))
    await settle()
    h.clock.now = T0 + 1 * SEC
    h.push(stopped.turnId, ev.started(), ev.tool('Read'), ev.checkpoint(1, 'u1', 0))
    h.core.stop(stopped.turnId, { kind: 'person', memberId: MEMBER })
    h.push(stopped.turnId, ev.released(null, false))
    await settle()
    const failed = ok(await h.submit('c-out', 'key-out02'))
    await settle()
    h.push(failed.turnId, ev.started(), ev.failed('sdk_error'), ev.released(null, false))
    await settle()
    expect(h.core.readTrace(stopped.turnId, { owner: MEMBER })!.outcome).toBe('stopped')
    expect(h.core.readTrace(failed.turnId, { owner: MEMBER })!.outcome).toBe('failed')
    const summaries = h.core.chatSteps('c-out', { owner: MEMBER }, null, 100)
    expect(summaries[stopped.turnId]?.outcome).toBe('stopped')
    expect(summaries[failed.turnId]?.outcome).toBe('failed')
  }))

  it('migrates a pre-outcome turn_trace table additively and reads old rows without synthetic fields', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-trc-legacy'))
    await settle()
    h.sql.exec('DROP TABLE turn_trace')
    h.sql.exec('CREATE TABLE turn_trace (turn_id TEXT NOT NULL, n INTEGER NOT NULL, at_ms INTEGER NOT NULL, json TEXT NOT NULL, PRIMARY KEY (turn_id, n))')
    h.clock.now = T0 + 1 * SEC
    h.sql.exec('INSERT INTO turn_trace (turn_id, n, at_ms, json) VALUES (?, 0, ?, ?)', a.turnId, h.clock.now, JSON.stringify({ step: 'Reading a file', tool: 'Read', id: 'tu_old' }))
    createAgentTables(h.sql)
    const cols = h.sql.exec<{ name: string }>("SELECT name FROM pragma_table_info('turn_trace')").toArray().map(r => r.name)
    expect(cols).toEqual(expect.arrayContaining(['outcome', 'error_text']))
    const steps = h.core.readTrace(a.turnId, { owner: MEMBER })!.steps.filter(s => s.kind === 'tool')
    expect(steps).toEqual([{ label: 'Reading a file', kind: 'tool', startMs: 1000, endMs: 1000, depth: 1, detail: 'Read' }])
    expect('outcome' in steps[0]!).toBe(false)
    expect('errorText' in steps[0]!).toBe(false)
  }))
})

describe('route 33: usage (N92)', () => {
  // Distinct values in every field, so a swapped pair (cache read for a cache write) shows in the sum. Two closed calls (one cut),
  // one refused (zero) and one open call with running counts that the sum must leave out.
  it('is the sum of the turn\'s closed calls, cache fields included; an open call is left out; absent with no closed call', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-usg01'))
    await settle()
    h.clock.now = T0 + 1 * SEC
    h.push(a.turnId, ev.started())
    const worst = { model: 'claude-sonnet-5-6', inputTokens: 2000, maxTokens: 1000, modifiers: {}, micro: 10_000 }
    const admit = async (id: string) => { void h.core.admitModelCall(a.turnId, id, worst); await settle(); h.core.renewModelCall(a.turnId, id, usage(0, 0, 0)) }
    await admit('c1')
    expect(h.core.readTrace(a.turnId, { owner: MEMBER })!.usage).toBeUndefined()
    for (const id of ['c2', 'c3', 'c4', 'c5']) await admit(id)
    h.core.releaseModelCall(a.turnId, 'c1', { usage: usage(10, 20, 1_000, { read: 3_000, w5m: 400, w1h: 50 }), cut: false })
    h.core.releaseModelCall(a.turnId, 'c2', { usage: usage(1, 2, 1_000, { read: 700, w5m: 60, w1h: 8 }), cut: true })
    h.core.releaseModelCall(a.turnId, 'c3', { usage: { ...usage(0, 0, 0), refused: true }, cut: false })
    h.core.renewModelCall(a.turnId, 'c4', usage(500, 600, 1_000, { read: 900_000, w5m: 800_000, w1h: 700_000 }))
    await settle()
    expect(h.core.readTrace(a.turnId, { owner: MEMBER })!.usage).toEqual({ inputTokens: 11, outputTokens: 22, cacheReadTokens: 3_700, cacheWrite5mTokens: 460, cacheWrite1hTokens: 58 })
  }))
})

describe('route 33: usage across turns and refused calls (N92)', () => {
  const worst = { model: 'claude-sonnet-5-6', inputTokens: 2000, maxTokens: 1000, modifiers: {}, micro: 10_000 }
  const close = async (h: Parameters<Parameters<typeof inAgent>[0]>[0], turnId: string, id: string, u: ReturnType<typeof usage> & { refused?: true }) => {
    void h.core.admitModelCall(turnId, id, worst)
    await settle()
    h.core.renewModelCall(turnId, id, usage(0, 0, 0))
    h.core.releaseModelCall(turnId, id, { usage: u, cut: false })
    await settle()
  }

  it("a run's trace sums its turns (and a turn's trace only its own)", () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-usg02'))
    await settle()
    h.push(a.turnId, ev.started())
    await close(h, a.turnId, 'c1', usage(10, 20, 1_000, { read: 300, w5m: 40, w1h: 5 }))
    const b = ok(await h.submit('c1', 'key-usg03'))
    await settle()
    expect(b.runId).toBe(a.runId)
    h.push(a.turnId, ...fullAnswer('done', 2))
    await settle()
    h.push(b.turnId, ev.started())
    await close(h, b.turnId, 'c2', usage(1, 2, 1_000, { read: 700, w5m: 60, w1h: 8 }))
    await settle()
    expect(h.core.readTrace(a.turnId, { owner: MEMBER })!.usage).toEqual({ inputTokens: 10, outputTokens: 20, cacheReadTokens: 300, cacheWrite5mTokens: 40, cacheWrite1hTokens: 5 })
    expect(h.core.readTrace(b.turnId, { owner: MEMBER })!.usage).toEqual({ inputTokens: 1, outputTokens: 2, cacheReadTokens: 700, cacheWrite5mTokens: 60, cacheWrite1hTokens: 8 })
    expect(h.core.readTrace(a.runId, { owner: MEMBER })!.usage).toEqual({ inputTokens: 11, outputTokens: 22, cacheReadTokens: 1_000, cacheWrite5mTokens: 100, cacheWrite1hTokens: 13 })
  }))

  it('a trace whose only closed call was refused has no usage', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-usg04'))
    await settle()
    h.push(a.turnId, ev.started())
    await close(h, a.turnId, 'c1', { ...usage(0, 0, 0), refused: true })
    expect(h.core.readTrace(a.turnId, { owner: MEMBER })!.usage).toBeUndefined()
  }))
})

describe('the runs signal', () => {
  it('failures over 20% of the last hour (stop, interrupt, caps aside), stuck turns, damage in 24 h, quarantined tasks', () => inAgent(async h => {
    const green = { failures: { ok: true, detail: '0 of 0 failed in the last hour' }, stuck: { ok: true, detail: '0 stuck' },
      damaged: { ok: true, detail: '0 damaged in 24 h' }, quarantined: { ok: true, detail: '0 quarantined' } }
    expect(h.core.runsHealth(0)).toEqual(green)
    // Five turns end in the hour: one success, one stopped, one interrupted, one failed on the cap, one failed `sdk_error`.
    const end = async (key: string, chat: string, bodies: Parameters<typeof h.push>[1][]) => {
      const t = ok(await h.submit(chat, key))
      await settle()
      h.push(t.turnId, ...bodies)
      await settle()
      return t
    }
    const ids: string[] = []
    ids.push((await end('key-sig01', 'c1', fullAnswer('fine', 2))).turnId)
    const s = ok(await h.submit('c2', 'key-sig02'))
    await settle()
    h.core.stop(s.turnId, { kind: 'person', memberId: MEMBER })
    h.push(s.turnId, ev.released(null, false))
    ids.push(s.turnId)
    const i = await end('key-sig03', 'c3', [])
    ids.push(i.turnId)
    h.core.interrupt(i.turnId, { kind: 'person', memberId: MEMBER })
    h.push(i.turnId, ev.started(), ev.finished('error_during_execution'), ev.released({ mainEntries: 2, lastUuid: 'u', lastUuidIndex: 1 }))
    const cap = ok(await h.submit('c4', 'key-sig04'))
    await settle()
    h.usage.extendRefusal = 'cap_reached'
    void h.core.admitModelCall(cap.turnId, 'c1', { model: 'claude-sonnet-5-6', inputTokens: 1, maxTokens: 1, modifiers: {}, micro: 900_000 })
    await settle()
    h.push(cap.turnId, ev.released(null, false))
    ids.push(cap.turnId)
    ids.push((await end('key-sig05', 'c5', [ev.started(), ev.failed('sdk_error'), ev.released(null, true)])).turnId)
    expect(ids.map(id => h.turn(id)).map(t => [t.state, t.outcome, t.failure])).toEqual([
      ['ended', 'done', null], ['ended', 'stopped', null], ['ended', 'interrupted', null], ['ended', 'failed', 'cap_reached'],
      ['ended', 'failed', 'sdk_error'],
    ])
    // 1 of 5 is 20%: not over it. The sdk_error chat ended damaged (the query ran, no checkpoint).
    expect(h.core.runsHealth(0)).toEqual({ ...green, failures: { ok: true, detail: '1 of 5 failed in the last hour' }, damaged: { ok: false, detail: '1 damaged in 24 h' } })
    await end('key-sig06', 'c6', [ev.started(), ev.failed('store'), ev.released(null, false)])
    expect(h.core.runsHealth(2).failures).toEqual({ ok: false, detail: '2 of 6 failed in the last hour' })
    expect(h.core.runsHealth(2).quarantined).toEqual({ ok: false, detail: '2 quarantined' })
    // An hour and a day later the failures and the damage age out.
    h.clock.now += 24 * 3600 * SEC + 1
    expect(h.core.runsHealth(0)).toEqual(green)
  }))

  // #159 round 1 (Opus F8, Sonnet L5): an admin switching a model off and a brand busy at its cap aren't failures, and
  // the ratio needs at least 5 turns in the hour.
  // #159 round 1 (Opus F8, Sonnet L5) and round 2 (Opus high): an admin switching a model off and a brand busy at its cap
  // aren't failures; red at 3 failures in the hour whatever the volume (a total outage at low volume), and over 20% once
  // at least 5 turns ended.
  it('runs_failed: red at 3 failures or over 20% of 5+ turns; model_off and budget_busy left out', () => inAgent(async h => {
    let n = 0
    const key = () => `key-rf${String(++n).padStart(3, '0')}`
    const failSdk = async () => {
      const t = ok(await h.submit(`f${n + 1}`, key()))
      await settle()
      h.push(t.turnId, ev.started(), ev.failed('sdk_error'), ev.released(null, false))
      await settle()
    }
    const succeed = async () => {
      const t = ok(await h.submit(`f${n + 1}`, key()))
      await settle()
      h.push(t.turnId, ...fullAnswer('fine', 2))
      await settle()
    }
    const failOff = async () => {
      h.modelsOff.add('sonnet')
      ok(await h.submit(`f${n + 1}`, key()))
      await settle()
      h.modelsOff.delete('sonnet')
    }
    const failBusy = async () => {
      const t = ok(await h.submit(`f${n + 1}`, key()))
      await settle()
      h.usage.extendRefusal = 'held'
      void h.core.admitModelCall(t.turnId, 'x1', { model: 'claude-sonnet-5-6', inputTokens: 1, maxTokens: 1, modifiers: {}, micro: 900_000 })
      await settle()
      h.usage.extendRefusal = null
      h.push(t.turnId, ev.released(null, false))
      await settle()
    }
    const hour = async (fails: number, oks: number) => {
      h.clock.now += 3_600_001
      for (let i = 0; i < fails; i++) await failSdk()
      for (let i = 0; i < oks; i++) await succeed()
      return h.core.runsHealth(0).failures
    }
    expect(await hour(3, 0)).toEqual({ ok: false, detail: '3 of 3 failed in the last hour' })
    expect(await hour(2, 2)).toEqual({ ok: true, detail: '2 of 4 failed in the last hour' })
    expect(await hour(4, 0)).toEqual({ ok: false, detail: '4 of 4 failed in the last hour' })
    expect(await hour(1, 4)).toEqual({ ok: true, detail: '1 of 5 failed in the last hour' })
    expect(await hour(2, 3)).toEqual({ ok: false, detail: '2 of 5 failed in the last hour' })
    expect(await hour(2, 8)).toEqual({ ok: true, detail: '2 of 10 failed in the last hour' })
    // A new hour: 1 sdk_error, 2 model_off, 2 budget_busy → 1 of 5 failed (20%, not over).
    h.clock.now += 3_600_001
    await failSdk()
    await failOff()
    await failOff()
    await failBusy()
    await failBusy()
    expect(h.turns().filter(t => t.ended_at_ms !== null && t.ended_at_ms >= h.clock.now - 3_600_000).map(t => t.failure).sort())
      .toEqual(['budget_busy', 'budget_busy', 'model_off', 'model_off', 'sdk_error'])
    expect(h.core.runsHealth(0).failures).toEqual({ ok: true, detail: '1 of 5 failed in the last hour' })
  }))

  it('a turn the watchdog should have ended is stuck', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-stk01'))
    await settle()
    // No alarm runs (the watchdog is down): 45 minutes of turn life + 5 minutes of slack are past.
    h.clock.now += 50 * 60 * SEC + 1
    expect(h.core.runsHealth(0).stuck).toEqual({ ok: false, detail: '1 stuck' })
    h.sql.exec("UPDATE turns SET state = 'starting', starting_deadline_ms = ? WHERE turn_id = ?", h.clock.now - 5 * 60 * SEC, a.turnId)
    expect(h.core.runsHealth(0).stuck).toEqual({ ok: true, detail: '0 stuck' })
    h.clock.now += 1
    expect(h.core.runsHealth(0).stuck).toEqual({ ok: false, detail: '1 stuck' })
  }))
})
