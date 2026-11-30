// N54's property at the gate, and N57 (Stage 1 M5-S). Ways it can fail, written down first:
//  1. off starts something: an answer other than `off` while the build switch is off, the row is missing or corrupt, or
//     the row isn't on with an Admin-set budget; or `go` while BrandAgent is paused;
//  2. the switch read from anything but a fresh read (`proactiveOn` cached across an await): after a flip, a pause, a
//     restore or a budget change, the next start reads the old answer;
//  3. an epoch reused: after an off or a restore, an epoch a background row was (or could have been) made under comes
//     back, in the row or in BrandAgent's generation, so the claim or the final permit would match an old row; on turning
//     on after a restore, the epoch must pass both the row's and BrandAgent's (`max(gen, epoch) + 1`, #830's note);
//  4. quiet hours: a run start, a new run's turn start, a grant-backed send or a Slack line in quiet hours; a poll or a
//     triage call held by them; a later turn of a run that started before quiet hours held;
//  5. money: the month spent, past 3 times the day's share or past 80% of it (a non-urgent check) answering `go`; more
//     spending turning a refusal into `go`; the brief stopped by money.
// The control in each: switched on, not paused, outside quiet hours, nothing spent: every start is `go` (a poll starts).
import { env } from 'cloudflare:workers'
import fc from 'fast-check'
import { beforeEach, describe, expect, it } from 'vitest'
import { GATE_OPS } from '../../shared/contract/proactive.ts'
import type { GateAnswer, GateOp } from '../../shared/contract/proactive.ts'
import { TIME_ZONE_IDS } from '../../shared/contract/settings-table.ts'
import { holdProactive } from '../../ops/backup/reconcile/proactive.ts'
import { person } from '../permissions/test-support.ts'
import { daysIn, monthOf } from '../usage/month.ts'
import { gateOf, proactiveOn, readGateRow, switchedOn } from './gate.ts'
import type { Gate, GateInput, GateRead } from './gate.ts'
import { quietAt } from './quiet.ts'
import { proactiveStore } from './store.ts'
import type { ProactiveGen } from './store.ts'

const RUNS = Number(import.meta.env.VITE_PROP_RUNS) || 300
const DB_RUNS = Number(import.meta.env.VITE_PROP_RUNS) || 40
const db = env.DB
const ON_ENV = { INHOUSE_TEST_BUILD: '1' }
const TEST_BUILD = { testBuild: true }
const USD = 1_000_000
const QUIET_OPS: readonly GateOp[] = ['run_start', 'grant_send', 'slack_line']

// ---------- pure: gateOf over random inputs ----------

const hhmm = fc.tuple(fc.integer({ min: 0, max: 23 }), fc.constantFrom(0, 15, 30, 59)).map(([h, m]) => `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`)
const gateArb: fc.Arbitrary<Gate> = fc.record({
  enabled: fc.boolean(),
  epoch: fc.integer({ min: 0, max: 1000 }),
  budgetMicro: fc.option(fc.integer({ min: 10 * USD, max: 1000 * USD }), { nil: null }),
  budgetSetBy: fc.option(fc.constant('m_admin_p'), { nil: null }),
  quietFrom: hhmm,
  quietTo: hhmm,
  briefAt: hhmm,
  rev: fc.integer({ min: 1, max: 50 }),
  updatedBy: fc.constant('m_admin_p'),
  updatedAtMs: fc.constant(0),
})
const readArb: fc.Arbitrary<GateRead> = fc.oneof(
  { weight: 1, arbitrary: fc.constant<GateRead>({ kind: 'absent' }) },
  { weight: 1, arbitrary: fc.constant<GateRead>({ kind: 'corrupt', why: 'budget_micro', raw: { budget_micro: 5 } }) },
  { weight: 6, arbitrary: gateArb.map(gate => ({ kind: 'row' as const, gate })) },
)
const inputArb: fc.Arbitrary<GateInput> = fc.record({
  op: fc.constantFrom(...GATE_OPS),
  gate: readArb,
  buildOn: fc.boolean(),
  paused: fc.boolean(),
  // Across 2026, DST days included.
  nowMs: fc.integer({ min: Date.parse('2026-01-01T00:00:00Z'), max: Date.parse('2027-01-01T00:00:00Z') }),
  zone: fc.oneof({ weight: 9, arbitrary: fc.constantFrom(...TIME_ZONE_IDS) }, { weight: 2, arbitrary: fc.constant('Mars/Olympus_Mons') }),
  pool: fc.record({
    monthMicro: fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 1200 * USD })),
    dayMicro: fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 200 * USD })),
    holdMicro: fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 2 * USD })),
  }),
  check: fc.option(fc.record({ urgent: fc.boolean() }), { nil: undefined }),
  newRun: fc.option(fc.boolean(), { nil: undefined }),
})
const zoneKnown = (z: string) => (TIME_ZONE_IDS as readonly string[]).includes(z)
const quietNow = (i: GateInput & { gate: { kind: 'row'; gate: Gate } }) => {
  const q = quietAt({ nowMs: i.nowMs, zone: i.zone, from: i.gate.gate.quietFrom, to: i.gate.gate.quietTo })
  if ('tzInvalid' in q) throw new Error('zone')
  return q.quiet
}
const MONEY: readonly GateAnswer[] = ['budget_month', 'budget_day', 'urgent_only']

