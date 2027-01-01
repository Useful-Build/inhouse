// The routine tick on literal timelines. A real
// D1 (the migrated test D1), the reference fake of `runs.submit` (test-kit.ts) and an injected clock. Ways it can fail,
// written down first: a late slot runs under `skip`, or more than the newest runs under `catch_up`; a zone change runs a
// local date twice; a routine's turn runs as a person; a removed creator stops a routine; a team routine runs at Watch;
// a drain spins the alarm or starves rows; a slot waiting on a question is closed as lost or opens a second Run now; a
// submit goes into a trashed chat; a transient refusal ends a row, a final one doesn't, or `key_reused` is taken as final.
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { SYSTEM_ROUTINE_DESCRIPTIONS, SYSTEM_ROUTINE_PROMPTS } from './prompts.ts'
import { routinesSignal } from './signal.ts'
import { runNow } from './store.ts'
import { noticeReader } from '../notices/read.ts'
import { renderNotice } from '../notices/render.ts'
import { asksDeps } from '../do/brand-agent/compose.ts'
import { POKE_ID, TICK_ID } from './tick.ts'
import { MIN, addPerson, at, db, fresh, harness, insertRoutine, linesOf, routine, setSetting, setStage, setZone, slotsOf } from './test-kit.ts'

const CREATOR = 'm_w2_tick_creator'
// 2026-06-01 is a Monday; New York is on EDT (06:00 local = 10:00Z).
const D1 = '2026-06-01'
const six = (date: string) => at(`${date}T10:00:00Z`)

beforeAll(async () => {
  await addPerson(CREATOR)
  ;(SYSTEM_ROUTINE_PROMPTS as Record<string, string>)['test-system-check'] = 'Run the test system check.'
  ;(SYSTEM_ROUTINE_DESCRIPTIONS as Record<string, string>)['test-system-check'] = 'A test system routine.'
})
beforeEach(async () => {
  await fresh()
  await setZone('America/New_York')
})

describe('missed rules (test 5)', () => {
  it('an outage from 05:50 to 09:00 under skip: the 06:00 slot is missed, nothing runs', async () => {
    const h = harness()
    const r = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: six(D1) - 10 * MIN }))
    await h.tick(six(D1) + 180 * MIN)
    expect((await slotsOf(r.id)).map(s => [s.slot_key, s.state, s.reason])).toEqual([[`${r.id}|${D1}|06:00`, 'missed', 'late']])
    expect(h.runs.turns.size).toBe(0)
    expect((await linesOf(r.id)).map(l => [l.template, l.source_key])).toEqual([['routine_missed', `${r.id}|${D1}|06:00|missed`]])
  })

  it('the same outage under catch_up within 360 minutes: one run at 09:00', async () => {
    const h = harness()
    const r = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: six(D1) - 10 * MIN, missed: 'catch_up' }))
    await h.tick(six(D1) + 180 * MIN)
    const [s] = await slotsOf(r.id)
    expect([s.state, s.deadline_ms]).toEqual(['started', six(D1) + 360 * MIN])
    expect(h.runs.turns.size).toBe(1)
  })

  it('three missed days under catch_up: only the newest within the window runs, the older ones are missed', async () => {
    const h = harness()
    const r = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: six(D1) - 10 * MIN, missed: 'catch_up' }))
    await h.tick(six('2026-06-03') + 180 * MIN)
    expect((await slotsOf(r.id)).map(s => [s.local_date, s.state])).toEqual([['2026-06-01', 'missed'], ['2026-06-02', 'missed'], ['2026-06-03', 'started']])
    expect(h.runs.turns.size).toBe(1)
  })

  it('a late alarm at 06:08 is on time and runs', async () => {
    const h = harness()
    const r = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: six(D1) - 10 * MIN }))
    await h.tick(six(D1) + 8 * MIN)
    expect((await slotsOf(r.id)).map(s => s.state)).toEqual(['started'])
    expect(h.runs.turns.size).toBe(1)
  })

  it('a claimed row left by a pool outage until 09:30 under skip is closed missed, never run', async () => {
    const h = harness()
    h.runs.refuse = () => ({ refused: { code: 'unavailable', reason: 'pool_full' } })
    const r = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: six(D1) - 10 * MIN }))
    await h.tick(six(D1))
    expect((await slotsOf(r.id)).map(s => s.state)).toEqual(['claimed'])
    h.runs.refuse = undefined
    await h.tick(six(D1) + 210 * MIN)
    expect((await slotsOf(r.id)).map(s => [s.state, s.reason])).toEqual([['missed', 'late']])
    expect(h.runs.turns.size).toBe(0)
  })

  it('under catch_up, a slot claimed on time that a drain keeps refusing past 06:10 runs once the drain lifts', async () => {
    const h = harness()
    h.runs.refuse = () => ({ refused: { code: 'unavailable', reason: 'draining' } })
    const r = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: six(D1) - MIN, missed: 'catch_up' }))
    for (let m = 0; m <= 15; m++) await h.tick(six(D1) + m * MIN)
    h.runs.refuse = undefined
    await h.tick(six(D1) + 16 * MIN)
    expect((await slotsOf(r.id)).map(s => [s.state, s.deadline_ms])).toEqual([['started', six(D1) + 360 * MIN]])
    expect(h.runs.turns.size).toBe(1)
  })

  it('under catch_up, a slot still held back when the next one falls due is missed: only the newest runs', async () => {
    const h = harness()
    h.runs.refuse = () => ({ refused: { code: 'unavailable', reason: 'draining' } })
    const r = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: six(D1) - MIN, missed: 'catch_up', more_times: '08:00' }))
    await h.tick(six(D1))
    await h.tick(six(D1) + 120 * MIN)
    h.runs.refuse = undefined
    await h.tick(six(D1) + 125 * MIN)
    expect((await slotsOf(r.id)).map(s => [s.local_time, s.state, s.reason])).toEqual([['06:00', 'missed', 'late'], ['08:00', 'started', null]])
    expect(h.runs.turns.size).toBe(1)
  })

  it('a transient rate_limited refusal at 06:00, then success at 06:05: it runs once', async () => {
    const h = harness()
    h.runs.refuse = () => ({ refused: { code: 'rate_limited' } })
    const r = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: six(D1) - 10 * MIN }))
    await h.tick(six(D1))
    expect((await slotsOf(r.id))[0]).toMatchObject({ state: 'claimed', next_attempt_ms: six(D1) + 30_000 })
    h.runs.refuse = undefined
    await h.tick(six(D1) + 5 * MIN)
    await h.tick(six(D1) + 6 * MIN)
    expect((await slotsOf(r.id)).map(s => s.state)).toEqual(['started'])
    expect(h.runs.turns.size).toBe(1)
  })
})

