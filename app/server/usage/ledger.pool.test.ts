// Stage 1 M5-L (N58): the proactive pool on the real migrations (D1 in the Workers pool). Expected values are literals
// worked out here by hand, never read from the code under test. Ways it can fail, written down first:
//  1. a background turn or a triage call books to chat's month row, or a pool settle, close or release moves chat's row;
//  2. the pool's cap isn't 0 while the switch is off (no gate row, `enabled = 0`, or the build off), or isn't
//     MIN(budget, $1,000) while on, or isn't re-read at an extend (an off mid-run must stop its extends);
//  3. the pace: a non-urgent hold admitted past 80% of the day's share (or the 80% compared without the hold), an urgent
//     one refused by it, anything admitted past 3 times the share, or an extend refused by the pace (only the stop);
//  4. the day taken in UTC instead of the brand's zone, or re-bucketed by a zone edit after the admit; a month end or an
//     old month's hold booked to the wrong rows;
//  5. a budget lowered or raised mid-month not taking effect at the next reserve;
//  6. a background turn's ceiling (a run's $1, or the one named) not capping its extends; a chat turn given one;
//  7. a pool refusal shown as chat's `cap_reached`; chat's own `cap_reached` lost (the control);
//  8. the month's budget notice missing, sent twice in a month, sent while off, or sent for chat's cap;
//  9. a triage call: not held at its bound, an unclear outcome released at $0 instead of charged at the bound, a repeat
//     booking twice, a stale held call left held (or a fresh one swept), a cost for an unknown call lost silently;
// 10. a lost reply booking twice, and a batch that fails between two of its writes leaving any row changed;
// 11. the hourly sweep not settling a stranded background turn to its day.
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { StoreUnavailableError } from '../db/sql.ts'
import { createRunTokensTable } from '../do/brand-agent/tokens.ts'
import { createUsageLedger } from './ledger.ts'
import type { UsageLedger } from './ledger.ts'
import { sweepOnce } from './sweep.ts'
import {
  db, dayRow, failingDb, ledgerSnapshot, lossyDb, monthRow, poolTurnIn, resetUsage, setGate, setSetting, turnIn, turnRow,
} from './test-fixtures.ts'

const START = 250_000
/** 2026-11-15 12:00 UTC: noon in London (GMT in November). November has 30 days. */
const NOV = Date.UTC(2026, 10, 15, 12, 0)
const POOL = '2026-11:proactive'
const DAY = '2026-11-15'
/** $30 over 30 days: a day's share is $1, its 80% is $0.80 and 3 times it $3. */
const BUDGET = 30_000_000

const on = (o: Partial<{ db: D1Database; now: () => number }> = {}) => createUsageLedger({ db: o.db ?? db, proactiveBuild: true, ...(o.now ? { now: o.now } : {}) })
let ledger: UsageLedger

const notices = async () => (await db.prepare("SELECT id, audience, fields_json, source FROM notices WHERE template = 'proactive_paused' ORDER BY id").all()).results
const callRow = async (callId: string) => db.prepare('SELECT month, pool_day, reserved_micro, settled_micro, state FROM usage_calls WHERE call_id = ?').bind(callId).first()
const setPoolSpent = async (micro: number, key = POOL) =>
  db.prepare('INSERT INTO usage_months (month, cap_micro, spent_micro) VALUES (?, 0, ?) ON CONFLICT (month) DO UPDATE SET spent_micro = excluded.spent_micro').bind(key, micro).run()

beforeEach(async () => {
  await resetUsage('$10')
  await setGate({ enabled: true, budgetMicro: BUDGET })
  ledger = on()
})