describe('gateOf, pure (N57)', () => {
  it('property: off starts nothing, and paused starts nothing, for every kind of start (failure 1)', () => {
    fc.assert(fc.property(inputArb, i => {
      const answer = gateOf(i)
      const on = i.buildOn && i.gate.kind === 'row' && i.gate.gate.enabled && i.gate.gate.budgetMicro !== null && i.gate.gate.budgetSetBy !== null
      if (!on) expect(answer).toBe('off')
      else if (i.paused) expect(answer).toBe('paused')
      else if (!zoneKnown(i.zone)) expect(answer).toBe('tz_invalid')
      else expect(['off', 'paused', 'tz_invalid']).not.toContain(answer)
      // `go` needs every part: what N54 calls on.
      if (answer === 'go') expect(on && !i.paused && zoneKnown(i.zone)).toBe(true)
    }), { numRuns: RUNS })
  })

  it('property: quiet hours hold a run start, a new run\'s turn, a grant-backed send and a Slack line, never a poll, triage, a later turn or the brief (failure 4)', () => {
    fc.assert(fc.property(inputArb, i => {
      if (!switchedOn(i.buildOn, i.gate) || i.paused || !zoneKnown(i.zone)) return
      const row = i as GateInput & { gate: { kind: 'row'; gate: Gate } }
      const answer = gateOf(i)
      const held = QUIET_OPS.includes(i.op) || (i.op === 'turn_start' && i.newRun !== false)
      if (answer === 'wait_quiet') expect(held && quietNow(row)).toBe(true)
      if (held && quietNow(row) && answer !== 'budget_month') expect(answer).toBe('wait_quiet')
      if (!held) expect(answer).not.toBe('wait_quiet')
    }), { numRuns: RUNS })
  })

  it('property: money stops by the month, then by the day\'s share; spending more never turns a stop into go; the brief is free (failure 5)', () => {
    fc.assert(fc.property(inputArb, fc.integer({ min: 0, max: 50 * USD }), fc.integer({ min: 0, max: 50 * USD }), (i, moreMonth, moreDay) => {
      if (!switchedOn(i.buildOn, i.gate) || i.paused || !zoneKnown(i.zone)) return
      const g = i.gate.gate
      const answer = gateOf(i)
      if (i.op === 'brief') {
        expect(answer).toBe('go')
        return
      }
      const cap = g.budgetMicro as number
      const days = daysIn(monthOf(i.nowMs, i.zone))
      const used = i.pool.dayMicro + i.pool.holdMicro
      if (i.pool.monthMicro >= cap) expect(answer).toBe('budget_month')
      // The share as a fraction: used / (cap / days), compared without rounding.
      const overStop = used * days > 3 * cap
      const overUrgent = used * days * 5 > 4 * cap
      if (answer === 'go') {
        expect(i.pool.monthMicro < cap && !overStop && (!overUrgent || i.check?.urgent === true)).toBe(true)
      }
      if (answer === 'budget_day') expect(overStop).toBe(true)
      if (answer === 'urgent_only') expect(overUrgent && i.check?.urgent !== true).toBe(true)
      if (i.check?.urgent === true) expect(answer).not.toBe('urgent_only')
      // Monotone: more spent never makes a money stop (or a quiet wait) a `go`.
      const after = gateOf({ ...i, pool: { ...i.pool, monthMicro: i.pool.monthMicro + moreMonth, dayMicro: i.pool.dayMicro + moreDay } })
      if (answer !== 'go') expect(after).not.toBe('go')
      if (MONEY.includes(answer)) expect(MONEY).toContain(after)
    }), { numRuns: RUNS })
  })

  it('control: on, not paused, outside quiet hours, nothing spent: every start is go, a poll first', () => {
    const gate: GateRead = { kind: 'row', gate: { enabled: true, epoch: 3, budgetMicro: 100 * USD, budgetSetBy: 'm_admin_p', quietFrom: '20:00', quietTo: '07:00', briefAt: '07:30', rev: 2, updatedBy: 'm_admin_p', updatedAtMs: 0 } }
    const base = { gate, buildOn: true, paused: false, nowMs: Date.parse('2026-06-01T16:00:00Z'), zone: 'America/New_York', pool: { monthMicro: 0, dayMicro: 0, holdMicro: 250_000 } }
    for (const op of GATE_OPS) expect(gateOf({ ...base, op }), op).toBe('go')
    // The same at 21:00 local: polls and triage still go; a run waits.
    const night = { ...base, nowMs: Date.parse('2026-06-02T01:00:00Z') }
    expect(GATE_OPS.map(op => [op, gateOf({ ...night, op })])).toEqual([
      ['poll', 'go'], ['triage', 'go'], ['run_start', 'wait_quiet'], ['turn_start', 'wait_quiet'], ['grant_send', 'wait_quiet'], ['slack_line', 'wait_quiet'], ['brief', 'go'],
    ])
    expect(gateOf({ ...night, op: 'turn_start', newRun: false })).toBe('go')
    // A 30-day June at $100: a share of $3.33; $2.70 used plus the hold passes 80%, $10.01 passes 3 times.
    expect(gateOf({ ...base, op: 'poll', pool: { monthMicro: 3 * USD, dayMicro: 2_700_000, holdMicro: 0 } })).toBe('urgent_only')
    expect(gateOf({ ...base, op: 'poll', check: { urgent: true }, pool: { monthMicro: 3 * USD, dayMicro: 2_700_000, holdMicro: 0 } })).toBe('go')
    // The new hold counts: $2.60 used is under 80% of $3.33, and the $0.25 hold takes it past (N58, "including the hold").
    expect(gateOf({ ...base, op: 'triage', pool: { monthMicro: 3 * USD, dayMicro: 2_600_000, holdMicro: 0 } })).toBe('go')
    expect(gateOf({ ...base, op: 'triage', pool: { monthMicro: 3 * USD, dayMicro: 2_600_000, holdMicro: 250_000 } })).toBe('urgent_only')
    expect(gateOf({ ...base, op: 'triage', pool: { monthMicro: 3 * USD, dayMicro: 9_900_000, holdMicro: 250_000 } })).toBe('budget_day')
    expect(gateOf({ ...base, op: 'poll', check: { urgent: true }, pool: { monthMicro: 11 * USD, dayMicro: 10_010_000, holdMicro: 0 } })).toBe('budget_day')
    expect(gateOf({ ...base, op: 'poll', pool: { monthMicro: 100 * USD, dayMicro: 0, holdMicro: 0 } })).toBe('budget_month')
    expect(gateOf({ ...base, op: 'brief', pool: { monthMicro: 100 * USD, dayMicro: 50 * USD, holdMicro: 0 } })).toBe('go')
    // Off by the build alone, with the row on.
    expect(gateOf({ ...base, op: 'poll', buildOn: false })).toBe('off')
    // A zone the runtime doesn't know: every start answers `tz_invalid` (the caller raises N55's alert), after off and paused.
    for (const op of GATE_OPS) expect(gateOf({ ...base, op, zone: 'Mars/Olympus_Mons' }), op).toBe('tz_invalid')
    expect(gateOf({ ...base, op: 'poll', zone: 'Mars/Olympus_Mons', paused: true })).toBe('paused')
    expect(gateOf({ ...base, op: 'poll', zone: 'Mars/Olympus_Mons', buildOn: false })).toBe('off')
  })
})

