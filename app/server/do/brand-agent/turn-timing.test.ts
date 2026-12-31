// A turn's timing record (turn-timing.ts): the start chain's steps on `turn.live`, and the record on `turn.finished`.
// Ways it can go wrong: a step's number measures another step, or a test seam's wait; the record carries an id or any
// text; the runner's tool ids never reach the trace's step rows; the rest of the turn is spread over the parts instead of
// reported as `unaccounted_ms`; a runner that sent no timing (v9) breaks the record; or timing adds a wait (a method that
// returns a promise); or the steps of a start that ran side by side are summed as if they ran in a row, so
// `unaccounted_ms` goes below what really went unaccounted.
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
  reconnects: 1,
  tools_removed: 'tool_changed',
}

/**
 * Each step moves the clock by its own amount (reserve 30, mint 5, place 200), and each test seam by 1000, which no
 * step may count as its own. The model check, the skills read and the actions read don't move it: 0 each, but for the
 * skills read, which is still in flight while the start hold beside it takes its seam and its call: 1030.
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
      'inhouse.t.model_check_ms': 0, 'inhouse.t.actions_ms': 0, 'inhouse.t.reserve_ms': 30, 'inhouse.t.skills_ms': 1_030,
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
      start: { model_check_ms: 0, actions_ms: 0, reserve_ms: 30, skills_ms: 1_030, mint_ms: 5, place_ms: 200 },
      container: { marks: CONTAINER.marks, sdk: CONTAINER.sdk, tools: [{ at: 900, ms: 450, audit_ms: 20 }], reconnects: 1, tools_removed: 'tool_changed' },
      // One placement, begun once every seam and step before it had passed; this pool keeps no note of the runners it asked.
      placements: [{ at_ms: 5_035, ms: 200, outcome: 'admitted', tries: [] }],
      model_calls: [CALL],
      // The runner wrote its skills: a process of its own.
      ready: 'cold',
      // A start says what became of its chat's `prepare`: no signal reached the object.
      prestart: 'none',
      // 7735 less the steps (the model and prompt reads and the start hold side by side, with their three seams and the
      // hold's 30: 3030 of wall time; mint and place in a row: 205) less the container's run from user to end (1990):
      // the trip back.
      unaccounted_ms: 2_510,
    })
    expect(TurnTimingSchema.safeParse(timing).success).toBe(true)
    // Numbers only, but for fixed codes (here the kept process's fresh-start reason, what served the turn and the prepare's outcome): no other string in the record.
    expect(JSON.stringify(timing).match(/"[^"]*":\s*"[^"]*"/g)).toEqual(['"tools_removed":"tool_changed"', '"outcome":"admitted"', '"ready":"cold"', '"prestart":"none"'])
    // The tool's real length and its audit's wait went onto its step's trace row, by its tool_use id.
    const row = h.sql.exec<{ ms: number; audit_ms: number }>(
      "SELECT json_extract(json, '$.ms') AS ms, json_extract(json, '$.audit_ms') AS audit_ms FROM turn_trace WHERE turn_id = ? AND json_extract(json, '$.id') = 'tu_1'", a.turnId).one()
    expect({ ...row }).toEqual({ ms: 450, audit_ms: 20 })
  }))

  it('a start that waited in the placement queue names the wait: each placement, their sum and the time between them', () => inAgent(async h => {
    clocked(h)
    h.pool.placeAnswer = { queued: true }
    h.pool.takePlacement = () => ({ tries: [{ runner: 0, answer: 'placement_error', ms: 150, cold: true, why: 'the container stopped before it answered /protocol' }], queuedWhy: 'no_runner' })
    const a = await h.submit('c1', 'key-timing-queue')
    if (!('turnId' in a)) throw new Error(`not admitted: ${JSON.stringify(a)}`)
    await settle()
    expect(h.turn(a.turnId).pool_queued).toBe(1)
    // The queue hands the turn back 5 s later, and this time a runner takes it.
    h.clock.now += 5_000
    h.pool.placeAnswer = { admitted: 'runner-0' }
    h.pool.takePlacement = () => ({ tries: [{ runner: 0, answer: 'accepted', ms: 180, cold: true }] })
    await h.core.retryPlacement(a.turnId)
    h.push(a.turnId, ev.started(), finished())
    await settle()
    const timing = recordOf(h, a.runId)
    // The second placement pays the mint and place seams again (1000 each) and its own mint (5) before it begins.
    expect(timing.placements).toEqual([
      { at_ms: 5_035, ms: 200, outcome: 'queued', queued_why: 'no_runner', tries: [{ runner: 0, answer: 'placement_error', ms: 150, cold: true, why: 'the container stopped before it answered /protocol' }] },
      { at_ms: 12_240, ms: 200, outcome: 'admitted', tries: [{ runner: 0, answer: 'accepted', ms: 180, cold: true }] },
    ])
    expect(timing.start).toMatchObject({ place_ms: 400, place_queue_ms: 7_005 })
    expect(timing.start_ms).toBe(12_440)
    // The wait is a named step now, so none of it is left unaccounted: only the first attempt's two seams are.
    expect(timing.unaccounted_ms).toBe(2_000)
    expect(TurnTimingSchema.parse(timing)).toEqual(timing)
  }))

  it.each<[string, Partial<RunTiming>, object]>([
    ['a session started ahead', { marks: { user: 10, spawn: 12 }, spare: true }, { ready: 'ahead' }],
    ["the chat's kept session", { marks: { user: 10, spawn: 12 } }, { ready: 'kept' }],
    ['neither, and why', { marks: { user: 10, skills_write: 12, spawn: 300 }, cold_why: 'displaced' }, { ready: 'cold', container: { cold_why: 'displaced' } }],
  ])('says what served the turn: %s', (_what, half, says) => inAgent(async h => {
    const a = await liveTurn(h)
    h.push(a.turnId, ev.started(), finished({ sdk: {}, tools: [], marks: {}, ...half }))
    await settle()
    const timing = recordOf(h, a.runId)
    expect(timing).toMatchObject(says)
    expect(TurnTimingSchema.parse(timing)).toEqual(timing)
  }))

  it('a run that never got as far as a process says nothing served it', () => inAgent(async h => {
    const a = await liveTurn(h)
    h.push(a.turnId, ev.started(), finished({ sdk: {}, tools: [], marks: { user: 10 } }))
    await settle()
    expect(recordOf(h, a.runId)).not.toHaveProperty('ready')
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
    expect(timing).toMatchObject({ turn_ms: 7_735, model_calls: [], unaccounted_ms: 7_735 - 3_030 - 205 })
    const json = h.sql.exec<{ json: string }>("SELECT json FROM turn_trace WHERE turn_id = ? AND json_extract(json, '$.id') = 'tu_1'", a.turnId).one().json
    expect(JSON.parse(json)).not.toHaveProperty('ms')
  }))
})

describe('a turn that ends session_crashed says how', () => {
  const EXIT: RunTiming = {
    marks: { user: 10, skills_write: 12, spawn: 300, end: 2_000 },
    sdk: {},
    tools: [],
    exit: { code: 1, signal: null, exit_ms: 1_990, channel_closed_ms: 1_990, killed_ms: null, last_line_ms: 1_400, lines: 2, last_kind: 2, stderr_bytes: 812, stdout_bytes: 0, mem_available_bytes: 1_000_000, mem_total_bytes: 4_000_000 },
  }

  it("a held end (nothing shown yet, then released with the query run): its turn.finished carries the runner's record and the exit", () => inAgent(async h => {
    const a = await liveTurn(h)
    h.push(a.turnId, ev.started(), { ...ev.failed('session_crashed'), timing: EXIT } as RunEventBody)
    expect(h.events(a.runId).find(e => e.type === 'turn.finished')).toBeUndefined()
    h.push(a.turnId, ev.released(null, true))
    await settle()
    const timing = recordOf(h, a.runId)
    expect(h.events(a.runId).find(e => e.type === 'turn.finished')).toMatchObject({ outcome: 'failed', reason: 'session_crashed' })
    expect(timing.container).toEqual({ marks: EXIT.marks, sdk: {}, tools: [], exit: EXIT.exit })
    expect(timing).not.toHaveProperty('ended_by')
    expect(TurnTimingSchema.safeParse(timing).success).toBe(true)
    // Its fixed codes aside (what served it, the prepare's outcome, how its placement ended), the record is numbers.
    expect(timing.placements).toEqual([{ at_ms: 0, ms: 0, outcome: 'admitted', tries: [] }])
    expect(JSON.stringify({ ...timing, ready: undefined, prestart: undefined, placements: undefined })).not.toMatch(/"[^"]*":\s*"/)
  }))

  it('the server ending it itself: a record naming why, with no runner half', () => inAgent(async h => {
    const a = await liveTurn(h)
    h.pool.runnerTurns.set('runner-0', [a.turnId])
    h.core.containerExited('runner-0', 1, true)
    await settle()
    const timing = recordOf(h, a.runId)
    expect(h.events(a.runId).find(e => e.type === 'turn.finished')).toMatchObject({ outcome: 'failed', reason: 'session_crashed' })
    expect(timing).toMatchObject({ ended_by: 'container_exited', model_calls: [] })
    expect(timing).not.toHaveProperty('container')
    expect(TurnTimingSchema.safeParse(timing).success).toBe(true)
  }))
})

describe('a start placed more often than the record lists', () => {
  it('keeps the first seven and the last, which is the one that took the turn', () => {
    const t = new TurnTimings()
    t.begin('t1')
    for (let i = 0; i < 11; i++) t.placement('t1', i * 5_000, i * 5_000 + 100, 0, { outcome: 'queued', queued_why: 'chat_live', tries: [] })
    t.placement('t1', 55_000, 55_200, 0, { outcome: 'admitted', tries: [{ runner: 0, answer: 'accepted', ms: 180, cold: false }] })
    const timing = t.take('t1', 0, 55_200, 56_000, undefined)
    expect(timing.placements).toHaveLength(8)
    expect(timing.placements!.map(p => p.at_ms)).toEqual([0, 5_000, 10_000, 15_000, 20_000, 25_000, 30_000, 55_000])
    expect(timing.placements!.at(-1)).toMatchObject({ outcome: 'admitted', ms: 200 })
    // Every placement still counts in the two sums.
    expect(timing.start).toMatchObject({ place_ms: 1_300, place_queue_ms: 53_900 })
  })
})

describe('start steps that ran side by side', () => {
  const SIX = ['files', 'model_check', 'prompt', 'facts', 'actions', 'skills'] as const

  /** Six steps of 100 ms each, claimed at 0 and live at `liveAt`; the turn ends at 2_600 with no container part. */
  function record(join: boolean, liveAt: number): TurnTiming {
    const t = new TurnTimings()
    t.begin('t1')
    for (const step of SIX) t.step('t1', step, 100)
    if (join) t.joined('t1', SIX, 100)
    return t.take('t1', 0, liveAt, 2_600, undefined)
  }

  it('count the join once; each step keeps its own number', () => {
    const joined = record(true, 100)
    expect(joined.start).toEqual({ files_ms: 100, model_check_ms: 100, prompt_ms: 100, facts_ms: 100, actions_ms: 100, skills_ms: 100 })
    // 2600 less the 100 ms the six took together, not less their 600.
    expect(joined.unaccounted_ms).toBe(2_500)
  })

  it('without a join, the steps are summed as before', () => {
    expect(record(false, 600).unaccounted_ms).toBe(2_000)
  })

  it('a step outside the join counts on top of it, and a new attempt forgets the join', () => {
    const t = new TurnTimings()
    t.begin('t1')
    t.step('t1', 'model_check', 100)
    t.step('t1', 'skills', 100)
    t.joined('t1', ['model_check', 'skills'], 100)
    t.step('t1', 'reserve', 30)
    expect(t.take('t1', 0, 130, 1_000, undefined).unaccounted_ms).toBe(1_000 - 100 - 30)
    t.begin('t2')
    t.joined('t2', ['skills'], 100)
    t.begin('t2')
    t.step('t2', 'skills', 40)
    expect(t.take('t2', 0, 40, 1_000, undefined).unaccounted_ms).toBe(1_000 - 40)
  })

  // Four reads that each take 100 ms of a clock that moves only when a read ends: side by side 100 ms pass, in a row 400.
  for (const parallel of [true, false]) {
    it(`a turn's reads ${parallel ? 'side by side' : 'in a row'}: the unaccounted time is the turn less its start's wall time`, async () => {
      let held!: Harness
      const takes100 = async (): Promise<void> => {
        const from = held.clock.now
        await Promise.resolve()
        held.clock.now = Math.max(held.clock.now, from + 100)
      }
      await inAgent(async h => {
        held = h
        h.core.startParallel = parallel
        const a = await liveTurn(h)
        h.push(a.turnId, ev.started())
        h.clock.now += 2_500
        h.push(a.turnId, finished())
        await settle()
        const timing = recordOf(h, a.runId)
        expect(timing.start).toEqual({ model_check_ms: 100, prompt_ms: 100, facts_ms: 100, skills_ms: 100, actions_ms: 0, reserve_ms: 0, mint_ms: 0, place_ms: 0 })
        expect(timing.start_ms).toBe(parallel ? 100 : 400)
        expect(timing.unaccounted_ms).toBe(2_500)
      }, {
        modelUsable: async ids => { await takes100(); return ids.map(() => true) },
        systemPrompt: async () => { await takes100(); return { text: 'built', version: 3 } },
        turnFacts: async () => { await takes100(); return { timeZone: 'Europe/London', role: 'member' as const } },
        brandSkills: async () => { await takes100(); return [] },
      })
    })
  }
})

describe('timing adds no wait', () => {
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