describe('the pool row (failures 1, 2)', () => {
  it('books a background turn to `<month>:proactive` and its day, with the run\'s ceiling, and never touches chat\'s row', async () => {
    expect(await ledger.reserve(poolTurnIn('b1', { nowMs: NOV }))).toEqual({ reservedMicro: START })
    expect(await monthRow('2026-11')).toBeNull()
    expect(await monthRow(POOL)).toMatchObject({ cap_micro: BUDGET, reserved_micro: START, spent_micro: 0 })
    expect(await dayRow(DAY)).toEqual({ reserved_micro: START, spent_micro: 0 })
    expect(await db.prepare('SELECT month, pool_day, ceiling_micro FROM usage_turns WHERE turn_id = ?').bind('b1').first())
      .toEqual({ month: POOL, pool_day: DAY, ceiling_micro: 1_000_000 })
    await ledger.settle('b1', 120_000, NOV)
    expect(await monthRow(POOL)).toMatchObject({ reserved_micro: 0, spent_micro: 120_000 })
    expect(await dayRow(DAY)).toEqual({ reserved_micro: 0, spent_micro: 120_000 })
    expect(await monthRow('2026-11')).toBeNull()
  })

  it('leaves chat\'s row exactly as chat alone leaves it through a background turn\'s whole life', async () => {
    await ledger.reserve(turnIn('chat', { nowMs: NOV }))
    const chatBefore = await monthRow('2026-11')
    await ledger.reserve(poolTurnIn('b1', { nowMs: NOV, urgent: true }))
    expect(await ledger.extend('b1', 'k1', 300_000)).toEqual({ ok: true, ledgerHold: 550_000 })
    expect(await ledger.close('b1', 'k1', 200_000, 300_000)).toEqual({ ledgerHold: 300_000 })
    await ledger.release('b1', NOV)
    expect(await monthRow('2026-11')).toEqual(chatBefore)
    expect(await monthRow(POOL)).toMatchObject({ reserved_micro: 0, spent_micro: 200_000 })
    expect(await dayRow(DAY)).toEqual({ reserved_micro: 0, spent_micro: 200_000 })
  })

  it('has a cap of 0 with no gate row, with the gate off, with the build off, and for a row M5-S\'s parse calls corrupt', async () => {
    const refusedOff = async (l: UsageLedger, turnId: string) => {
      expect(await l.reserve(poolTurnIn(turnId, { nowMs: NOV, urgent: true }))).toEqual({ refused: 'budget_month' })
      expect(await monthRow(POOL)).toMatchObject({ cap_micro: 0, reserved_micro: 0 })
    }
    await db.prepare('DELETE FROM proactive_gate').run()
    await refusedOff(ledger, 'none')
    await setGate({ enabled: false, budgetMicro: BUDGET })
    await refusedOff(ledger, 'off')
    await setGate({ enabled: true, budgetMicro: BUDGET })
    await refusedOff(createUsageLedger({ db }), 'no-build')
    await refusedOff(createUsageLedger({ db, proactiveBuild: false }), 'build-false')
    // On with a budget the gate's parse rejects (#836: outside $10 to $1,000, or set by no member id): 0, never clamped.
    await setGate({ enabled: true, budgetMicro: 5_000_000_000 })
    await refusedOff(ledger, 'over-max')
    await setGate({ enabled: true, budgetMicro: 9_999_999 })
    await refusedOff(ledger, 'under-min')
    await setGate({ enabled: true, budgetMicro: BUDGET })
    await db.prepare("UPDATE proactive_gate SET budget_set_by = 'not a member'").run()
    await refusedOff(ledger, 'bad-setter')
    // The edges the parse takes: $1,000 and $10.
    await setGate({ enabled: true, budgetMicro: 1_000_000_000 })
    expect(await ledger.reserve(poolTurnIn('max', { nowMs: NOV }))).toEqual({ reservedMicro: START })
    expect(await monthRow(POOL)).toMatchObject({ cap_micro: 1_000_000_000 })
    await setGate({ enabled: true, budgetMicro: 10_000_000 })
    expect(await ledger.reserve(poolTurnIn('min', { nowMs: NOV, urgent: true }))).toEqual({ reservedMicro: START })
    // Nothing was ever charged to chat, and no paused notice while off.
    expect(await monthRow('2026-11')).toBeNull()
    expect(await notices()).toEqual([])
  })

  it('re-reads the cap at every extend: turned off mid-run, the run\'s extends are refused', async () => {
    await ledger.reserve(poolTurnIn('b1', { nowMs: NOV, urgent: true }))
    expect(await ledger.extend('b1', 'k1', 100_000)).toEqual({ ok: true, ledgerHold: 350_000 })
    await setGate({ enabled: false, budgetMicro: BUDGET })
    expect(await ledger.extend('b1', 'k2', 100_000)).toEqual({ refused: 'budget_month', ledgerHold: 350_000 })
    // A ledger built with the build off refuses it too, even with the gate back on.
    await setGate({ enabled: true, budgetMicro: BUDGET })
    expect(await createUsageLedger({ db }).extend('b1', 'k3', 100_000)).toEqual({ refused: 'budget_month', ledgerHold: 350_000 })
    expect(await ledger.extend('b1', 'k4', 100_000)).toEqual({ ok: true, ledgerHold: 450_000 })
  })
})