describe('refusals and failures (section 4, step 3)', () => {
  it('paused is final: refused, reason paused', async () => {
    const h = harness()
    h.runs.refuse = () => ({ refused: { code: 'forbidden', reason: 'paused' } })
    const r = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: six(D1) - MIN }))
    await h.tick(six(D1))
    expect((await slotsOf(r.id)).map(s => [s.state, s.reason])).toEqual([['refused', 'paused']])
  })

  it('cap_reached and any unnamed code are final; the code is the reason', async () => {
    for (const [refused, reason] of [[{ code: 'cap_reached' }, 'cap_reached'], [{ code: 'invalid' }, 'invalid']] as const) {
      await fresh()
      const h = harness()
      h.runs.refuse = () => ({ refused })
      const r = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: six(D1) - MIN }))
      await h.tick(six(D1))
      expect((await slotsOf(r.id)).map(s => [s.state, s.reason])).toEqual([['refused', reason]])
    }
  })

  it('key_reused is an invariant break: the row stays claimed, an alarm is counted and the signal goes red', async () => {
    const h = harness()
    h.runs.refuse = () => ({ refused: { code: 'conflict', reason: 'key_reused' } })
    const r = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: six(D1) - MIN }))
    await h.tick(six(D1))
    expect((await slotsOf(r.id)).map(s => s.state)).toEqual(['claimed'])
    expect(await db.prepare("SELECT count FROM routine_alerts WHERE code = 'key_reused'").first('count')).toBe(1)
    expect((await routinesSignal(db, six(D1))).ok).toBe(false)
  })

  it('three thrown submits make the row refused, reason internal; each waits 30 s', async () => {
    const h = harness()
    h.runs.refuse = () => {
      throw new Error('boom')
    }
    const r = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: six(D1) - MIN }))
    await h.tick(six(D1))
    await h.tick(six(D1) + 10_000) // not yet due again
    expect((await slotsOf(r.id))[0]).toMatchObject({ state: 'claimed', submit_failures: 1 })
    await h.tick(six(D1) + 30_000)
    await h.tick(six(D1) + 60_000)
    expect((await slotsOf(r.id)).map(s => [s.state, s.reason, s.submit_failures])).toEqual([['refused', 'internal', 3]])
    expect(h.runs.calls).toBe(3)
  })
})

