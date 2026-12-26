// When a start may take its chat's kept session process (src/session/keep.ts). Ways it could fail, written first:
// - a setting the kept process was launched with (a model, a ceiling, a skill, a field added later) changes and the
//   kept process serves the start anyway, with the old setting;
// - a start whose transcript isn't the one the kept process holds (another checkpoint, a requeue after a lost turn,
//   another session) takes it;
// - a start takes it though the Worker's switch is off (no `keepSession`), or from a process past its turn or age cap;
// - a start takes it with less than a full per-turn ceiling left under the query's own budget, so the SDK cuts the turn
//   earlier than a fresh process would.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { RunStartFields, RunTiming } from '../../../shared/protocol/index.ts'
import type { RunConfig } from '../../src/protocol/local.ts'
import { KEEP_BUDGET_TURNS, KEEP_MAX_AGE_MS, KEEP_MAX_TURNS, KEEP_MIN_LEFT_MS, keepable, keptAfterTurn, launchDiff, launchKey, takeRefusal, type KeptState } from '../../src/session/keep.ts'
import { runStart } from '../run/support/root-client.ts'

const SID = '7b0f8f0e-2a8c-4f4e-9d36-0c1c7f6b2a11'
const CHECKPOINT = { mainEntries: 12, lastUuid: 'u12', lastUuidIndex: 11 }
const PROTOCOL = 11
const NOW = 1_000_000

function config(over: Partial<RunConfig> = {}): RunConfig {
  const { runToken: _, ...c } = runStart({ chatId: 'chat-k', sessionId: SID, resume: true, expect: { ...CHECKPOINT }, prompt: 'next', keepSession: true, ...over })
  return c as RunConfig
}

function keptFor(c: RunConfig, over: Partial<KeptState> = {}): KeptState {
  return { sessionId: c.sessionId, launch: launchKey(c, PROTOCOL), checkpoint: { ...CHECKPOINT }, spentUsd: 0.4, capUsd: c.maxBudgetUsd * KEEP_BUDGET_TURNS, turns: 1, bornAt: NOW - 60_000, lists: {}, ...over }
}

/** The run config's fields that belong to the turn: they may differ between a kept process's turns. */
// `keepSession` is the Worker's switch, read on every start (its absence refuses the take, `keepable`): not a launch field,
// so a kept process's own start never has to match it. `live` is the Worker's `STREAM_LIVE` switch, per start the same way.
// `noFiles` is what the chat held when this turn was placed: a later turn's may differ.
const TURN_FIELDS = new Set(['runId', 'prompt', 'attachments', 'resume', 'expect', 'titleFrom', 'keepSession', 'live', 'toolStamp', 'noFiles'])