describe('the pace (failure 3)', () => {
  it('admits a non-urgent hold up to 80% of the day\'s share counting the hold, an urgent one up to 3 times it, then nothing', async () => {
    // Share $1. Non-urgent: 3 holds make $0.75; a 4th would make $1.00 > $0.80.
    for (const t of ['n1', 'n2', 'n3']) expect(await ledger.reserve(poolTurnIn(t, { nowMs: NOV }))).toEqual({ reservedMicro: START })
    expect(await ledger.reserve(poolTurnIn('n4', { nowMs: NOV }))).toEqual({ refused: 'pace' })
    // Urgent: on to $3.00 (12 holds in all), then the 13th would make $3.25 > $3.
    for (let i = 4; i <= 12; i++) expect(await ledger.reserve(poolTurnIn(`u${i}`, { nowMs: NOV, urgent: true }))).toEqual({ reservedMicro: START })
    expect(await ledger.reserve(poolTurnIn('u13', { nowMs: NOV, urgent: true }))).toEqual({ refused: 'budget_day' })
    expect(await ledger.reserve(poolTurnIn('n13', { nowMs: NOV }))).toEqual({ refused: 'budget_day' })
    expect(await dayRow(DAY)).toEqual({ reserved_micro: 3_000_000, spent_micro: 0 })
    // Spent counts as much as held: settling at the hold changes nothing, and the next day starts again.
    await ledger.settle('n1', START, NOV)
    expect(await ledger.reserve(poolTurnIn('u14', { nowMs: NOV, urgent: true }))).toEqual({ refused: 'budget_day' })
    expect(await ledger.reserve(poolTurnIn('next', { nowMs: NOV + 24 * 3_600_000 }))).toEqual({ reservedMicro: START })
  })

  it('the 80% line is exact: a hold landing on it admits, one micro-dollar past it doesn\'t', async () => {
    expect(await ledger.reserve(poolTurnIn('a', { nowMs: NOV, holdMicro: 799_999 }))).toEqual({ reservedMicro: 799_999 })
    expect(await ledger.reserve(poolTurnIn('b', { nowMs: NOV, holdMicro: 1 }))).toEqual({ reservedMicro: 1 })
    expect(await ledger.reserve(poolTurnIn('c', { nowMs: NOV, holdMicro: 1 }))).toEqual({ refused: 'pace' })
    // The stop is exact too: up to $3.00 urgent, not a micro-dollar more.
    expect(await ledger.reserve(poolTurnIn('d', { nowMs: NOV, holdMicro: 2_200_000, urgent: true }))).toEqual({ reservedMicro: 2_200_000 })
    expect(await ledger.reserve(poolTurnIn('e', { nowMs: NOV, holdMicro: 1, urgent: true }))).toEqual({ refused: 'budget_day' })
  })

  it('an extend counts on the day and stops at 3 times the share, never at the pace', async () => {
    for (const t of ['n1', 'n2']) await ledger.reserve(poolTurnIn(t, { nowMs: NOV, ceilingMicro: 5_000_000 }))
    // $0.50 held; an extend of $1.00 makes $1.50: past 80% (the pace), under $3 (the stop): granted.
    expect(await ledger.extend('n1', 'k1', 1_000_000)).toEqual({ ok: true, ledgerHold: 1_250_000 })
    expect(await dayRow(DAY)).toEqual({ reserved_micro: 1_500_000, spent_micro: 0 })
    // $1.50 + $1.55 = $3.05 > $3: refused, the hold unchanged.
    expect(await ledger.extend('n2', 'k2', 1_550_000)).toEqual({ refused: 'budget_day', ledgerHold: START })
    expect(await ledger.extend('n2', 'k3', 1_500_000)).toEqual({ ok: true, ledgerHold: 1_750_000 })
    expect(await dayRow(DAY)).toEqual({ reserved_micro: 3_000_000, spent_micro: 0 })
    // A close gives the difference back to the day.
    expect(await ledger.close('n2', 'k3', 400_000, START)).toEqual({ ledgerHold: START })
    expect(await dayRow(DAY)).toEqual({ reserved_micro: 1_500_000, spent_micro: 0 })
  })
})

describe('the brand\'s day and month (failures 4, 5)', () => {
  it('takes the day in the brand\'s zone and keeps it on the turn through a zone edit', async () => {
    await setSetting('g:tz', 'America/New_York')
    // 2026-11-16 03:00 UTC is 22:00 on the 15th in New York.
    const late = Date.UTC(2026, 10, 16, 3, 0)
    await ledger.reserve(poolTurnIn('b1', { nowMs: late }))
    expect(await turnRow('b1')).toMatchObject({ month: POOL })
    expect(await dayRow('2026-11-15')).toEqual({ reserved_micro: START, spent_micro: 0 })
    expect(await dayRow('2026-11-16')).toBeNull()
    await setSetting('g:tz', 'Europe/London')
    await ledger.settle('b1', 90_000, late)
    expect(await dayRow('2026-11-15')).toEqual({ reserved_micro: 0, spent_micro: 90_000 })
    expect(await dayRow('2026-11-16')).toBeNull()
  })

  it('a month end starts new rows with the new month\'s days, and an old month\'s hold settles to its own rows', async () => {
    const lastNight = Date.UTC(2026, 10, 30, 23, 30)
    const firstMorning = Date.UTC(2026, 11, 1, 0, 30)
    await ledger.reserve(poolTurnIn('nov', { nowMs: lastNight }))
    expect(await ledger.reserve(poolTurnIn('dec', { nowMs: firstMorning }))).toEqual({ reservedMicro: START })
    expect(await turnRow('dec')).toMatchObject({ month: '2026-12:proactive' })
    expect(await dayRow('2026-12-01')).toEqual({ reserved_micro: START, spent_micro: 0 })
    await ledger.settle('nov', 70_000, firstMorning)
    expect(await monthRow(POOL)).toMatchObject({ reserved_micro: 0, spent_micro: 70_000 })
    expect(await dayRow('2026-11-30')).toEqual({ reserved_micro: 0, spent_micro: 70_000 })
    expect(await monthRow('2026-12:proactive')).toMatchObject({ reserved_micro: START, spent_micro: 0 })
    // December has 31 days: $31 makes a $1 share there, so its 80% line takes 3 holds and refuses the 4th.
    await setGate({ enabled: true, budgetMicro: 31_000_000 })
    for (const t of ['d2', 'd3']) expect(await ledger.reserve(poolTurnIn(t, { nowMs: firstMorning }))).toEqual({ reservedMicro: START })
    expect(await ledger.reserve(poolTurnIn('d4', { nowMs: firstMorning }))).toEqual({ refused: 'pace' })
  })

  it('a budget lowered or raised mid-month takes effect at the next reserve', async () => {
    for (const t of ['a', 'b']) await ledger.reserve(poolTurnIn(t, { nowMs: NOV }))
    // $15 over 30 days: a $0.50 share, its 80% $0.40: the day's $0.50 is already past it.
    await setGate({ enabled: true, budgetMicro: 15_000_000 })
    expect(await ledger.reserve(poolTurnIn('c', { nowMs: NOV }))).toEqual({ refused: 'pace' })
    expect(await monthRow(POOL)).toMatchObject({ cap_micro: 15_000_000 })
    await setGate({ enabled: true, budgetMicro: 60_000_000 })
    expect(await ledger.reserve(poolTurnIn('d', { nowMs: NOV }))).toEqual({ reservedMicro: START })
    // Lowered below what the month has spent: the month is spent.
    await setPoolSpent(12_000_000)
    await setGate({ enabled: true, budgetMicro: 12_000_000 })
    expect(await ledger.reserve(poolTurnIn('e', { nowMs: NOV, urgent: true }))).toEqual({ refused: 'budget_month' })
  })
})