describe("a team routine's run that never finished is told to its maker", () => {
  const told = async (id: string) => {
    const { rows, names } = await noticeReader({ db }).list({ id: CREATOR, admin: false })
    return rows.filter(r => r.fields_json === JSON.stringify({ routine: id })).map(r => renderNotice(r, names)).map(n => [n.text, n.link])
  }
  const PAGE = { to: 'page', page: 'routines' }
  const LISTS = ['routines', 'activity', 'notifications']

  it('a slot first seen late: one notice, however often the tick looks; open pages hear of it', async () => {
    const h = harness()
    const r = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: six(D1) - 10 * MIN }))
    await h.tick(six(D1) + 180 * MIN)
    await h.tick(six(D1) + 181 * MIN)
    expect(await told(r.id)).toEqual([['Check stock missed its time', PAGE]])
    expect(h.changed).toEqual([LISTS])
  })

  it('several slots missed in one outage: one notice, not one each', async () => {
    const h = harness()
    const r = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: six(D1) - 10 * MIN }))
    await h.tick(six('2026-06-04') + 180 * MIN)
    expect((await slotsOf(r.id)).map(s => s.state)).toEqual(['missed', 'missed', 'missed', 'missed'])
    expect(await told(r.id)).toEqual([['Check stock missed its time', PAGE]])
  })

  it('a slot held back until its deadline: one notice', async () => {
    const h = harness()
    h.runs.refuse = () => ({ refused: { code: 'unavailable', reason: 'draining' } })
    const r = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: six(D1) - MIN }))
    await h.tick(six(D1))
    expect(await told(r.id)).toEqual([])
    await h.tick(six(D1) + 11 * MIN)
    await h.tick(six(D1) + 12 * MIN)
    expect(await told(r.id)).toEqual([['Check stock missed its time', PAGE]])
    expect(h.changed).toEqual([LISTS])
  })

  it('refused at the spending cap, or for another reason: one notice and an Activity line each; a paused agent rings nothing', async () => {
    for (const [refused, words] of [
      [{ code: 'cap_reached' }, ["Check stock didn't run: the spending limit was reached"]], [{ code: 'invalid' }, ["Check stock couldn't start"]], [{ code: 'forbidden', reason: 'paused' }, []],
    ] as const) {
      await fresh()
      const h = harness()
      h.runs.refuse = () => ({ refused })
      const r = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: six(D1) - MIN }))
      await h.tick(six(D1))
      await h.tick(six(D1) + MIN)
      expect(await told(r.id), refused.code).toEqual(words.map(w => [w, PAGE]))
      expect((await linesOf(r.id)).map(l => [l.template, l.source_key]), refused.code).toEqual([['routine_refused', `${r.id}|${D1}|06:00|refused`]])
    }
  })

  it('three thrown submits: one notice and an Activity line, only once it is refused', async () => {
    const h = harness()
    h.runs.refuse = () => { throw new Error('boom') }
    const r = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: six(D1) - MIN }))
    await h.tick(six(D1))
    await h.tick(six(D1) + 30_000)
    expect([await told(r.id), await linesOf(r.id)]).toEqual([[], []])
    await h.tick(six(D1) + 60_000)
    await h.tick(six(D1) + 120_000)
    expect(await told(r.id)).toEqual([["Check stock couldn't start", PAGE]])
    expect((await linesOf(r.id)).map(l => l.template)).toEqual(['routine_refused'])
  })

  it('a run lost with no end: one notice, which opens the run', async () => {
    const h = harness()
    const r = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: six(D1) - MIN }))
    await h.tick(six(D1))
    await h.tick(six(D1) + 46 * MIN)
    await h.tick(six(D1) + 47 * MIN)
    const [s] = await slotsOf(r.id)
    expect(s.state).toBe('lost')
    expect(await told(r.id)).toEqual([['Check stock stopped before it finished', { ...PAGE, run: { routineId: r.id, chatId: s.chat_id } }]])
  })

  it('a slot whose catch-up run or newer slot takes its place rings nothing', async () => {
    const h = harness()
    const r = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: six(D1) - 10 * MIN, missed: 'catch_up' }))
    await h.tick(six('2026-06-03') + 180 * MIN)
    expect((await slotsOf(r.id)).map(s => s.state)).toEqual(['missed', 'missed', 'started'])
    expect(await told(r.id)).toEqual([])
    const held = harness()
    held.runs.refuse = () => ({ refused: { code: 'unavailable', reason: 'draining' } })
    const twice = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: six('2026-06-04') - MIN, missed: 'catch_up', more_times: '08:00' }))
    await held.tick(six('2026-06-04'))
    await held.tick(six('2026-06-04') + 120 * MIN)
    expect((await slotsOf(twice.id)).map(s => s.state)).toEqual(['missed', 'claimed'])
    expect(await told(twice.id)).toEqual([])
  })

  it("a built-in routine rings nobody: Today shows its own state", async () => {
    const h = harness()
    const sys = await insertRoutine(routine({
      id: 'routine-test-check', origin: 'system', kind: 'agent', prompt_ref: 'test-system-check', need: 0, creator_id: 'm_system', checked_until_ms: six(D1) - 10 * MIN,
    }))
    await h.tick(six(D1) + 180 * MIN)
    expect((await slotsOf(sys.id)).map(s => s.state)).toEqual(['missed'])
    expect(await db.prepare('SELECT COUNT(*) AS n FROM notices WHERE fields_json = ?').bind(JSON.stringify({ routine: sys.id })).first('n')).toBe(0)
  })
})

describe("the Store check's start tells an open Today", () => {
  const storeCheck = () => insertRoutine(routine({
    id: 'routine-morning-check', origin: 'system', kind: 'morning_check', prompt_ref: 'morning-check', need: 0, creator_id: 'm_system', checked_until_ms: six(D1) - MIN,
  }))

  it('the Store check started: `problems` changes once; a team routine starting changes nothing', async () => {
    const h = harness()
    await storeCheck()
    await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: six(D1) - MIN }))
    await h.tick(six(D1))
    expect(h.runs.turns.size).toBe(2)
    expect(h.changed).toEqual([['problems']])
    // A later pass with the run still going starts nothing, so it tells nothing.
    await h.tick(six(D1) + MIN)
    expect(h.changed).toEqual([['problems']])
  })

  it('a Store check refused at its start (paused) tells nothing', async () => {
    const h = harness()
    h.runs.refuse = () => ({ refused: { code: 'forbidden', reason: 'paused' } })
    await storeCheck()
    await h.tick(six(D1))
    expect(h.changed).toEqual([])
  })
})

