// A turn's timing record (turn-timing.ts): the start chain's steps on `turn.live`, and the record on `turn.finished`.
// Ways it can go wrong: a step's number measures another step, or a test seam's wait; the record carries an id or any
// text; the runner's tool ids never reach the trace's step rows; the rest of the turn is spread over the parts instead of
// reported as `unaccounted_ms`; a runner that sent no timing (v9) breaks the record; or timing adds a wait (a method that
// returns a promise).
import { afterEach, describe, expect, it } from 'vitest'
import type { ModelCallTiming, TurnTiming } from '../../../shared/contract/runs.ts'
import { TurnTimingSchema } from '../../../shared/contract/runs.ts'
import type { RunEventBody, RunTiming } from '../../../shared/protocol/index.ts'
import { ev, inAgent, settle } from '../../testing/brand-agent/core-harness.ts'
import type { Harness } from '../../testing/brand-agent/core-harness.ts'
import { recordSpans, stopRecordingSpans } from '../../testing/trace.ts'
import { TurnTimings } from './turn-timing.ts'

afterEach(stopRecordingSpans)

const CALL: ModelCallTiming = { token_ms: 2, settings_ms: 3, count_ms: 0, room_ms: 0, admit_ms: 4, confirm_ms: 5, asked_max_tokens: 32_000 }
const CONTAINER: RunTiming = {
  marks: { user: 10, skills_write: 12, spawn: 300, restore: 320, sdk_init: 700, mcp_ready: 720, first_request: 745, first_delta: 1_600, first_text: 1_650, result: 1_900, save: 1_950, end: 2_000 },
  sdk: { ttft_ms: 900, time_to_request_ms: 25, duration_api_ms: 1_200 },
  tools: [{ id: 'tu_1', at: 900, ms: 450, audit_ms: 20 }],
}

/**
 * Each step moves the clock by its own amount (reserve 30, mint 5, place 200), and each test seam by 1000, which no
 * step may count. The model check, the skills read and the actions read don't move it: 0 each.
 */
function clocked(h: Harness): void {
  const reserve = h.usage.reserve.bind(h.usage)
  h.usage.reserve = async (...a) => ((h.clock.now += 30), reserve(...a))
  const mint = h.tokens.mint.bind(h.tokens)
  h.tokens.mint = async (...a) => ((h.clock.now += 5), mint(...a))
  const place = h.pool.place.bind(h.pool)
  h.pool.place = async (...a) => ((h.clock.now += 200), place(...a))
  h.core.beforeStep = async () => void (h.clock.now += 1_000)
}

const finished = (timing?: RunTiming): RunEventBody => ({ ...ev.success(), ...(timing === undefined ? {} : { timing }) } as RunEventBody)

async function liveTurn(h: Harness): Promise<{ turnId: string; runId: string }> {
  const a = await h.submit('c1', 'key-timing')
  if (!('turnId' in a)) throw new Error(`not admitted: ${JSON.stringify(a)}`)
  await settle()
  expect(h.turn(a.turnId).state).toBe('live')
  return a
}

const recordOf = (h: Harness, runId: string): TurnTiming =>
  (h.events(runId).find(e => e.type === 'turn.finished') as { timing?: TurnTiming }).timing!

describe('the start chain on turn.live', () => {
  it('one number per step the start took, measured without its test seam; a step it skipped has none', () => inAgent(async h => {
    clocked(h)
    const rec = recordSpans()
    await liveTurn(h)
    const attrs = rec.one('turn.live').attrs
    expect(attrs).toMatchObject({
      'inhouse.t.model_check_ms': 0, 'inhouse.t.actions_ms': 0, 'inhouse.t.reserve_ms': 30, 'inhouse.t.skills_ms': 0,
      'inhouse.t.mint_ms': 5, 'inhouse.t.place_ms': 200,
    })
    // No attachments, a fixed prompt and no time line's facts: those steps never ran.
    for (const k of ['inhouse.t.files_ms', 'inhouse.t.prompt_ms', 'inhouse.t.facts_ms']) expect(attrs).not.toHaveProperty(k)
  }))
})