describe('a turn\'s own ceiling (failure 6)', () => {
  beforeEach(async () => { await setGate({ enabled: true, budgetMicro: 300_000_000 }) })

  it('caps a background turn at the run\'s $1 by default and at a lower one when named', async () => {
    await ledger.reserve(poolTurnIn('run', { nowMs: NOV }))
    expect(await ledger.extend('run', 'k1', 750_000)).toEqual({ ok: true, ledgerHold: 1_000_000 })
    expect(await ledger.extend('run', 'k2', 1)).toEqual({ refused: 'turn_budget', ledgerHold: 1_000_000 })
    await ledger.reserve(poolTurnIn('low', { nowMs: NOV, ceilingMicro: 400_000 }))
    expect(await ledger.extend('low', 'k1', 200_000)).toEqual({ refused: 'turn_budget', ledgerHold: START })
    expect(await ledger.extend('low', 'k2', 150_000)).toEqual({ ok: true, ledgerHold: 400_000 })
    // Named above the model's ceiling, the model's wins (Haiku 5.5: $5.32).
    await ledger.reserve(poolTurnIn('high', { nowMs: NOV, ceilingMicro: 50_000_000, model: 'claude-haiku-5-5', urgent: true }))
    expect(await ledger.extend('high', 'k1', 5_100_000)).toEqual({ refused: 'turn_budget', ledgerHold: START })
    expect(await ledger.extend('high', 'k2', 5_050_000)).toEqual({ ok: true, ledgerHold: 5_300_000 })
  })

  it('a chat turn has none and keeps the model\'s', async () => {
    await resetUsage('$100')
    await ledger.reserve(turnIn('chat'))
    expect(await db.prepare('SELECT ceiling_micro, pool_day FROM usage_turns WHERE turn_id = ?').bind('chat').first()).toEqual({ ceiling_micro: null, pool_day: null })
    // Sonnet 5.5's $14.68, far above a run's $1: $14.65 is granted, a further $0.05 isn't.
    expect(await ledger.extend('chat', 'k1', 14_400_000)).toEqual({ ok: true, ledgerHold: 14_650_000 })
    expect(await ledger.extend('chat', 'k2', 50_000)).toEqual({ refused: 'turn_budget', ledgerHold: 14_650_000 })
  })
})

describe('refusal words (failure 7)', () => {
  it('a pool refusal is never `cap_reached`; chat at its cap still is (control), and the pool works with chat\'s cap spent', async () => {
    await resetUsage('$0.30')
    await setGate({ enabled: true, budgetMicro: BUDGET })
    expect(await ledger.reserve(turnIn('chat1'))).toEqual({ reservedMicro: START })
    await ledger.settle('chat1', 200_000, NOV)
    // Chat: $0.10 left, a $0.25 hold can't fit even alone.
    expect(await ledger.reserve(turnIn('chat2'))).toEqual({ refused: 'cap_reached' })
    // The pool, beside it: admitted.
    expect(await ledger.reserve(poolTurnIn('b1', { nowMs: NOV, urgent: true }))).toEqual({ reservedMicro: START })
    // The pool's month spent ($0.20 left): `budget_month`, on reserve, on extend and on a call.
    await setPoolSpent(BUDGET - 200_000)
    expect(await ledger.reserve(poolTurnIn('b2', { nowMs: NOV, urgent: true }))).toEqual({ refused: 'budget_month' })
    expect(await ledger.extend('b1', 'k1', 100_000)).toEqual({ refused: 'budget_month', ledgerHold: START })
    expect(await ledger.reserveCall({ callId: 'tc', nowMs: NOV, holdMicro: 300_000, urgent: true })).toEqual({ refused: 'budget_month' })
    // Other holds only: `budget_busy` (it may clear).
    await setPoolSpent(BUDGET - 400_000)
    expect(await ledger.reserve(poolTurnIn('b3', { nowMs: NOV, urgent: true }))).toEqual({ refused: 'budget_busy' })
  })
})