describe('zone change (test 6)', () => {
  it('a 06:00 slot ran under London; the zone moves to New York at 08:00 London: no second run that local date', async () => {
    await setZone('Europe/London')
    const h = harness()
    const londonSix = at(`${D1}T05:00:00Z`) // 06:00 BST
    const r = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: londonSix - MIN }))
    await h.tick(londonSix)
    await setZone('America/New_York')
    await h.tick(at(`${D1}T07:00:00Z`))
    await h.tick(six(D1)) // 06:00 in New York, the same local date
    expect((await slotsOf(r.id)).map(s => [s.slot_key, s.tz])).toEqual([[`${r.id}|${D1}|06:00`, 'Europe/London']])
    expect(h.runs.turns.size).toBe(1)
  })
})

describe('the routine principal (test 7, OC 1)', () => {
  it('submits as m_system; the creator is only on the slot row; a removed creator leaves the next slot running', async () => {
    const creator = await addPerson('m_w2_tick_leaver')
    const h = harness()
    const r = await insertRoutine(routine({ creator_id: creator, checked_until_ms: six(D1) - MIN }))
    await h.tick(six(D1))
    const [turn] = h.runs.turns.values()
    expect(turn.submit.by).toEqual({ kind: 'service', memberId: 'm_system' })
    expect(JSON.stringify(turn.submit)).not.toContain(creator)
    expect((await slotsOf(r.id))[0].creator_id).toBe(creator)
    expect(await db.prepare('SELECT owner_id FROM chats WHERE id = ?').bind(turn.chatId).first('owner_id')).toBe('m_system')
    await h.end(turn, six(D1) + 5 * MIN)
    await db.prepare("UPDATE members SET status = 'removed' WHERE id = ?").bind(creator).run()
    await h.tick(six('2026-06-02'))
    expect((await slotsOf(r.id)).map(s => s.state)).toEqual(['ended', 'started'])
    expect(h.runs.turns.size).toBe(2)
  })
})

describe('legacy stage settings do not gate routines', () => {
  it('runs both team and system routines with Watch still stored', async () => {
    await setStage('Watch')
    const h = harness()
    const team = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: six(D1) - MIN }))
    const sys = await insertRoutine(routine({
      id: 'routine-test-check', origin: 'system', kind: 'agent', prompt_ref: 'test-system-check', need: 0, creator_id: 'm_system', checked_until_ms: six(D1) - MIN,
    }))
    await h.tick(six(D1))
    expect((await slotsOf(team.id)).map(s => [s.state, s.reason])).toEqual([['started', null]])
    expect((await slotsOf(sys.id)).map(s => s.state)).toEqual(['started'])
    // One turn per slot, each in its slot's chat; the system check's text as before.
    const slotChats = [...(await slotsOf(team.id)), ...(await slotsOf(sys.id))].map(s => s.chat_id).sort()
    expect([...h.runs.turns.values()].map(t => t.chatId).sort()).toEqual(slotChats)
    expect([...h.runs.turns.values()].map(t => t.submit.input.text)).toContain(`Run the test system check.\n\nNow: ${new Date(six(D1)).toISOString()}`)
  })
})

describe('the heartbeat and the poke (section 4, steps 0 and 4)', () => {
  it('the heartbeat re-arms (early for the next slot); a poke never schedules the heartbeat', async () => {
    const h = harness()
    await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: six(D1) - 10 * MIN }))
    await h.tick(six(D1) - 3 * MIN, POKE_ID)
    expect(h.scheduler.scheduled).toEqual([])
    await h.tick(six(D1) - 3 * MIN, TICK_ID)
    expect(h.scheduler.scheduled.map(s => s.dueAtMs)).toEqual([six(D1) + 2 * MIN, six(D1)])
  })
})

describe('a drain (test 13)', () => {
  it('25 claimed rows answered draining for 3 minutes: passes are bounded, no row starves, each runs once after', async () => {
    const h = harness()
    const ids: string[] = []
    for (let i = 0; i < 25; i++) ids.push((await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: six(D1) - 10 * MIN }))).id)
    const liftAt = six(D1) + 3 * MIN
    let now = six(D1)
    h.runs.refuse = () => (now < liftAt ? { refused: { code: 'unavailable', reason: 'draining' } } : undefined)
    let passes = 0
    const attemptedBeforeLift = new Set<string>()
    h.runs.afterSubmit = undefined
    const origSubmit = h.runs.submit.bind(h.runs)
    h.runs.submit = async t => {
      if (now < liftAt) attemptedBeforeLift.add(t.chatId)
      return origSubmit(t)
    }
    while (now < liftAt) {
      await h.tick(now)
      passes++
      const next = h.scheduler.heartbeatAt()!
      expect(next).toBeGreaterThanOrEqual(now)
      now = next
    }
    // At most one pass per 30 s, plus the first pass's immediate re-run and the heartbeat.
    expect(passes).toBeLessThanOrEqual(3 * 2 + 2)
    expect(attemptedBeforeLift.size).toBe(25)
    for (let i = 0; i < 3; i++) {
      await h.tick(now)
      now = Math.max(h.scheduler.heartbeatAt()!, now + 1)
    }
    for (const id of ids) expect((await slotsOf(id)).map(s => s.state), id).toEqual(['started'])
    expect(h.runs.turns.size).toBe(25)
  })
})