describe('takeRefusal', () => {
  it('takes the kept process for the chat’s next message on the same launch and checkpoint', () => {
    const first = config({ runId: 'r1', prompt: 'hello' })
    const next = config({ runId: 'r2', prompt: 'and then', attachments: [], titleFrom: 'and then' })
    expect(takeRefusal(keptFor(first), next, PROTOCOL, NOW)).toBeNull()
  })

  it('every field of the start but the turn’s own is part of the launch, a field added later included', () => {
    // From the schema itself: a field added to the start is checked here without this test changing.
    const launchFields = Object.keys(RunStartFields.shape).filter((k) => k !== 'runToken' && !TURN_FIELDS.has(k))
    expect(launchFields).toEqual(expect.arrayContaining(['model', 'effort', 'systemPrompt', 'maxTurns', 'maxBudgetUsd', 'brandSkills', 'actions', 'fileCaps']))
    const base = config()
    for (const field of launchFields) {
      const changed = { ...base, [field]: { changed: field } } as RunConfig
      expect(launchKey(changed, PROTOCOL), field).not.toBe(launchKey(base, PROTOCOL))
    }
    for (const field of TURN_FIELDS) {
      const changed = { ...base, [field]: { changed: field } } as unknown as RunConfig
      expect(launchKey(changed, PROTOCOL), field).toBe(launchKey(base, PROTOCOL))
    }
    // Another protocol version with the Worker is another launch too.
    expect(launchKey(base, PROTOCOL + 1)).not.toBe(launchKey(base, PROTOCOL))
  })

  test.prop([
    fc.oneof(
      fc.record({ model: fc.constantFrom('claude-opus-5-6', 'claude-haiku-5-5') }),
      fc.record({ effort: fc.constantFrom('low', 'high') }),
      fc.record({ systemPrompt: fc.string({ minLength: 1, maxLength: 40 }) }),
      fc.record({ maxTurns: fc.integer({ min: 9, max: 500 }) }),
      // A different per-turn ceiling is a different launch (the query's budget was set from the first one).
      fc.record({ maxBudgetUsd: fc.double({ min: 1.01, max: 1000, noNaN: true }) }),
      fc.record({ webFetchDomains: fc.constant(['example.com']) }),
      fc.record({ webSearch: fc.boolean() }),
      fc.record({ actions: fc.boolean() }),
      fc.record({ sideModel: fc.constant('claude-sonnet-5-6') }),
      fc.record({ auditLate: fc.constant(true as const) }),
      fc.record({ fileCaps: fc.record({ maxFileBytes: fc.integer({ min: 1, max: 999_999 }), maxFilesPerTurn: fc.integer({ min: 1, max: 9 }), maxRestoreBytes: fc.constant(10_000_000), allowedTypes: fc.constant(['application/pdf']) }) }),
    ),
  ])('a changed setting starts a fresh process', (change) => {
    const first = config()
    const next = config({ runId: 'r2', ...change } as Partial<RunConfig>)
    expect(takeRefusal(keptFor(first), next, PROTOCOL, NOW)).toBe('another launch')
  })

  test.prop([fc.record({ mainEntries: fc.nat(40), lastUuid: fc.option(fc.constantFrom('u3', 'u12', 'u13')), lastUuidIndex: fc.option(fc.nat(40)) })])(
    'any checkpoint but the kept process’s own starts fresh',
    (expectAt) => {
      fc.pre(expectAt.mainEntries !== CHECKPOINT.mainEntries || expectAt.lastUuid !== CHECKPOINT.lastUuid || expectAt.lastUuidIndex !== CHECKPOINT.lastUuidIndex)
      expect(takeRefusal(keptFor(config()), config({ runId: 'r2', expect: expectAt }), PROTOCOL, NOW)).toBe('another checkpoint')
    },
  )

  it('a requeued turn starts fresh: the start after a lost turn expects the transcript before it, not the kept one', () => {
    // The kept process answered turn 2 (checkpoint 12). Turn 2's `released` never reached the Worker (a fence), so it
    // requeues turn 2 as a new attempt that expects the checkpoint turn 1 left (8): never the kept process.
    const requeue = config({ runId: 'r2-attempt-2', expect: { mainEntries: 8, lastUuid: 'u8', lastUuidIndex: 7 } })
    expect(takeRefusal(keptFor(config()), requeue, PROTOCOL, NOW)).toBe('another checkpoint')
    // A requeue of a turn whose session never got far enough to resume (a first turn) isn't a resume at all.
    expect(takeRefusal(keptFor(config()), config({ runId: 'r1-attempt-2', resume: false, expect: null }), PROTOCOL, NOW)).toBe('not a resume')
  })

  it('another session, a deferred call’s resume and a start with typed links never take it', () => {
    const kept = keptFor(config())
    expect(takeRefusal(kept, config({ sessionId: '0d6c1f8e-4b2a-4c1e-9a77-5e2b3c4d5e6f' }), PROTOCOL, NOW)).toBe('another session')
    expect(takeRefusal(kept, config({ prompt: '' }), PROTOCOL, NOW)).toBe('not keepable')
    expect(takeRefusal(kept, config({ webFetchTyped: ['https://example.com/a'] }), PROTOCOL, NOW)).toBe('not keepable')
    expect(keepable(config({ prompt: '' }))).toBe(false)
    expect(keepable(config())).toBe(true)
  })

  it('a start without the Worker\'s `keepSession` (its switch off) never takes it, and is never kept', () => {
    const off = config({ runId: 'r2', keepSession: undefined })
    expect(takeRefusal(keptFor(config()), off, PROTOCOL, NOW)).toBe('not keepable')
    expect(keepable(off)).toBe(false)
  })

  it(`a process that has run ${KEEP_MAX_TURNS} turns, or lived ${KEEP_MAX_AGE_MS / 60_000} minutes, starts fresh`, () => {
    expect([KEEP_MAX_TURNS, KEEP_MAX_AGE_MS]).toEqual([20, 30 * 60_000])
    const next = config({ runId: 'r2' })
    expect(takeRefusal(keptFor(config(), { turns: KEEP_MAX_TURNS - 1 }), next, PROTOCOL, NOW)).toBeNull()
    expect(takeRefusal(keptFor(config(), { turns: KEEP_MAX_TURNS }), next, PROTOCOL, NOW)).toBe('old')
    expect(takeRefusal(keptFor(config(), { bornAt: NOW - KEEP_MAX_AGE_MS + 1 }), next, PROTOCOL, NOW)).toBeNull()
    expect(takeRefusal(keptFor(config(), { bornAt: NOW - KEEP_MAX_AGE_MS }), next, PROTOCOL, NOW)).toBe('old')
  })

  it('a turn that reaches a cap is never parked; a fresh process counts its age from its spawn, not its first turn\'s end', () => {
    const c = config()
    const turn = { checkpoint: { ...CHECKPOINT }, costUsd: 0.2, spawnedAt: NOW - 1000, now: NOW, lists: {} }
    // A fresh process: one turn, born when it was spawned, its cap from this start's ceiling.
    expect(keptAfterTurn(undefined, c, PROTOCOL, turn)).toEqual({ ...keptFor(c, { spentUsd: 0.2, turns: 1, bornAt: NOW - 1000 }) })
    // Its first turn ran the whole age: ended, not parked (bornAt from the turn's end would have parked it).
    expect(keptAfterTurn(undefined, c, PROTOCOL, { ...turn, spawnedAt: NOW - KEEP_MAX_AGE_MS })).toBeNull()
    expect(keptAfterTurn(undefined, c, PROTOCOL, { ...turn, spawnedAt: NOW - KEEP_MAX_AGE_MS + 1 })).not.toBeNull()
    // A kept process keeps its first spawn time and counts on; its 20th turn ends it.
    const kept = keptFor(c, { turns: KEEP_MAX_TURNS - 2, bornAt: NOW - 5000 })
    expect(keptAfterTurn(kept, c, PROTOCOL, turn)).toMatchObject({ turns: KEEP_MAX_TURNS - 1, bornAt: NOW - 5000, spentUsd: expect.closeTo(0.6) })
    expect(keptAfterTurn({ ...kept, turns: KEEP_MAX_TURNS - 1 }, c, PROTOCOL, turn)).toBeNull()
    expect(keptAfterTurn({ ...kept, bornAt: NOW - KEEP_MAX_AGE_MS }, c, PROTOCOL, turn)).toBeNull()
  })

  it('a process with less than `minLeftMs` of its age left at a turn\'s end is not parked; without it, any age left will do', () => {
    const c = config()
    const turn = { checkpoint: { ...CHECKPOINT }, costUsd: 0.2, spawnedAt: NOW, now: NOW, lists: {} }
    const left = (ms: number) => keptFor(c, { bornAt: NOW - KEEP_MAX_AGE_MS + ms })
    expect(keptAfterTurn(left(KEEP_MIN_LEFT_MS + 1), c, PROTOCOL, { ...turn, minLeftMs: KEEP_MIN_LEFT_MS })).not.toBeNull()
    expect(keptAfterTurn(left(KEEP_MIN_LEFT_MS), c, PROTOCOL, { ...turn, minLeftMs: KEEP_MIN_LEFT_MS })).toBeNull()
    expect(keptAfterTurn(left(1), c, PROTOCOL, turn)).not.toBeNull()
  })

  test.prop([fc.double({ min: 0, max: 10, noNaN: true }), fc.double({ min: 0.01, max: 2, noNaN: true })])(
    'takes it only while a full per-turn ceiling is left under the query’s budget',
    (spentUsd, ceiling) => {
      const c = config({ maxBudgetUsd: ceiling })
      const kept = keptFor(c, { spentUsd })
      const refusal = takeRefusal(kept, config({ runId: 'r2', maxBudgetUsd: ceiling }), PROTOCOL, NOW)
      expect(refusal).toBe(spentUsd + ceiling <= ceiling * KEEP_BUDGET_TURNS ? null : 'budget')
    },
  )

  test.prop([fc.double({ min: 0, max: 10, noNaN: true }), fc.double({ min: 0, max: 10, noNaN: true }), fc.double({ min: 0.01, max: 2, noNaN: true })])(
    'a turn that leaves no full ceiling under the budget is never parked: the next start would only be refused for it',
    (spentUsd, costUsd, ceiling) => {
      const c = config({ maxBudgetUsd: ceiling })
      const after = keptAfterTurn(keptFor(c, { spentUsd }), c, PROTOCOL, { checkpoint: { ...CHECKPOINT }, costUsd, spawnedAt: NOW, now: NOW, lists: {} })
      const refused = takeRefusal(keptFor(c, { spentUsd: spentUsd + costUsd }), config({ runId: 'r2', maxBudgetUsd: ceiling }), PROTOCOL, NOW) === 'budget'
      expect(after === null).toBe(refused)
    },
  )
})