describe('the month\'s budget notice (failure 8)', () => {
  it('one Admins notice a month, written by the refused reserve, never while off and never for chat', async () => {
    // Chat's cap reached: no pool notice.
    await resetUsage('$0.20')
    expect(await ledger.reserve(turnIn('chat'))).toEqual({ refused: 'cap_reached' })
    // Off with nothing left: no notice either.
    await setGate({ enabled: false, budgetMicro: BUDGET })
    expect(await ledger.reserve(poolTurnIn('off', { nowMs: NOV, urgent: true }))).toEqual({ refused: 'budget_month' })
    expect(await notices()).toEqual([])
    // On, $0.20 left: a small call still fits, and no notice.
    await setGate({ enabled: true, budgetMicro: BUDGET })
    await setPoolSpent(BUDGET - 200_000)
    expect(await ledger.reserveCall({ callId: 'small', nowMs: NOV, holdMicro: 50_000, urgent: true })).toEqual({ reservedMicro: 50_000 })
    expect(await notices()).toEqual([])
    // A start hold doesn't: refused, and the notice.
    expect(await ledger.reserve(poolTurnIn('b1', { nowMs: NOV, urgent: true }))).toEqual({ refused: 'budget_month' })
    const one = [{ id: 'pp_2026-11', audience: 'admins', fields_json: '{}', source: 'proactive' }]
    expect(await notices()).toEqual(one)
    // Again, and by a call: still one.
    expect(await ledger.reserve(poolTurnIn('b2', { nowMs: NOV + 3_600_000, urgent: true }))).toEqual({ refused: 'budget_month' })
    expect(await ledger.reserveCall({ callId: 'big', nowMs: NOV, holdMicro: 400_000, urgent: true })).toEqual({ refused: 'budget_month' })
    expect(await notices()).toEqual(one)
    expect(await db.prepare("SELECT at_ms FROM notices WHERE id = 'pp_2026-11'").first()).toEqual({ at_ms: NOV })
    // December, spent: its own notice.
    await setPoolSpent(BUDGET, '2026-12:proactive')
    expect(await ledger.reserve(poolTurnIn('dec', { nowMs: Date.UTC(2026, 11, 2, 12), urgent: true }))).toEqual({ refused: 'budget_month' })
    expect((await notices()).map(n => (n as { id: string }).id)).toEqual(['pp_2026-11', 'pp_2026-12'])
  })
})

describe('the month used up by spend, not by a refusal (failure 8, Neon #837)', () => {
  /** This month's pool row has $0.50 left: one start hold fits, and spending it leaves less than a start hold. */
  const leave = async (micro: number) => setPoolSpent(BUDGET - micro)
  const ids = async () => (await notices()).map(n => (n as { id: string }).id)

  it('a settle that leaves the month unable to take a start hold writes the notice in its own batch', async () => {
    await ledger.reserve(poolTurnIn('b1', { nowMs: NOV, urgent: true }))
    await leave(500_000)
    // $0.50 left; settling $0.20 leaves $0.30: still a start hold's room. No notice.
    await ledger.settle('b1', 200_000, NOV)
    expect(await ids()).toEqual([])
    await ledger.reserve(poolTurnIn('b2', { nowMs: NOV, urgent: true }))
    // $0.30 left; settling $0.10 leaves $0.20: used up. The notice, once.
    await ledger.settle('b2', 100_000, NOV + 60_000)
    expect(await ids()).toEqual(['pp_2026-11'])
    expect(await db.prepare("SELECT at_ms FROM notices WHERE id = 'pp_2026-11'").first()).toEqual({ at_ms: NOV + 60_000 })
    // A repeat settle and a refused reserve after it: still one.
    await ledger.settle('b2', 100_000, NOV + 120_000)
    expect(await ledger.reserve(poolTurnIn('b3', { nowMs: NOV, urgent: true }))).toEqual({ refused: 'budget_month' })
    expect(await notices()).toHaveLength(1)
  })

  it('a release, a call\'s settle, its charge at the bound and the stale charge each write it the same way', async () => {
    const cases: [string, () => Promise<unknown>][] = [
      ['release', async () => { await ledger.reserve(poolTurnIn('r', { nowMs: NOV, urgent: true })); await ledger.extend('r', 'k', 50_000); await ledger.close('r', 'k', 120_000, START); await leave(360_000); await ledger.release('r', NOV) }],
      ['settleCall', async () => { await ledger.reserveCall({ callId: 'c', nowMs: NOV, holdMicro: 100_000, urgent: true }); await leave(200_000); await ledger.settleCall('c', 50_000, NOV) }],
      ['settleCallAtBound', async () => { await ledger.reserveCall({ callId: 'c', nowMs: NOV, holdMicro: 100_000, urgent: true }); await leave(200_000); await ledger.settleCallAtBound('c', NOV) }],
      ['settleStaleCalls', async () => { await ledger.reserveCall({ callId: 'c', nowMs: NOV, holdMicro: 100_000, urgent: true }); await leave(200_000); await ledger.settleStaleCalls(NOV + 11 * 60_000) }],
    ]
    for (const [name, run] of cases) {
      await resetUsage('$10')
      await setGate({ enabled: true, budgetMicro: BUDGET })
      await run()
      expect(await ids(), name).toEqual(['pp_2026-11'])
    }
  })

  it('never for a late settle of an earlier month, with the switch off, on a build without Proactive, or for chat', async () => {
    // October's turn settles in November and uses October up: October is over, no notice for either month.
    const oct = Date.UTC(2026, 9, 31, 12)
    await ledger.reserve(poolTurnIn('oct', { nowMs: oct, urgent: true }))
    await setPoolSpent(BUDGET - 300_000, '2026-10:proactive')
    await ledger.settle('oct', 200_000, NOV)
    expect(await monthRow('2026-10:proactive')).toMatchObject({ spent_micro: BUDGET - 100_000 })
    expect(await ids()).toEqual([])
    // This month, used up while the switch is off: no notice (the cap now is 0).
    await ledger.reserve(poolTurnIn('off', { nowMs: NOV, urgent: true }))
    await leave(300_000)
    await setGate({ enabled: false, budgetMicro: BUDGET })
    await ledger.settle('off', 200_000, NOV)
    expect(await ids()).toEqual([])
    // On again, but settled by a ledger whose build has no Proactive: none either.
    await setGate({ enabled: true, budgetMicro: BUDGET })
    await ledger.reserveCall({ callId: 'c', nowMs: NOV, holdMicro: 50_000, urgent: true })
    await createUsageLedger({ db }).settleCall('c', 10_000, NOV)
    expect(await ids()).toEqual([])
    // Chat's own cap used up by a settle: never a pool notice.
    await resetUsage('$0.30')
    await ledger.reserve(turnIn('chat'))
    await ledger.settle('chat', 290_000, NOV)
    expect(await ids()).toEqual([])
  })
})