describe('a routine that asks a question (test 15, section 6b)', () => {
  it('waits past 45 minutes, opens no second Run now, writes nothing; then ends once at the resume', async () => {
    const h = harness()
    const r = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: six(D1) }))
    const t0 = six(D1) + 60 * MIN
    expect('ok' in await runNow(db, r.id, 'clientkey-one', { actorId: CREATOR, requestId: 'req-q1', nowMs: t0 })).toBe(true)
    await h.tick(t0)
    const [turn] = h.runs.turns.values()
    h.status.set(turn.chatId, { waiting: true, liveRunId: null })
    await h.tick(t0 + 46 * MIN)
    expect((await slotsOf(r.id)).map(s => s.state)).toEqual(['started'])
    expect(await linesOf(r.id)).toEqual([])
    expect((await routinesSignal(db, t0 + 46 * MIN)).ok).toBe(true)
    expect('conflict' in await runNow(db, r.id, 'clientkey-two', { actorId: CREATOR, requestId: 'req-q2', nowMs: t0 + 47 * MIN })).toBe(true)
    // The resume ends: one end, the slot ended once.
    h.status.set(turn.chatId, { waiting: false, liveRunId: null })
    await h.end(turn, t0 + 3 * 24 * 60 * MIN, { outcome: 'done', structuredOutput: { found: 2 } })
    await h.end(turn, t0 + 3 * 24 * 60 * MIN + MIN)
    expect((await slotsOf(r.id)).map(s => [s.state, s.outcome])).toEqual([['ended', 'done']])
    expect((await linesOf(r.id)).map(l => l.template)).toEqual(['routine_ran'])
  })

  it('a resumed turn running past 45 minutes (chat live) is not closed', async () => {
    const h = harness()
    const r = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: six(D1) - MIN }))
    await h.tick(six(D1))
    const [turn] = h.runs.turns.values()
    h.status.set(turn.chatId, { waiting: false, liveRunId: 'r_live' })
    await h.tick(six(D1) + 50 * MIN)
    expect((await slotsOf(r.id))[0].state).toBe('started')
    h.status.delete(turn.chatId)
    await h.tick(six(D1) + 51 * MIN)
    expect((await slotsOf(r.id)).map(s => [s.state, s.reason])).toEqual([['lost', 'no_end']])
  })

  it('a run whose end is still to run isn\'t lost; once nothing is due for it, it is', async () => {
    const h = harness()
    const r = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: six(D1) - MIN }))
    await h.tick(six(D1))
    const [turn] = h.runs.turns.values()
    h.due.add(turn.submit.onEnd!.id)
    await h.tick(six(D1) + 50 * MIN)
    expect((await slotsOf(r.id))[0].state).toBe('started')
    expect(await linesOf(r.id)).toEqual([])
    await h.end(turn, six(D1) + 51 * MIN)
    expect((await slotsOf(r.id)).map(s => [s.state, s.outcome])).toEqual([['ended', 'done']])
    expect((await linesOf(r.id)).map(l => l.template)).toEqual(['routine_ran'])
  })

  it('the backstop closes a run whose end is still due after 8 days', async () => {
    const h = harness()
    const r = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: six(D1) - MIN }))
    await h.tick(six(D1))
    await db.prepare('UPDATE routines SET enabled = 0 WHERE id = ?').bind(r.id).run()
    const [turn] = h.runs.turns.values()
    h.due.add(turn.submit.onEnd!.id)
    await h.tick(six(D1) + 7 * 24 * 60 * MIN)
    expect((await slotsOf(r.id))[0].state).toBe('started')
    await h.tick(six(D1) + 8 * 24 * 60 * MIN + MIN)
    expect((await slotsOf(r.id)).map(s => [s.state, s.reason])).toEqual([['lost', 'timeout']])
  })

  it('backstop: still waiting at 8 days plus a minute is lost (timeout); a late end still moves it to ended', async () => {
    const h = harness()
    const r = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: six(D1) - MIN, enabled: 1 }))
    await h.tick(six(D1))
    await db.prepare('UPDATE routines SET enabled = 0 WHERE id = ?').bind(r.id).run() // no more slots meanwhile
    const [turn] = h.runs.turns.values()
    h.status.set(turn.chatId, { waiting: true, liveRunId: null })
    const late = six(D1) + 8 * 24 * 60 * MIN + MIN
    await h.tick(late)
    expect((await slotsOf(r.id)).map(s => [s.state, s.reason])).toEqual([['lost', 'timeout']])
    await h.end(turn, late + MIN, { outcome: 'cancelled', failure: 'expired' })
    expect((await slotsOf(r.id)).map(s => [s.state, s.failure])).toEqual([['ended', 'expired']])
    expect((await linesOf(r.id)).map(l => l.source_key.split('|').at(-1))).toEqual(['lost', '06:00'])
  })
})

