// The routines signal (p4-w2.md section 11; test 12), on literal states. Ways it can fail: a stopped heartbeat stays
// green; a missed system routine stays green; a clean day goes red; a slot waiting on a question turns it red; a failing
// routine stays green, or one failure its routine already recovered from keeps it red for a day; a run that saved its
// result but couldn't read a tool (`incomplete`) counts as a failure, so a vendor's refusal fails a release's smoke.
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { SYSTEM_ROUTINE_DESCRIPTIONS, SYSTEM_ROUTINE_PROMPTS } from './prompts.ts'
import { routinesSignal } from './signal.ts'
import type { SlotRow } from './rows.ts'
import { BACKSTOP_MS } from './limits.ts'
import { MIN, addPerson, at, db, fresh, harness, insertRoutine, insertSlot, routine, setStage, setZone, slotsOf } from './test-kit.ts'

const CREATOR = 'm_w2_signal_creator'
const SIX = at('2026-06-01T10:00:00Z')

beforeAll(async () => {
  await addPerson(CREATOR)
  ;(SYSTEM_ROUTINE_PROMPTS as Record<string, string>)['test-signal-check'] = 'Run the check.'
  ;(SYSTEM_ROUTINE_DESCRIPTIONS as Record<string, string>)['test-signal-check'] = 'A test system routine.'
})
beforeEach(async () => {
  await fresh()
  await setZone('America/New_York')
  await setStage('Act')
})

describe('routinesSignal (test 12)', () => {
  it.each([
    ['no call', 'klaviyo', 'not_read', null, false],
    ['read Shopify but skipped Klaviyo', 'klaviyo', 'not_read', 'orders_search', true],
    ['Shopify returned 503', 'shopify', 'not_read', 'orders_search', true],
    ['paused only', 'klaviyo', 'paused', null, true],
    ['expired login', 'klaviyo', 'login_expired', null, true],
    ['unavailable', 'klaviyo', 'unavailable', null, true],
    // A script names no app it read: a run that only scripted tried none.
    ['only a script', 'shopify', 'not_read', 'code_run', false],
  ] as const)('incomplete with %s', async (_, tool, reason, called, ok) => {
    const r = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: SIX }))
    const slot = await insertSlot({
      routine_id: r.id, local_date: '2026-06-01', claimed_at_ms: SIX - MIN, turn_id: crypto.randomUUID(),
      failure: 'incomplete', skipped_tools_json: JSON.stringify([{ tool, reason }]),
    })
    if (called !== null) {
      await db.prepare(`INSERT INTO tool_calls (turn_id, n, chat_id, member_id, hook, tool, decision, input_bytes, input_sha256, at_ms)
        VALUES (?, 0, ?, 'm_system', 'PreToolUse', ?, 'allow', 1, 'x', ?)`)
        .bind(slot.turn_id, slot.chat_id, `mcp__apps__${called}`, SIX).run()
    }
    expect(await routinesSignal(db, SIX)).toEqual(ok ? { ok } : { ok, detail: '1 last run failed' })
  })

  it('a clean day is green: an ended run, a started one, a routine checked up to now', async () => {
    const h = harness()
    await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: SIX - MIN }))
    await h.tick(SIX)
    const [turn] = h.runs.turns.values()
    await h.end(turn, SIX + 5 * MIN)
    await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: SIX - MIN, hour: 6, minute: 3 }))
    await h.tick(SIX + 5 * MIN)
    expect(await routinesSignal(db, SIX + 6 * MIN)).toEqual({ ok: true })
  })

  it('a routine whose cursor is 16 minutes behind is red', async () => {
    await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: SIX - 16 * MIN }))
    expect(await routinesSignal(db, SIX)).toEqual({ ok: false, detail: '1 behind' })
    expect((await routinesSignal(db, SIX - MIN)).ok).toBe(true)
  })

  it('a missed morning-check (system routine) row is red; a team routine missing its time is not', async () => {
    const h = harness()
    const sys = await insertRoutine(routine({
      id: 'routine-test-signal', origin: 'system', prompt_ref: 'test-signal-check', need: 0, creator_id: 'm_system', checked_until_ms: SIX - 30 * MIN,
    }))
    await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: SIX - 30 * MIN }))
    await h.tick(SIX + 20 * MIN)
    expect((await slotsOf(sys.id)).map(s => s.state)).toEqual(['missed'])
    expect(await routinesSignal(db, SIX + 20 * MIN)).toEqual({ ok: false, detail: '1 system missed' })
  })

  it('a claimed row past its deadline is red', async () => {
    const h = harness()
    h.runs.refuse = () => ({ refused: { code: 'unavailable', reason: 'draining' } })
    await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: SIX - MIN }))
    await h.tick(SIX)
    await db.prepare('UPDATE routines SET checked_until_ms = ?').bind(SIX + 11 * MIN).run()
    expect(await routinesSignal(db, SIX + 11 * MIN)).toEqual({ ok: false, detail: '1 past deadline' })
  })

  it('an invalid zone stops deciding and is red', async () => {
    const h = harness()
    await setZone('Not/AZone')
    await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: SIX - MIN }))
    await h.tick(SIX)
    expect(h.runs.turns.size).toBe(0)
    const s = await routinesSignal(db, SIX)
    expect(s.ok).toBe(false)
    expect(s.detail).toContain('1 alarms')
  })

  it('a backstop lost (timeout) turns it red when it closes, 8 days after the start', async () => {
    const h = harness()
    const r = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: SIX - MIN }))
    await h.tick(SIX)
    await db.prepare('UPDATE routines SET enabled = 0 WHERE id = ?').bind(r.id).run()
    const [turn] = h.runs.turns.values()
    h.status.set(turn.chatId, { waiting: true, liveRunId: null })
    const late = SIX + 8 * 24 * 60 * MIN + MIN
    await h.tick(late)
    expect((await slotsOf(r.id)).map(s => [s.state, s.reason])).toEqual([['lost', 'timeout']])
    expect(await routinesSignal(db, late)).toEqual({ ok: false, detail: '1 last run failed' })
  })

  it('an end with not_connected (W3\'s quiet case) stays green; another failure is red', async () => {
    const h = harness()
    await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: SIX - MIN }))
    await h.tick(SIX)
    const [turn] = h.runs.turns.values()
    await h.end(turn, SIX + 5 * MIN, { outcome: 'done', failure: 'not_connected' })
    expect(await routinesSignal(db, SIX + 6 * MIN)).toEqual({ ok: true })
    await db.prepare("UPDATE routine_slots SET failure = 'run_failed'").run()
    expect(await routinesSignal(db, SIX + 6 * MIN)).toEqual({ ok: false, detail: '1 last run failed' })
  })
})