describe('chat and the pool across one month end together (Neon #837)', () => {
  it('each turn books to its own month\'s row, before and after midnight, and neither moves the other', async () => {
    const lastHour = Date.UTC(2026, 9, 31, 23, 30)
    const firstHour = Date.UTC(2026, 10, 1, 0, 30)
    await ledger.reserve(turnIn('chat-oct', { nowMs: lastHour }))
    await ledger.reserve(poolTurnIn('bg-oct', { nowMs: lastHour, urgent: true }))
    await ledger.reserve(turnIn('chat-nov', { nowMs: firstHour }))
    await ledger.reserve(poolTurnIn('bg-nov', { nowMs: firstHour, urgent: true }))
    // Every one settles in November.
    await ledger.settle('chat-oct', 11_000, firstHour)
    await ledger.settle('bg-oct', 22_000, firstHour)
    await ledger.settle('chat-nov', 33_000, firstHour)
    await ledger.settle('bg-nov', 44_000, firstHour)
    expect(await monthRow('2026-10')).toMatchObject({ reserved_micro: 0, spent_micro: 11_000 })
    expect(await monthRow('2026-10:proactive')).toMatchObject({ reserved_micro: 0, spent_micro: 22_000 })
    expect(await monthRow('2026-11')).toMatchObject({ reserved_micro: 0, spent_micro: 33_000 })
    expect(await monthRow(POOL)).toMatchObject({ reserved_micro: 0, spent_micro: 44_000 })
    expect(await dayRow('2026-10-31')).toEqual({ reserved_micro: 0, spent_micro: 22_000 })
    expect(await dayRow('2026-11-01')).toEqual({ reserved_micro: 0, spent_micro: 44_000 })
  })
})