describe('a soft-deleted chat (test 16)', () => {
  it('a claimed slot whose chat is in the trash is skipped (chat_deleted), never submitted; the next slot runs in its own chat', async () => {
    const h = harness()
    h.runs.refuse = () => ({ refused: { code: 'unavailable', reason: 'draining' } })
    const r = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: six(D1) - MIN }))
    await h.tick(six(D1)) // ensureChat made the chat; the submit was refused
    const [first] = await slotsOf(r.id)
    await db.prepare('UPDATE chats SET deleted_at_ms = ? WHERE id = ?').bind(six(D1) + MIN, first.chat_id).run()
    h.runs.refuse = undefined
    const callsBefore = h.runs.calls
    await h.tick(six(D1) + 2 * MIN)
    expect((await slotsOf(r.id)).map(s => [s.state, s.reason])).toEqual([['skipped', 'chat_deleted']])
    expect(h.runs.calls).toBe(callsBefore)
    await h.tick(six('2026-06-02'))
    const slots = await slotsOf(r.id)
    expect(slots.map(s => s.state)).toEqual(['skipped', 'started'])
    expect(slots[1].chat_id).not.toBe(first.chat_id)
  })
})

describe('the sweep past waiting rows (#250 review)', () => {
  it('51 started rows waiting on a question don\'t starve a newer overdue one, nor stop the pass early', async () => {
    const h = harness()
    const r = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: six(D1), enabled: 0 }))
    const insert = (key: string, chat: string, startedAt: number) => db.prepare(
      `INSERT INTO routine_slots (slot_key, routine_id, kind, local_date, local_time, tz, due_at_ms, deadline_ms, state, chat_id, client_key,
          prompt_text, submit_json, routine_rev, creator_id, claimed_at_ms, started_at_ms, run_id)
        VALUES (?, ?, 'scheduled', ?, '06:00', 'America/New_York', ?, ?, 'started', ?, 'rs_key', 'x', '{}', 1, ?, ?, ?, 'r_AAAAAAAAAAAAAAAAAAAAAA')`,
    ).bind(key, r.id, D1, startedAt, startedAt + 10 * MIN, chat, CREATOR, startedAt, startedAt)
    const stmts = []
    for (let i = 0; i < 51; i++) {
      const chat = `rc_wait_${String(i).padStart(2, '0')}`
      stmts.push(insert(`${r.id}|${D1}|wait-${String(i).padStart(2, '0')}`, chat, six(D1) + i * 1000))
      h.status.set(chat, { waiting: true, liveRunId: null })
    }
    stmts.push(insert(`${r.id}|${D1}|overdue`, 'rc_overdue', six(D1) + 60_000))
    await db.batch(stmts)
    const now = six(D1) + 2 * 60 * MIN
    await h.tick(now)
    const overdue = await db.prepare('SELECT state, reason FROM routine_slots WHERE slot_key = ?').bind(`${r.id}|${D1}|overdue`).first()
    expect(overdue).toEqual({ state: 'lost', reason: 'no_end' })
    expect(await db.prepare("SELECT COUNT(*) AS n FROM routine_slots WHERE state = 'started'").first('n')).toBe(51)
    // Not stopped early: the heartbeat isn't re-armed at now.
    expect(h.scheduler.heartbeatAt()).toBeGreaterThan(now)
  })
})

describe('guarded lines (#250 review)', () => {
  it('a decide batch that lost its gate inserts no row and writes no missed line', async () => {
    const { wrapD1 } = await import('./test-kit.ts')
    const h = harness()
    const r = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: six(D1) - 10 * MIN }))
    // A route write lands right before the pass's first batch (the decide batch): rev moves on.
    const w = wrapD1(db, async (kind) => {
      if (kind === 'batch') await db.prepare('UPDATE routines SET rev = rev + 1 WHERE id = ? AND rev = 1').bind(r.id).run()
    })
    await h.tick(six(D1) + 180 * MIN, undefined, w.db)
    expect(await slotsOf(r.id)).toEqual([])
    expect(await linesOf(r.id)).toEqual([])
  })
})

