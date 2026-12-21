// A routine's run that a rollout cut (the platform's SIGTERM to its runner: an un-asked `failed stopped` after the
// query ran) runs once more instead of ending, its chat never marked damaged and its end task fired once, with the
// re-run's own end. Ways it can fail, written down first:
//  1. the cut ends the turn `failed session_crashed`, so the routine's run reads failed and the chat is `damaged` (a red
//     `session_damaged` signal for a day), whichever way the attempt's end arrives (`released`, the watchdog, the exit);
//  2. a real failure is re-run too: a session that crashed by itself (`session_crashed`), a person's turn, a second cut,
//     or a run that made a call that can propose a write (a re-run could write twice).
import { describe, expect, it } from 'vitest'
import type { SendTurnResult } from '../../../shared/contract/runs.ts'
import { MIN, ev, fullAnswer, inAgent, settle } from '../../testing/brand-agent/core-harness.ts'
import type { Harness } from '../../testing/brand-agent/core-harness.ts'
import type { InternalSubmit, Refusal } from './ports.ts'
import type { TaskHandler } from './scheduler.ts'
import { internalSubmit } from './task-ops.ts'
import { CODE_RUN_TOOL, recordInvocation } from './invocations.ts'

const testEnd: TaskHandler = async () => ({ done: true })
const inRoutines = (fn: (h: Harness) => Promise<void>) => inAgent(fn, { handlers: { 'test-end': testEnd } })

const ok = (r: SendTurnResult | Refusal): SendTurnResult => {
  if ('refused' in r) throw new Error(`refused ${JSON.stringify(r.refused)}`)
  return r
}

/** A routine's submit: the system member, an end task, as server/routines/render.ts sends it. */
function routine(h: Harness, key: string): Promise<SendTurnResult | Refusal> {
  const t: InternalSubmit = {
    chatId: `rc-${key}`, by: { kind: 'service', memberId: 'm_system' }, model: 'claude-sonnet-5-6', pickerId: 'sonnet', effort: 'medium',
    sideModel: 'claude-haiku-5-5', maxTurns: 25, webFetchDomains: null, onEnd: { kind: 'test-end', id: `test-end:${key}` },
    input: { clientTurnKey: key, text: 'check the store', priority: 'next', model: 'sonnet', attachments: [] },
  }
  return internalSubmit(h.core, h.sql, h.registry, t)
}

const ends = (h: Harness, a: SendTurnResult) =>
  h.events(a.runId).filter(e => (e.type === 'turn.finished' || e.type === 'turn.cancelled') && e.turnId === a.turnId)
const chat = (h: Harness, chatId: string) =>
  h.sql.exec<{ session: string; damaged_at_ms: number | null }>('SELECT session, damaged_at_ms FROM chat_state WHERE chat_id = ?', chatId).one()
const endTask = (h: Harness, key: string) =>
  h.sql.exec<{ payload_json: string }>('SELECT payload_json FROM due_tasks WHERE id = ?', `test-end:${key}`).toArray().map(r => JSON.parse(r.payload_json) as Record<string, unknown>)

/** The run's work so far, then the platform's SIGTERM: the runner interrupts, flushes and ends it `failed stopped`. */
const cutMidRun = [ev.started(), ev.tool('Read'), ev.text('reading the orders'), ev.failed('stopped')]

describe('a routine run cut by a rollout runs once more (the platform stop after the query ran)', () => {
  it('released with no checkpoint: no failed end, the chat not damaged, placed again, and the re-run is the run\'s end', () => inRoutines(async h => {
    const a = ok(await routine(h, 'cut01'))
    await settle()
    h.push(a.turnId, ...cutMidRun, ev.released(null, true))
    await settle()
    expect(ends(h, a)).toEqual([])
    expect(endTask(h, 'cut01')).toEqual([])
    expect(chat(h, 'rc-cut01')).toMatchObject({ damaged_at_ms: null })
    expect(chat(h, 'rc-cut01').session).not.toBe('damaged')
    expect(h.placed()).toEqual([a.turnId, a.turnId])
    expect(h.turn(a.turnId)).toMatchObject({ requeues: 1, outcome: null })
    h.push(a.turnId, ...fullAnswer('3 things found', 2))
    await settle()
    expect(ends(h, a)).toEqual([expect.objectContaining({ type: 'turn.finished', outcome: 'done' })])
    expect(endTask(h, 'cut01')).toEqual([expect.objectContaining({ turnId: a.turnId, outcome: 'done', failure: null })])
    expect(chat(h, 'rc-cut01')).toMatchObject({ session: 'resumable', damaged_at_ms: null })
  }))

  it('the runner\'s release never comes (the watchdog finds the turn gone from it): placed again, the chat not damaged', () => inRoutines(async h => {
    const a = ok(await routine(h, 'cut02'))
    await settle()
    h.push(a.turnId, ...cutMidRun)
    h.pool.statusAnswer = { state: 'unknown', containerGone: true }
    await h.tick(2 * MIN)
    expect(ends(h, a)).toEqual([])
    expect(h.turn(a.turnId)).toMatchObject({ requeues: 1 })
    expect(chat(h, 'rc-cut02').session).not.toBe('damaged')
  }))

  it('the container exits before the runner\'s release came: placed again, the chat not damaged', () => inRoutines(async h => {
    const b = ok(await routine(h, 'cut03'))
    await settle()
    h.pool.runnerTurns.set('runner-0', [b.turnId])
    h.push(b.turnId, ...cutMidRun)
    h.core.containerExited('runner-0', 1, true)
    await settle()
    expect(ends(h, b)).toEqual([])
    expect(h.turn(b.turnId)).toMatchObject({ requeues: 1 })
    expect(chat(h, 'rc-cut03').session).not.toBe('damaged')
  }))

  it('a second cut on the re-run ends it as before: failed session_crashed, the chat damaged, no third attempt', () => inRoutines(async h => {
    const a = ok(await routine(h, 'cut04'))
    await settle()
    h.push(a.turnId, ...cutMidRun, ev.released(null, true))
    await settle()
    h.push(a.turnId, ...cutMidRun, ev.released(null, true))
    await settle()
    expect(ends(h, a)).toEqual([expect.objectContaining({ type: 'turn.finished', outcome: 'failed', reason: 'session_crashed' })])
    expect(endTask(h, 'cut04')).toEqual([expect.objectContaining({ outcome: 'failed', failure: 'session_crashed' })])
    expect(chat(h, 'rc-cut04').session).toBe('damaged')
    expect(h.placed()).toEqual([a.turnId, a.turnId])
  }))
})