describe('triage calls (failure 9)', () => {
  it('holds the bound on the pool\'s month and day, settles from usage, and repeats are answered from the row', async () => {
    const call = { callId: 'tc1', nowMs: NOV, holdMicro: 40_000, urgent: false }
    expect(await ledger.reserveCall(call)).toEqual({ reservedMicro: 40_000 })
    expect(await ledger.reserveCall(call)).toEqual({ reservedMicro: 40_000 })
    expect(await callRow('tc1')).toEqual({ month: POOL, pool_day: DAY, reserved_micro: 40_000, settled_micro: 0, state: 'held' })
    expect(await monthRow(POOL)).toMatchObject({ reserved_micro: 40_000 })
    expect(await dayRow(DAY)).toEqual({ reserved_micro: 40_000, spent_micro: 0 })
    await ledger.settleCall('tc1', 12_345, NOV + 1_000)
    await ledger.settleCall('tc1', 99_999, NOV + 2_000)
    expect(await callRow('tc1')).toEqual({ month: POOL, pool_day: DAY, reserved_micro: 40_000, settled_micro: 12_345, state: 'settled' })
    expect(await monthRow(POOL)).toMatchObject({ reserved_micro: 0, spent_micro: 12_345 })
    expect(await dayRow(DAY)).toEqual({ reserved_micro: 0, spent_micro: 12_345 })
    expect(await monthRow('2026-11')).toBeNull()
  })

  it('an unclear outcome is charged at its bound; only a call proven unsent is released at $0', async () => {
    await ledger.reserveCall({ callId: 'unclear', nowMs: NOV, holdMicro: 40_000, urgent: false })
    await ledger.reserveCall({ callId: 'unsent', nowMs: NOV, holdMicro: 30_000, urgent: false })
    await ledger.settleCallAtBound('unclear', NOV)
    await ledger.releaseCall('unsent', NOV)
    // Each a no-op once ended, whichever is asked next.
    await ledger.releaseCall('unclear', NOV)
    await ledger.settleCallAtBound('unsent', NOV)
    expect(await callRow('unclear')).toMatchObject({ settled_micro: 40_000, state: 'settled' })
    expect(await callRow('unsent')).toMatchObject({ settled_micro: 0, state: 'released' })
    expect(await monthRow(POOL)).toMatchObject({ reserved_micro: 0, spent_micro: 40_000 })
    expect(await dayRow(DAY)).toEqual({ reserved_micro: 0, spent_micro: 40_000 })
  })

  it('a cost or a bound for a call that holds nothing throws; a release or a $0 settle of one is a no-op', async () => {
    await expect(ledger.settleCall('ghost', 1, NOV)).rejects.toThrow(/holds nothing/)
    await expect(ledger.settleCallAtBound('ghost', NOV)).rejects.toThrow(/holds nothing/)
    await ledger.releaseCall('ghost', NOV)
    await ledger.settleCall('ghost', 0, NOV)
    expect(await callRow('ghost')).toBeNull()
  })

  it('takes the pace: a non-urgent call is refused past 80%, an urgent one only past 3 times the share', async () => {
    await ledger.reserve(poolTurnIn('t', { nowMs: NOV, holdMicro: 790_000 }))
    expect(await ledger.reserveCall({ callId: 'n', nowMs: NOV, holdMicro: 20_000, urgent: false })).toEqual({ refused: 'pace' })
    expect(await ledger.reserveCall({ callId: 'u', nowMs: NOV, holdMicro: 20_000, urgent: true })).toEqual({ reservedMicro: 20_000 })
    expect(await ledger.reserveCall({ callId: 'big', nowMs: NOV, holdMicro: 2_200_000, urgent: true })).toEqual({ refused: 'budget_day' })
    expect(await callRow('n')).toBeNull()
  })

  it('charges every call held past 10 minutes at its bound in one pass, and leaves younger ones held', async () => {
    const MIN = 60_000
    await ledger.reserveCall({ callId: 'old', nowMs: NOV, holdMicro: 40_000, urgent: true })
    await ledger.reserveCall({ callId: 'edge', nowMs: NOV + MIN, holdMicro: 30_000, urgent: true })
    await ledger.reserveCall({ callId: 'done', nowMs: NOV, holdMicro: 20_000, urgent: true })
    await ledger.settleCall('done', 5_000, NOV)
    // Next day's call, also old: its own day row.
    await ledger.reserveCall({ callId: 'other-day', nowMs: NOV - 24 * 60 * MIN, holdMicro: 10_000, urgent: true })
    expect(await ledger.settleStaleCalls(NOV + 11 * MIN)).toEqual({ settled: 2 })
    expect(await callRow('old')).toMatchObject({ settled_micro: 40_000, state: 'settled' })
    expect(await callRow('other-day')).toMatchObject({ settled_micro: 10_000, state: 'settled' })
    // Held exactly 10 minutes: not yet.
    expect(await callRow('edge')).toMatchObject({ state: 'held' })
    expect(await monthRow(POOL)).toMatchObject({ reserved_micro: 30_000, spent_micro: 55_000 })
    expect(await dayRow(DAY)).toEqual({ reserved_micro: 30_000, spent_micro: 45_000 })
    expect(await dayRow('2026-11-14')).toEqual({ reserved_micro: 0, spent_micro: 10_000 })
    expect(await ledger.settleStaleCalls(NOV + 11 * MIN)).toEqual({ settled: 0 })
    expect(await ledger.settleStaleCalls(NOV + 11 * MIN + 1)).toEqual({ settled: 1 })
    expect(await monthRow(POOL)).toMatchObject({ reserved_micro: 0, spent_micro: 85_000 })
  })
})