// Several times a day and a day of the month, through the tick. The tick is unchanged: each time is its own
// slot (the key already ends in its `HH:MM`), decided, run and closed as any other.
describe('several times a day and monthly (S-44)', () => {
  const at10 = (date: string) => at(`${date}T14:00:00Z`) // 10:00 EDT
  const at14 = (date: string) => at(`${date}T18:00:00Z`) // 14:00 EDT

  it('three times a day: each time is its own slot, its own chat and its own run, all in one day', async () => {
    const h = harness()
    const r = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: six(D1) - 10 * MIN, more_times: '10:00,14:00' }))
    await h.tick(six(D1))
    expect((await slotsOf(r.id)).map(s => [s.slot_key, s.state])).toEqual([[`${r.id}|${D1}|06:00`, 'started']])
    await h.tick(at10(D1))
    await h.tick(at14(D1))
    const slots = await slotsOf(r.id)
    // (An earlier run still open with no end after 45 minutes is `lost` by the sweep: the fake chats never end. Each was submitted.)
    expect(slots.map(s => [s.slot_key, s.local_time, s.run_id !== null])).toEqual([
      [`${r.id}|${D1}|06:00`, '06:00', true], [`${r.id}|${D1}|10:00`, '10:00', true], [`${r.id}|${D1}|14:00`, '14:00', true],
    ])
    expect(new Set(slots.map(s => s.chat_id)).size).toBe(3)
    expect(h.runs.turns.size).toBe(3)
    // The tick moves on: nothing more until the next morning's 06:00.
    await h.tick(at14(D1) + 4 * 60 * MIN)
    expect(h.runs.turns.size).toBe(3)
    await h.tick(six('2026-06-02'))
    expect((await slotsOf(r.id)).at(-1)?.slot_key).toBe(`${r.id}|2026-06-02|06:00`)
  })

  it('an outage over the morning under skip: the times it covers are missed, the one after it runs', async () => {
    const h = harness()
    const r = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: six(D1) - 10 * MIN, more_times: '10:00,14:00' }))
    await h.tick(at10(D1) + 5 * 60 * MIN) // 15:00 EDT: the 06:00, 10:00 and 14:00 slots are all late
    expect((await slotsOf(r.id)).map(s => [s.local_time, s.state, s.reason])).toEqual([['06:00', 'missed', 'late'], ['10:00', 'missed', 'late'], ['14:00', 'missed', 'late']])
    expect(h.runs.turns.size).toBe(0)
  })

  it('the same outage under catch_up within 360 minutes: only the newest slot inside the window runs', async () => {
    const h = harness()
    const r = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: six(D1) - 10 * MIN, more_times: '10:00,14:00', missed: 'catch_up' }))
    await h.tick(at14(D1) + 3 * 60 * MIN) // 17:00 EDT: 14:00 is 3 hours back, 10:00 is 7, 06:00 is 11
    expect((await slotsOf(r.id)).map(s => [s.local_time, s.state])).toEqual([['06:00', 'missed'], ['10:00', 'missed'], ['14:00', 'started']])
    expect(h.runs.turns.size).toBe(1)
  })

  it('monthly on the 1st: one slot in June, on the 1st only, however often the tick runs', async () => {
    const h = harness()
    const r = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: six(D1) - 10 * MIN, days_mask: 1, month_day: 1 }))
    for (const d of ['2026-06-01', '2026-06-02', '2026-06-30']) await h.tick(six(d) + 2 * MIN)
    expect((await slotsOf(r.id)).map(s => [s.slot_key, s.run_id !== null])).toEqual([[`${r.id}|${D1}|06:00`, true]])
    await h.tick(six('2026-07-01'))
    expect((await slotsOf(r.id)).map(s => s.local_date)).toEqual([D1, '2026-07-01'])
  })

  it('monthly on the last day: the 28th of February, the 30th of June, never the 31st of a 30-day month', async () => {
    const h = harness()
    const feb = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: at('2027-02-01T00:00:00Z'), days_mask: 1, month_day: -1 }))
    for (const d of [27, 28]) await h.tick(at(`2027-02-${d}T11:00:00Z`)) // 06:00 EST is 11:00Z, so each tick sees that day's slot
    expect((await slotsOf(feb.id)).map(s => s.local_date)).toEqual(['2027-02-28'])
    const jun = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: six('2026-06-29') - 10 * MIN, days_mask: 1, month_day: -1 }))
    await h.tick(six('2026-06-29'))
    await h.tick(six('2026-06-30'))
    await h.tick(six('2026-07-01'))
    expect((await slotsOf(jun.id)).map(s => s.local_date)).toEqual(['2026-06-30'])
  })
})