// ---------- with D1: the store, restores and BrandAgent, in random sequences ----------

type Step =
  | { k: 'on'; by: 'admin' | 'inhouse' }
  | { k: 'off'; by: 'admin' | 'inhouse' }
  | { k: 'budget'; by: 'admin' | 'inhouse'; usd: number }
  | { k: 'quiet'; from: string; to: string }
  | { k: 'pause' }
  | { k: 'resume' }
  | { k: 'restore' }
  /** BrandAgent comes back with an older generation (its storage restored or lost): the gate's epoch must still pass it. */
  | { k: 'agent_reset' }
  | { k: 'drop_row' }
  | { k: 'corrupt' }

const stepArb: fc.Arbitrary<Step> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ k: fc.constant('on' as const), by: fc.constantFrom('admin' as const, 'inhouse' as const) }) },
  { weight: 3, arbitrary: fc.record({ k: fc.constant('off' as const), by: fc.constantFrom('admin' as const, 'inhouse' as const) }) },
  { weight: 3, arbitrary: fc.record({ k: fc.constant('budget' as const), by: fc.constantFrom('admin' as const, 'inhouse' as const), usd: fc.integer({ min: 10, max: 1000 }) }) },
  { weight: 1, arbitrary: fc.record({ k: fc.constant('quiet' as const), from: fc.constantFrom('20:00', '22:00', '00:00'), to: fc.constantFrom('07:00', '06:00', '00:00', '08:00') }) },
  { weight: 1, arbitrary: fc.constant({ k: 'pause' as const }) },
  { weight: 1, arbitrary: fc.constant({ k: 'resume' as const }) },
  { weight: 1, arbitrary: fc.constant({ k: 'restore' as const }) },
  { weight: 1, arbitrary: fc.constant({ k: 'agent_reset' as const }) },
  { weight: 1, arbitrary: fc.constant({ k: 'drop_row' as const }) },
  { weight: 1, arbitrary: fc.constant({ k: 'corrupt' as const }) },
)