describe('launchDiff', () => {
  const differs = RunTiming.shape.launch_differs

  it('names the differing launch fields, sorted, and never a turn field', () => {
    const spare = launchKey(config(), PROTOCOL)
    expect(launchDiff(spare, config({ model: 'claude-other', systemPrompt: 'other', prompt: 'another message' }), PROTOCOL)).toBe('model,systemPrompt')
    expect(launchDiff(spare, config(), PROTOCOL)).toBe('unknown')
  })

  // A launch field named with a digit or an underscore, or more than 16 differing, would fail the Worker's strict parse
  // of the whole timing record: the names the Worker takes are kept, the rest left out.
  test.prop([fc.dictionary(fc.string({ minLength: 1, maxLength: 50 }), fc.integer(), { maxKeys: 40 })])(
    'whatever fields differ, the names it gives always parse as the record\'s launch_differs',
    (extra) => {
      const spare = launchKey(config(), PROTOCOL)
      const named = launchDiff(spare, { ...config(), ...extra } as RunConfig, PROTOCOL)
      expect(differs.safeParse(named).success, named).toBe(true)
    },
  )

  it('keeps the first 16 of the names the Worker takes, and leaves out the rest', () => {
    const letters = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`field${String.fromCharCode(97 + i)}`, i]))
    const named = launchDiff(launchKey(config(), PROTOCOL), { ...config(), ...letters, web_2: true, fieldZ9: 1 } as RunConfig, PROTOCOL).split(',')
    expect(named).toEqual(Object.keys(letters).sort().slice(0, 16))
  })
})