describe('the record on turn.finished', () => {
  it("a v10 runner's end: the start steps, its marks and tools without ids, each model call, and the rest as unaccounted", () => inAgent(async h => {
    clocked(h)
    const a = await liveTurn(h)
    h.push(a.turnId, ev.started(), ev.tool('Bash'))
    await h.core.releaseModelCall(a.turnId, 'c1', { usage: { inputTokens: 0, outputTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0, cacheReadTokens: 0, webSearches: 0, micro: 0 }, cut: false, timing: CALL })
    h.clock.now += 2_500
    h.push(a.turnId, finished(CONTAINER))
    await settle()
    const timing = recordOf(h, a.runId)
    // Claimed at submit; five seams (model, prompt, reserve, mint, place) at 1000 each plus 235 of steps until live.
    expect(timing).toEqual({
      turn_ms: 7_735, start_ms: 5_235,
      start: { model_check_ms: 0, actions_ms: 0, reserve_ms: 30, skills_ms: 0, mint_ms: 5, place_ms: 200 },
      container: { marks: CONTAINER.marks, sdk: CONTAINER.sdk, tools: [{ at: 900, ms: 450, audit_ms: 20 }] },
      model_calls: [CALL],
      // 7735 less the steps (235) less the container's run from user to end (1990): the seams and the trip back.
      unaccounted_ms: 5_510,
    })
    expect(TurnTimingSchema.safeParse(timing).success).toBe(true)
    // Numbers only: no string anywhere in the record.
    expect(JSON.stringify(timing)).not.toMatch(/"[^"]*":\s*"/)
    // The tool's real length and its audit's wait went onto its step's trace row, by its tool_use id.
    const row = h.sql.exec<{ ms: number; audit_ms: number }>(
      "SELECT json_extract(json, '$.ms') AS ms, json_extract(json, '$.audit_ms') AS audit_ms FROM turn_trace WHERE turn_id = ? AND json_extract(json, '$.id') = 'tu_1'", a.turnId).one()
    expect({ ...row }).toEqual({ ms: 450, audit_ms: 20 })
  }))

  it('a v9 runner sends no timing: the record has the start chain and no container part, and the step rows are as they were', () => inAgent(async h => {
    clocked(h)
    const a = await liveTurn(h)
    h.push(a.turnId, ev.started(), ev.tool('Bash'))
    h.clock.now += 2_500
    h.push(a.turnId, finished())
    await settle()
    const timing = recordOf(h, a.runId)
    expect(timing).not.toHaveProperty('container')
    expect(timing).toMatchObject({ turn_ms: 7_735, model_calls: [], unaccounted_ms: 7_735 - 235 })
    const json = h.sql.exec<{ json: string }>("SELECT json FROM turn_trace WHERE turn_id = ? AND json_extract(json, '$.id') = 'tu_1'", a.turnId).one().json
    expect(JSON.parse(json)).not.toHaveProperty('ms')
  }))
})

describe('timing adds no wait', () => {
  it('every method of TurnTimings answers at once (never a promise)', () => {
    const t = new TurnTimings()
    const answers: unknown[] = [
      t.begin('t1'), t.step('t1', 'reserve', 3), t.call('t1', CALL), t.startAttrs('t1'), t.take('t1', 0, 1, 2, undefined), t.drop('t1'),
    ]
    for (const a of answers) expect(typeof (a as { then?: unknown } | undefined)?.then).not.toBe('function')
  })

  it('holds no more than the turns it bounds, and an ended turn leaves nothing behind', () => {
    const t = new TurnTimings()
    for (let i = 0; i < 200; i++) t.step(`t${i}`, 'place', i)
    // The newest is kept, the oldest dropped.
    expect(t.startAttrs('t199')['inhouse.t.place_ms']).toBe(199)
    expect(t.startAttrs('t0')['inhouse.t.place_ms']).toBeUndefined()
    t.take('t199', 0, 0, 0, undefined)
    expect(t.startAttrs('t199')['inhouse.t.place_ms']).toBeUndefined()
  })
})