describe('the model a routine runs on (a system routine runs on at least Sonnet 5.6)', () => {
  const sysRoutine = () => insertRoutine(routine({
    id: 'routine-test-check', origin: 'system', kind: 'agent', prompt_ref: 'test-system-check', need: 0, creator_id: 'm_system', checked_until_ms: six(D1) - MIN,
  }))
  const teamRoutine = () => insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: six(D1) - MIN }))
  /** What each of the routine's slots was stored to submit with, and what the tick submitted. */
  const modelsOf = async (routineId: string, h?: ReturnType<typeof harness>) => {
    const slots = await slotsOf(routineId)
    const stored = slots.map(s => JSON.parse(s.submit_json) as { model: string; pickerId: string })
    const sent = h ? [...h.runs.turns.values()].filter(t => slots.some(s => s.chat_id === t.chatId)).map(t => [t.submit.model, t.submit.input.model]) : []
    return { stored: stored.map(s => [s.model, s.pickerId]), sent }
  }
  afterEach(async () => {
    await setSetting('g:mode', null)
    for (const m of ['sonnet', 'opus', 'fable']) await setSetting(`tm:${m}:on`, null)
    for (const m of ['sonnet', 'haiku']) await setSetting(`tm:${m}:model`, null)
  })

  it('a brand on Instant: the system routine runs on Sonnet 5.6, a team routine on the brand\'s Haiku 5.5', async () => {
    await setSetting('g:mode', 'Instant')
    const h = harness()
    const sys = await sysRoutine()
    const team = await teamRoutine()
    await h.tick(six(D1))
    expect(await modelsOf(sys.id, h)).toEqual({ stored: [['claude-sonnet-5-6', 'sonnet']], sent: [['claude-sonnet-5-6', 'sonnet']] })
    expect(await modelsOf(team.id, h)).toEqual({ stored: [['claude-haiku-5-5', 'haiku']], sent: [['claude-haiku-5-5', 'haiku']] })
  })

  it('Run now on Instant: the system routine runs on Sonnet 5.6, a team routine on Haiku 5.5', async () => {
    await setSetting('g:mode', 'Instant')
    const sys = await sysRoutine()
    const team = await teamRoutine()
    const by = { actorId: CREATOR, requestId: 'req-floor', nowMs: six(D1) - 5 * MIN }
    expect('ok' in await runNow(db, sys.id, 'floor-sys-1', by)).toBe(true)
    expect('ok' in await runNow(db, team.id, 'floor-team-1', by)).toBe(true)
    expect((await modelsOf(sys.id)).stored).toEqual([['claude-sonnet-5-6', 'sonnet']])
    expect((await modelsOf(team.id)).stored).toEqual([['claude-haiku-5-5', 'haiku']])
  })

  it.each([['Smart', 'claude-opus-5-6', 'opus'], ['Max', 'claude-opus-5-6', 'fable'], ['Fast', 'claude-sonnet-5-6', 'sonnet']])(
    'a brand on %s: both kinds keep the brand\'s model', async (label, apiId, pickerId) => {
      await setSetting('g:mode', label)
      const h = harness()
      const sys = await sysRoutine()
      const team = await teamRoutine()
      await h.tick(six(D1))
      expect((await modelsOf(sys.id)).stored).toEqual([[apiId, pickerId]])
      expect((await modelsOf(team.id)).stored).toEqual([[apiId, pickerId]])
    },
  )

  // The floor is the model's, not the mode's name. Ways it could fail: Fast given Haiku passes as the floor, or Instant
  // given Opus is moved off it.
  it.each([
    ['Fast', { sonnet: 'haiku' }, ['claude-opus-5-6', 'opus'], ['claude-haiku-5-5', 'sonnet']],
    ['Instant', { haiku: 'opus' }, ['claude-opus-5-6', 'haiku'], ['claude-opus-5-6', 'haiku']],
  ] as const)('a brand on %s, which an Admin gave another model: the floor goes by the model', async (label, models, onSystem, onTeam) => {
    await setSetting('g:mode', label)
    for (const [mode, model] of Object.entries(models)) await setSetting(`tm:${mode}:model`, model)
    const h = harness()
    const sys = await sysRoutine()
    const team = await teamRoutine()
    await h.tick(six(D1))
    expect((await modelsOf(sys.id)).stored).toEqual([onSystem])
    expect((await modelsOf(team.id)).stored).toEqual([onTeam])
  })

  it("a resume whose asking turn is gone: in the system routine's run chat on the floor, in a team routine's or a person's chat on the brand's model", async () => {
    await setSetting('g:mode', 'Instant')
    const h = harness()
    const sys = await sysRoutine()
    const team = await teamRoutine()
    await h.tick(six(D1))
    const resumeOn = async (chatId: string) => {
      const s = await asksDeps({ DB: db } as unknown as Env).defaultSettings(chatId)
      if ('refused' in s) throw new Error('refused')
      return [s.model, s.pickerId]
    }
    expect(await resumeOn((await slotsOf(sys.id))[0]!.chat_id)).toEqual(['claude-sonnet-5-6', 'sonnet'])
    expect(await resumeOn((await slotsOf(team.id))[0]!.chat_id)).toEqual(['claude-haiku-5-5', 'haiku'])
    expect(await resumeOn('c_a_person_chat')).toEqual(['claude-haiku-5-5', 'haiku'])
  })

  it('Sonnet switched off on Instant: the system routine keeps the brand\'s Haiku 5.5 (the allow-list stands)', async () => {
    await setSetting('g:mode', 'Instant')
    for (const m of ['sonnet', 'opus', 'fable']) await setSetting(`tm:${m}:on`, 'off')
    const h = harness()
    const sys = await sysRoutine()
    const team = await teamRoutine()
    await h.tick(six(D1))
    expect(await modelsOf(sys.id, h)).toEqual({ stored: [['claude-haiku-5-5', 'haiku']], sent: [['claude-haiku-5-5', 'haiku']] })
    expect((await modelsOf(team.id)).stored).toEqual([['claude-haiku-5-5', 'haiku']])
  })

  it.each([
    [['sonnet'], 'claude-opus-5-6', 'opus'],
    [['sonnet', 'opus'], 'claude-opus-5-6', 'fable'],
  ])('%j switched off on Instant: the system routine runs on the weakest model left at or above the floor', async (off, apiId, pickerId) => {
    await setSetting('g:mode', 'Instant')
    for (const m of off) await setSetting(`tm:${m}:on`, 'off')
    const h = harness()
    const sys = await sysRoutine()
    const team = await teamRoutine()
    await h.tick(six(D1))
    expect(await modelsOf(sys.id, h)).toEqual({ stored: [[apiId, pickerId]], sent: [[apiId, pickerId]] })
    expect((await modelsOf(team.id)).stored).toEqual([['claude-haiku-5-5', 'haiku']])
  })
})