describe('lost replies and failures between writes (failure 10)', () => {
  it('a reply lost after its batch committed is answered the same on retry, and books once', async () => {
    const lossy = lossyDb()
    const l = on({ db: lossy.db })
    const twice = async <T>(f: () => Promise<T>) => {
      lossy.loseNext()
      await expect(f()).rejects.toThrow(StoreUnavailableError)
      return f()
    }
    expect(await twice(() => l.reserve(poolTurnIn('b1', { nowMs: NOV, urgent: true })))).toEqual({ reservedMicro: START })
    expect(await twice(() => l.extend('b1', 'k1', 100_000))).toEqual({ ok: true, ledgerHold: 350_000 })
    expect(await twice(() => l.close('b1', 'k1', 60_000, START))).toEqual({ ledgerHold: START })
    await twice(() => l.settle('b1', 60_000, NOV))
    expect(await twice(() => l.reserveCall({ callId: 'c1', nowMs: NOV, holdMicro: 40_000, urgent: true }))).toEqual({ reservedMicro: 40_000 })
    await twice(() => l.settleCall('c1', 10_000, NOV))
    await l.reserveCall({ callId: 'c2', nowMs: NOV, holdMicro: 30_000, urgent: true })
    expect(await twice(() => l.settleStaleCalls(NOV + 11 * 60_000))).toEqual({ settled: 0 })
    expect(await callRow('c2')).toMatchObject({ state: 'settled', settled_micro: 30_000 })
    expect(await monthRow(POOL)).toMatchObject({ reserved_micro: 0, spent_micro: 100_000 })
    expect(await dayRow(DAY)).toEqual({ reserved_micro: 0, spent_micro: 100_000 })
    expect(lossy.lost()).toBe(7)
  })

  it('a batch that fails between any two of its writes changes nothing, and the same call then succeeds', async () => {
    const f = failingDb()
    const l = on({ db: f.db })
    /** Fails `run` at every gap in its batch (each time checking nothing moved), then runs it for real. */
    const atEveryGap = async <T>(run: () => Promise<T>): Promise<T> => {
      const before = await ledgerSnapshot()
      f.failNextAt(1)
      await expect(run()).rejects.toThrow(StoreUnavailableError)
      const n = f.size()
      expect(await ledgerSnapshot()).toBe(before)
      for (let at = 2; at < n; at++) {
        f.failNextAt(at)
        await expect(run()).rejects.toThrow(StoreUnavailableError)
        expect(await ledgerSnapshot(), `gap ${at} of ${n}`).toBe(before)
      }
      return run()
    }
    expect(await atEveryGap(() => l.reserve(poolTurnIn('b1', { nowMs: NOV, urgent: true })))).toEqual({ reservedMicro: START })
    expect(await atEveryGap(() => l.extend('b1', 'k1', 100_000))).toEqual({ ok: true, ledgerHold: 350_000 })
    expect(await atEveryGap(() => l.close('b1', 'k1', 60_000, START))).toEqual({ ledgerHold: START })
    await atEveryGap(() => l.settle('b1', 60_000, NOV))
    expect(await atEveryGap(() => l.reserveCall({ callId: 'c1', nowMs: NOV, holdMicro: 40_000, urgent: true }))).toEqual({ reservedMicro: 40_000 })
    await atEveryGap(() => l.settleCallAtBound('c1', NOV))
    await l.reserveCall({ callId: 'c2', nowMs: NOV, holdMicro: 30_000, urgent: true })
    await atEveryGap(() => l.releaseCall('c2', NOV))
    await l.reserveCall({ callId: 'c3', nowMs: NOV, holdMicro: 20_000, urgent: true })
    expect(await atEveryGap(() => l.settleStaleCalls(NOV + 11 * 60_000))).toEqual({ settled: 1 })
    // The paused notice's refused reserve: the same.
    await setPoolSpent(BUDGET - 100_000)
    expect(await atEveryGap(() => l.reserve(poolTurnIn('b2', { nowMs: NOV, urgent: true })))).toEqual({ refused: 'budget_month' })
    expect(await notices()).toHaveLength(1)
    expect(await monthRow(POOL)).toMatchObject({ reserved_micro: 0, spent_micro: BUDGET - 100_000 })
    expect(await dayRow(DAY)).toEqual({ reserved_micro: 0, spent_micro: 120_000 })
  })
})

describe('the hourly sweep (failure 11)', () => {
  it('settles a stranded background turn to its own month and day rows', async () => {
    const T = NOV + 3 * 3_600_000
    await ledger.reserve(poolTurnIn('stranded', { nowMs: NOV, urgent: true }))
    const r = await runInDurableObject(env.BRAND_AGENT.getByName('pool-sweep'), async (_i, state) => {
      createRunTokensTable(state.storage.sql)
      return sweepOnce({ db, sql: state.storage.sql, nowMs: T, turnCalls: () => ({ micro: 80_000 }) })
    })
    expect(r).toEqual({ candidates: 1, settled: 1, unsettled: 0, failed: 0 })
    expect(await monthRow(POOL)).toMatchObject({ reserved_micro: 0, spent_micro: 80_000 })
    expect(await dayRow(DAY)).toEqual({ reserved_micro: 0, spent_micro: 80_000 })
    expect(await monthRow('2026-11')).toBeNull()
  })
})

describe('jobs (Neon #837)', () => {
  it('a background turn is never a job\'s root: openJob refuses it and makes no job row', async () => {
    await ledger.reserve(poolTurnIn('bg', { nowMs: NOV, urgent: true }))
    await setSetting('s:job_cap', '$25')
    await expect(ledger.openJob({ jobId: 'job_bg', rootTurnId: 'bg', nowMs: NOV })).rejects.toThrow(/background turn/)
    expect(await db.prepare("SELECT COUNT(*) AS n FROM usage_jobs WHERE job_id = 'job_bg'").first()).toEqual({ n: 0 })
    expect(await turnRow('bg')).toMatchObject({ month: POOL, reserved_micro: START })
    // The control: a chat turn opens one.
    await ledger.reserve(turnIn('chat', { nowMs: NOV }))
    await ledger.openJob({ jobId: 'job_chat', rootTurnId: 'chat', nowMs: NOV })
    expect(await db.prepare("SELECT reserved_micro FROM usage_jobs WHERE job_id = 'job_chat'").first()).toEqual({ reserved_micro: START })
  })
})

describe('inputs', () => {
  it('refuses a background turn in a job, a zero or fractional hold, and a zero ceiling', async () => {
    await expect(ledger.reserve({ ...poolTurnIn('j'), jobId: 'job1' })).rejects.toThrow(/never part of a job/)
    await expect(ledger.reserve(poolTurnIn('h0', { holdMicro: 0 }))).rejects.toThrow(/positive/)
    await expect(ledger.reserve(poolTurnIn('h1', { holdMicro: 1.5 }))).rejects.toThrow(/integer/)
    await expect(ledger.reserve(poolTurnIn('c0', { ceilingMicro: 0 }))).rejects.toThrow(/positive/)
    await expect(ledger.reserveCall({ callId: 'z', nowMs: NOV, holdMicro: 0, urgent: true })).rejects.toThrow(/positive/)
    expect(await ledgerSnapshot()).toBe(JSON.stringify([[], [], [], [], [], []]))
  })
})