describe('a real failure still fails (never re-run)', () => {
  it('a session that crashed by itself after the query ran: failed session_crashed, damaged, placed once', () => inRoutines(async h => {
    const a = ok(await routine(h, 'crash'))
    await settle()
    h.push(a.turnId, ev.started(), ev.tool('Read'), ev.failed('session_crashed'), ev.released(null, true))
    await settle()
    expect(ends(h, a)).toEqual([expect.objectContaining({ type: 'turn.finished', outcome: 'failed', reason: 'session_crashed' })])
    expect(endTask(h, 'crash')).toEqual([expect.objectContaining({ outcome: 'failed', failure: 'session_crashed' })])
    expect(chat(h, 'rc-crash').session).toBe('damaged')
    expect(h.placed()).toEqual([a.turnId])
  }))

  it('a cut run that made a call that can propose a write: ended as before, never written twice', () => inRoutines(async h => {
    const a = ok(await routine(h, 'wrote'))
    await settle()
    h.push(a.turnId, ev.started(), ev.tool('mcp__actions__shopify_update_product'))
    recordInvocation(h.sql, a.turnId, {
      hook: 'PreToolUse', toolName: 'mcp__actions__shopify_update_product', toolUseId: 'tu_1', decision: 'allow', input: {}, agentId: null,
      inputSha256: '44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a',
    }, h.clock.now)
    h.push(a.turnId, ev.failed('stopped'), ev.released(null, true))
    await settle()
    expect(ends(h, a)).toEqual([expect.objectContaining({ type: 'turn.finished', outcome: 'failed', reason: 'session_crashed' })])
    expect(chat(h, 'rc-wrote').session).toBe('damaged')
    expect(h.placed()).toEqual([a.turnId])
  }))

  it.each([
    ['a script that only read (its kept set proposes nothing)', '[]', true],
    // It may still be running at the hub and keep proposals after the re-run starts.
    ['a script cut before its set was kept', null, false],
    ['a script whose kept set proposes a write', '[{"tool":"shopify_update_product","args":{}}]', false],
  ])('a cut run that called code_run, %s: re-run only when its kept set proposes nothing', (_label, proposals, reruns) => inRoutines(async h => {
    const key = `cr${proposals === null ? 'cut' : proposals === '[]' ? 'read' : 'wrote'}`
    const a = ok(await routine(h, key))
    await settle()
    h.push(a.turnId, ev.started(), ev.tool(CODE_RUN_TOOL))
    recordInvocation(h.sql, a.turnId, {
      hook: 'PreToolUse', toolName: CODE_RUN_TOOL, toolUseId: 'tu_s', decision: 'allow', input: {}, agentId: null,
      inputSha256: '44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a',
    }, h.clock.now)
    if (proposals !== null) h.sql.exec("INSERT INTO script_runs (turn_id, tool_use_id, data_json, proposals_json, at_ms) VALUES (?, 'tu_s', '{}', ?, ?)", a.turnId, proposals, h.clock.now)
    h.push(a.turnId, ev.failed('stopped'), ev.released(null, true))
    await settle()
    expect(h.placed()).toEqual(reruns ? [a.turnId, a.turnId] : [a.turnId])
    expect(chat(h, `rc-${key}`).session === 'damaged').toBe(!reruns)
  }))

  it('a person\'s turn the platform stopped after it showed text: their try-again, as before', () => inRoutines(async h => {
    const a = ok(await h.submit('c1', 'key-cut-person'))
    await settle()
    h.push(a.turnId, ...cutMidRun, ev.released(null, true))
    await settle()
    expect(ends(h, a)).toEqual([expect.objectContaining({ type: 'turn.finished', outcome: 'failed', reason: 'session_crashed' })])
    expect(h.placed()).toEqual([a.turnId])
  }))
})