// A routine's finished runs, oldest claim first, each `[kind, hours before now]`: `ok` ended clean, `quiet` ended
// not_connected, `partial` ended incomplete (a valid result with a gap), `failed` ended with a failure, `lost` closed with no end, `internal` refused after thrown submits,
// `paused` refused while paused (not a run), `open` still started, `timeout` a backstop close happening now.
type Run = 'ok' | 'quiet' | 'partial' | 'failed' | 'lost' | 'internal' | 'paused' | 'open' | 'timeout'
const HOUR = 60 * MIN
const NOW = SIX + 3 * 24 * HOUR
const slotFor = (kind: Run): Partial<SlotRow> => {
  switch (kind) {
    case 'ok': return {}
    case 'quiet': return { failure: 'not_connected' }
    case 'partial': return { failure: 'incomplete' }
    case 'failed': return { failure: 'run_failed' }
    case 'lost': return { state: 'lost', reason: 'no_end', outcome: null, ended_at_ms: null }
    case 'internal': return { state: 'refused', reason: 'internal', outcome: null, started_at_ms: null, ended_at_ms: null }
    case 'paused': return { state: 'refused', reason: 'paused', outcome: null, started_at_ms: null, ended_at_ms: null }
    case 'open': return { state: 'started', outcome: null, ended_at_ms: null }
    case 'timeout': return { state: 'lost', reason: 'timeout', outcome: null, started_at_ms: NOW - BACKSTOP_MS, claimed_at_ms: NOW - BACKSTOP_MS, ended_at_ms: null }
  }
}

describe('a routine is failing only while its last run failed, or it failed 2+ times in 24 hours', () => {
  it.each<[string, Record<string, [Run, number][]>, string | null]>([
    ['one failure, then a success', { a: [['failed', 5], ['ok', 2]] }, null],
    ['a success, then the last run failed', { a: [['ok', 5], ['failed', 2]] }, '1 last run failed'],
    ['two failures in 24 hours, then a success', { a: [['failed', 20], ['lost', 10], ['ok', 2]] }, '1 failed 2+ times in 24h'],
    ['two failures over 24 hours old, the last run among them', { a: [['ok', 30], ['failed', 28], ['failed', 26]] }, null],
    ['one failure over 24 hours old and one recovered inside them', { a: [['failed', 30], ['failed', 5], ['ok', 2]] }, null],
    ['a lost last run', { a: [['ok', 5], ['lost', 2]] }, '1 last run failed'],
    ['a refused (internal) last run', { a: [['ok', 5], ['internal', 2]] }, '1 last run failed'],
    ['a not_connected end recovers like a success', { a: [['failed', 5], ['quiet', 2]] }, null],
    ['incomplete runs (a valid result with a tool it couldn\'t read) are no failure, last or repeated', { a: [['partial', 20], ['partial', 10], ['partial', 2]] }, null],
    ['an incomplete end recovers like a success', { a: [['failed', 5], ['partial', 2]] }, null],
    ['a paused refusal isn\'t a run, so it recovers nothing', { a: [['failed', 5], ['paused', 2]] }, '1 last run failed'],
    ['a run still open isn\'t finished, so it recovers nothing', { a: [['failed', 5], ['open', 2]] }, '1 last run failed'],
    ['a routine failing both ways counts once', { a: [['failed', 5], ['failed', 2]] }, '1 last run failed'],
    ['a backstop close after later runs succeeded', { a: [['timeout', 0], ['ok', 2]] }, null],
    ['a backstop close with no later success', { a: [['timeout', 0]] }, '1 last run failed'],
    ['another routine\'s success recovers nothing', { a: [['ok', 5], ['failed', 3]], b: [['ok', 1]] }, '1 last run failed'],
    ['several routines, each counted by its own runs', {
      a: [['failed', 6], ['ok', 3]],
      b: [['ok', 6], ['failed', 3]],
      c: [['failed', 8], ['internal', 6], ['ok', 3]],
      d: [['failed', 30], ['failed', 26]],
      e: [['ok', 4], ['lost', 2]],
    }, '2 last run failed, 1 failed 2+ times in 24h'],
  ])('%s', async (_, routines, detail) => {
    for (const [name, runs] of Object.entries(routines)) {
      const r = await insertRoutine(routine({ id: `rt_signal_${name}`, creator_id: CREATOR, checked_until_ms: NOW }))
      for (const [kind, hoursAgo] of runs) {
        await insertSlot({ routine_id: r.id, local_date: '2026-06-01', claimed_at_ms: NOW - hoursAgo * HOUR, ...slotFor(kind) })
      }
    }
    expect(await routinesSignal(db, NOW)).toEqual(detail === null ? { ok: true } : { ok: false, detail })
  })
})