const ADMIN = 'm_gate_admin'
const INHOUSE = 'm_gate_inhouse'
let restores = 0
/** The control: the sequences reached each state the property is about, so a refuse-everything store fails it. */
const reached = { on: 0, offAfterOn: 0, restoreAfterOn: 0, agentResetThenOn: 0, inhouseRefused: 0, briefRefused: 0, repaired: 0 }

/** The model: what the switch should say, kept apart from the code under test. */
interface Model { enabled: boolean; budgetUsd: number | null; adminSet: boolean; paused: boolean; corrupt: boolean }

async function runSequence(steps: Step[], nowMs: number): Promise<void> {
  await db.prepare('DELETE FROM proactive_gate').run()
  let gen = 0
  const agent: ProactiveGen = { raise: async atLeast => (gen = Math.max(gen + 1, atLeast)) }
  const store = proactiveStore({ db, env: ON_ENV, build: TEST_BUILD })
  const m: Model = { enabled: false, budgetUsd: null, adminSet: false, paused: false, corrupt: false }
  /** Every epoch a background row may carry: each epoch the gate was on at. An off or a restore must leave them behind. */
  const onEpochs: number[] = []
  let maxSeen = 0
  /** The stored revision, read raw: a corrupt row's too (a save names it to repair the row). */
  const rev = async () => (await db.prepare('SELECT rev FROM proactive_gate WHERE id = 1').first<number>('rev')) ?? 0
  /** The stored epoch, read raw. */
  const storedEpoch = async () => (await db.prepare('SELECT epoch FROM proactive_gate WHERE id = 1').first<number>('epoch')) ?? 0
  const actor = (by: 'admin' | 'inhouse') => ({ kind: by, memberId: by === 'admin' ? ADMIN : INHOUSE })
  let i = 0
  for (const s of steps) {
    const at = { actorId: s.k === 'on' || s.k === 'off' || s.k === 'budget' ? actor(s.by).memberId : ADMIN, requestId: `req-g-${i++}`, nowMs }
    if (s.k === 'pause') m.paused = true
    else if (s.k === 'resume') m.paused = false
    else if (s.k === 'agent_reset') {
      // BrandAgent's generation is gone; what's left to pass is in D1: the row's epoch and every on-epoch a background
      // row there may carry.
      gen = 0
      maxSeen = Math.max(0, await storedEpoch(), ...onEpochs)
    }
    else if (s.k === 'drop_row') {
      await db.prepare('DELETE FROM proactive_gate').run()
      Object.assign(m, { enabled: false, budgetUsd: null, adminSet: false, corrupt: false })
      // A database with no row (one restored from before Proactive was ever on) holds no background row either: only
      // BrandAgent's generation carries over.
      onEpochs.length = 0
      maxSeen = gen
    } else if (s.k === 'corrupt') {
      // A budget under the minimum: the table's CHECK takes it, the gate's parse doesn't. Only on an existing row.
      const r = await db.prepare('UPDATE proactive_gate SET budget_micro = 5 WHERE id = 1 AND budget_micro IS NOT NULL').run()
      if (r.meta.changes === 1) m.corrupt = true
    } else if (s.k === 'restore') {
      const before = await readGateRow(db)
      await holdProactive(db, { restoreId: `20261130T000000000Z-${(restores++).toString(16).padStart(8, '0')}`, nowMs, actorId: ADMIN })
      if (before.kind !== 'absent') m.enabled = false
    } else {
      const change = s.k === 'on' ? { enabled: true } : s.k === 'off' ? { enabled: false } : s.k === 'budget' ? { budgetMicro: s.usd * USD } : { quietFrom: s.from, quietTo: s.to }
      const by = s.k === 'quiet' ? actor('admin') : actor(s.by)
      const epochBefore = await storedEpoch()
      const wasCorrupt = m.corrupt
      if (wasCorrupt) {
        // A corrupt row's budget doesn't parse (5 micro-USD), so it reads as none and the switch as off (salvage).
        Object.assign(m, { enabled: false, budgetUsd: null, adminSet: false })
      }
      const done = await store.update({ ifRev: await rev(), ...change }, by, at, agent)
      // Any save that moved the epoch (a switch, a repair): BrandAgent's generation is the gate's new epoch (the final
      // permit compares them), and it passed the one stored before.
      const epochAfter = await storedEpoch()
      if ('ok' in done && epochAfter !== epochBefore) {
        expect(gen).toBe(epochAfter)
        expect(epochAfter).toBeGreaterThan(epochBefore)
      }
      if ('refused' in done && by.kind === 'inhouse') reached.inhouseRefused++
      // The model's answer for each.
      if (s.k === 'on') {
        if (by.kind === 'inhouse' && !m.adminSet) expect(done).toEqual({ refused: 'admin_budget_required' })
        else if (!m.adminSet) expect(done).toEqual({ invalid: 'budget_required' })
        else {
          // The brief can't be in quiet hours here: no save leaves it there (the quiet step below is refused first).
          expect('ok' in done).toBe(true)
          m.enabled = true
        }
      } else if (s.k === 'off') {
        if (by.kind === 'inhouse' && !m.adminSet && m.enabled) throw new Error('model: on without an Admin budget')
        expect('ok' in done).toBe(true)
        m.enabled = false
      } else if (s.k === 'budget') {
        const raise = m.budgetUsd === null || s.usd > m.budgetUsd
        if (by.kind === 'inhouse' && s.usd !== m.budgetUsd && raise) expect(done).toEqual({ refused: 'admin_only_budget' })
        else if (by.kind === 'inhouse' && s.usd !== m.budgetUsd && !m.adminSet) expect(done).toEqual({ refused: 'admin_budget_required' })
        else {
          expect('ok' in done).toBe(true)
          if (by.kind === 'admin') m.adminSet = true
          m.budgetUsd = s.usd
        }
      } else if (s.to === '08:00') {
        // Quiet hours over the brief (07:30) are refused on every save but an off, on or off (N55).
        expect(done).toEqual({ invalid: 'brief_in_quiet' })
        reached.briefRefused++
      } else {
        expect('ok' in done).toBe(true)
      }
      if (wasCorrupt && 'ok' in done) {
        m.corrupt = false
        reached.repaired++
      }
    }

    // After every step: a fresh read says what the model says, at every kind of start (failures 1 and 2).
    const read = await readGateRow(db)
    const modelOn = !m.corrupt && m.enabled && m.adminSet && !m.paused
    if (modelOn) reached.on++
    if (onEpochs.length > 0 && !m.enabled && s.k === 'off') reached.offAfterOn++
    if (onEpochs.length > 0 && s.k === 'restore') reached.restoreAfterOn++
    if (s.k === 'on' && m.enabled && steps.slice(0, i - 1).some(x => x.k === 'agent_reset')) reached.agentResetThenOn++
    expect(await proactiveOn({ db, env: ON_ENV, paused: m.paused, build: TEST_BUILD })).toBe(modelOn)
    // The build switch off: never on, whatever the row says.
    expect(await proactiveOn({ db, env: ON_ENV, paused: m.paused, build: { testBuild: false } })).toBe(false)
    for (const op of GATE_OPS) {
      const answer = gateOf({ op, gate: read, buildOn: true, paused: m.paused, nowMs, zone: 'America/New_York', pool: { monthMicro: 0, dayMicro: 0, holdMicro: 0 } })
      if (!modelOn) expect(['off', 'paused']).toContain(answer)
    }

    // Epochs (failure 3): every on-epoch is new, and while off the row and BrandAgent are past every on-epoch.
    if (read.kind === 'row') {
      const g = read.gate
      if (g.enabled) {
        if (onEpochs[onEpochs.length - 1] !== g.epoch) {
          expect(g.epoch).toBeGreaterThan(maxSeen)
          onEpochs.push(g.epoch)
        }
      } else if (onEpochs.length > 0) {
        expect(g.epoch).toBeGreaterThan(Math.max(...onEpochs))
      }
      maxSeen = Math.max(maxSeen, g.epoch, gen)
    }
  }
}

describe('N54 across the store, restores and BrandAgent (failures 1 to 3)', () => {
  beforeEach(async () => {
    await db.prepare('DELETE FROM proactive_gate').run()
    // The lines' actors (audit_log and activity_lines name members).
    await person(db, ADMIN, 'admin')
    await db.prepare("INSERT INTO members (id, kind, status, created_at_ms) VALUES (?, 'inhouse', 'active', 1) ON CONFLICT (id) DO NOTHING").bind(INHOUSE).run()
  })

  it('property: for any sequence of flips, budget changes, quiet edits, pauses, restores and agent resets, a fresh read is the model\'s answer, off starts nothing and no epoch comes back', async () => {
    // Outside quiet hours for every window above (12:00 in New York), so turning on is refused only for the brief.
    const noon = Date.parse('2026-06-01T16:00:00Z')
    await fc.assert(fc.asyncProperty(fc.array(stepArb, { minLength: 4, maxLength: 24 }), async steps => { await runSequence(steps, noon) }), {
      numRuns: DB_RUNS,
      examples: [
        // #830's note: a restore puts the gate's epoch past BrandAgent's; turning on must pass both.
        [[{ k: 'budget', by: 'admin', usd: 100 }, { k: 'on', by: 'admin' }, { k: 'restore' }, { k: 'on', by: 'inhouse' }, { k: 'off', by: 'inhouse' }, { k: 'on', by: 'admin' }]],
        // BrandAgent comes back behind the gate, then a restore: the next on passes the row's epoch, not just BrandAgent's.
        [[{ k: 'budget', by: 'admin', usd: 50 }, { k: 'on', by: 'admin' }, { k: 'off', by: 'admin' }, { k: 'on', by: 'admin' }, { k: 'agent_reset' }, { k: 'restore' }, { k: 'on', by: 'admin' }]],
        // The Inhouse team before any Admin budget, then raising one.
        [[{ k: 'on', by: 'inhouse' }, { k: 'budget', by: 'inhouse', usd: 20 }, { k: 'budget', by: 'admin', usd: 30 }, { k: 'budget', by: 'inhouse', usd: 40 }, { k: 'on', by: 'inhouse' }, { k: 'pause' }, { k: 'resume' }]],
        // #836's review (seed 1394064757): D1 and BrandAgent both wiped, so epoch 1 is new again.
        [[{ k: 'budget', by: 'admin', usd: 10 }, { k: 'on', by: 'admin' }, { k: 'drop_row' }, { k: 'budget', by: 'admin', usd: 10 }, { k: 'agent_reset' }, { k: 'on', by: 'admin' }]],
        // A corrupt row while on: off for every start; the Inhouse team's other changes refused, its off repairs it.
        [[{ k: 'budget', by: 'admin', usd: 100 }, { k: 'on', by: 'admin' }, { k: 'corrupt' }, { k: 'budget', by: 'inhouse', usd: 50 }, { k: 'off', by: 'inhouse' }, { k: 'on', by: 'admin' }, { k: 'budget', by: 'admin', usd: 60 }, { k: 'on', by: 'admin' }]],
        // Quiet hours over the brief, refused while off as well as on.
        [[{ k: 'quiet', from: '22:00', to: '08:00' }, { k: 'budget', by: 'admin', usd: 30 }, { k: 'on', by: 'admin' }, { k: 'quiet', from: '00:00', to: '08:00' }]],
      ],
    })
    for (const [what, n] of Object.entries(reached)) expect(n, what).toBeGreaterThan(0)
  })
})
