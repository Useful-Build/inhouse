// Stage 1 M5-A: Proactive's settings, the pool and the Slack channel list (shared/contract/proactive.ts). Ways they can go wrong,
// written first:
//  1. a budget outside $10 to $1,000, or a fraction of a micro-dollar, is taken (Q1's bounds are the shape's, so no handler can forget them);
//  2. a time that isn't `HH:MM` (24:00, 7:30, 07:60) is taken for quiet hours or the brief;
//  3. a settings update that changes nothing, or carries a key that isn't one of the five, is taken;
//  4. a channel list takes a private (`G`), a user (`U`) or a direct (`D`) id, a repeat, or more than 50;
//  5. the quotas drift from the plan: N59's table is the one place they're written.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import {
  GATE_ANSWERS, GATE_OPS, LocalTimeSchema, MICRO_PER_USD, POOL_STATES, PROACTIVE_BUDGET_MICRO, PROACTIVE_BUDGET_USD, PROACTIVE_DEFAULTS,
  PROACTIVE_QUOTAS, PROACTIVE_SLACK_CHANNELS_MAX, ProactivePoolSchema, ProactiveStateSchema, ProactiveUpdateSchema, ProactiveSlackChannelsSchema,
  PutProactiveSlackChannelsSchema,
} from './proactive.ts'

const m = 'm_0123456789abcdef0123456789abcdef'
const at = { iso: '2026-11-30T08:00:00.000Z', ms: Date.UTC(2026, 10, 30, 8) }
const pool = { capMicro: 100 * MICRO_PER_USD, spentMicro: 0, todayMicro: 0, dayShareMicro: 3_333_333, state: 'ok' as const }
const state = {
  available: true, enabled: false, budgetMicro: null, budgetSetBy: null, adminBudgetSet: false, quietFrom: '20:00', quietTo: '07:00', briefAt: '07:30',
  epoch: 0, rev: 0, updatedBy: null, updatedAt: null, pool: { ...pool, capMicro: 0, state: 'off' as const }, unreadable: false,
}
const ok = (schema: { safeParse(v: unknown): { success: boolean } }, v: unknown) => schema.safeParse(v).success

describe('the budget (failure 1)', () => {
  it('is $10 to $1,000, suggested $100, in micro-USD', () => {
    expect(PROACTIVE_BUDGET_USD).toEqual({ min: 10, max: 1000, suggested: 100 })
    expect(PROACTIVE_BUDGET_MICRO).toEqual({ min: 10_000_000, max: 1_000_000_000, suggested: 100_000_000 })
  })
  test.prop([fc.integer({ min: 10_000_000, max: 1_000_000_000 })])('every whole micro-dollar amount inside the bounds is taken', budgetMicro => {
    expect(ok(ProactiveUpdateSchema, { ifRev: 1, budgetMicro })).toBe(true)
  })
  test.prop([fc.oneof(fc.integer({ min: -2_000_000_000, max: 9_999_999 }), fc.integer({ min: 1_000_000_001, max: 40_000_000_000 }))])(
    'every amount outside them is refused', budgetMicro => {
      expect(ok(ProactiveUpdateSchema, { ifRev: 1, budgetMicro })).toBe(false)
    })
  test.prop([fc.double({ min: 10_000_000, max: 1_000_000_000, noInteger: true })])('a fraction of a micro-dollar is refused', budgetMicro => {
    expect(ok(ProactiveUpdateSchema, { ifRev: 1, budgetMicro })).toBe(false)
  })
})

describe('local times (failure 2)', () => {
  test.prop([fc.integer({ min: 0, max: 23 }), fc.integer({ min: 0, max: 59 })])('every HH:MM of the day is taken', (h, min) => {
    expect(LocalTimeSchema.safeParse(`${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`).success).toBe(true)
  })
  it('refuses a time that is not HH:MM', () => {
    for (const bad of ['24:00', '7:30', '07:60', '07:5', '0730', '07:30:00', ' 07:30', '07.30', '', '-1:00', '19:00pm']) expect(LocalTimeSchema.safeParse(bad).success, bad).toBe(false)
  })
  it('the defaults are valid times, quiet 20:00 to 07:00 and the brief at 07:30 (Q2)', () => {
    for (const v of Object.values(PROACTIVE_DEFAULTS)) expect(LocalTimeSchema.safeParse(v).success, v).toBe(true)
    expect(PROACTIVE_DEFAULTS).toEqual({ quietFrom: '20:00', quietTo: '07:00', briefAt: '07:30' })
  })
})

describe('route 181 takes a change, and only the five fields (failure 3)', () => {
  it('takes each field alone', () => {
    for (const change of [{ enabled: true }, { enabled: false }, { budgetMicro: 100_000_000 }, { quietFrom: '19:00' }, { quietTo: '08:00' }, { briefAt: '07:30' }])
      expect(ok(ProactiveUpdateSchema, { ifRev: 3, ...change }), JSON.stringify(change)).toBe(true)
  })
  it('refuses a change that changes nothing, a missing or negative rev, and an unknown key', () => {
    expect(ok(ProactiveUpdateSchema, { ifRev: 3 })).toBe(false)
    expect(ok(ProactiveUpdateSchema, { enabled: true })).toBe(false)
    expect(ok(ProactiveUpdateSchema, { ifRev: -1, enabled: true })).toBe(false)
    expect(ok(ProactiveUpdateSchema, { ifRev: 1.5, enabled: true })).toBe(false)
    for (const extra of ['epoch', 'budgetSetBy', 'budgetUsd', 'on', 'pool']) expect(ok(ProactiveUpdateSchema, { ifRev: 1, enabled: true, [extra]: 1 }), extra).toBe(false)
    expect(ok(ProactiveUpdateSchema, { ifRev: 1, enabled: 'yes' })).toBe(false)
  })
})

describe('route 180 and the pool', () => {
  it('parses a never-saved state and a live one', () => {
    expect(ok(ProactiveStateSchema, state)).toBe(true)
    expect(ok(ProactiveStateSchema, { ...state, enabled: true, budgetMicro: 100_000_000, budgetSetBy: m, adminBudgetSet: true, epoch: 2, rev: 5, updatedBy: m, updatedAt: at, pool })).toBe(true)
  })
  it('refuses a state with a field missing, an unknown pool state or an extra key', () => {
    const { pool: _p, ...noPool } = state
    expect(ok(ProactiveStateSchema, noPool)).toBe(false)
    expect(ok(ProactiveStateSchema, { ...state, pool: { ...pool, state: 'busy' } })).toBe(false)
    expect(ok(ProactiveStateSchema, { ...state, name: 'x' })).toBe(false)
    expect(ok(ProactiveStateSchema, { ...state, quietFrom: '25:00' })).toBe(false)
  })
  it('names each pool state and refuses any other', () => {
    expect([...POOL_STATES]).toEqual(['off', 'ok', 'urgent_only', 'day_stopped', 'month_spent'])
    for (const s of POOL_STATES) expect(ok(ProactivePoolSchema, { ...pool, state: s }), s).toBe(true)
    expect(ok(ProactivePoolSchema, { ...pool, capMicro: -1 })).toBe(false)
    expect(ok(ProactivePoolSchema, { ...pool, spentMicro: 1.5 })).toBe(false)
  })
  it('the gate has the seven ops and seven answers N57 names', () => {
    expect([...GATE_OPS]).toEqual(['poll', 'triage', 'run_start', 'turn_start', 'grant_send', 'slack_line', 'brief'])
    expect([...GATE_ANSWERS]).toEqual(['go', 'urgent_only', 'wait_quiet', 'off', 'paused', 'budget_month', 'budget_day', 'tz_invalid'])
  })
})

describe('the channels background work may read (failure 4)', () => {
  const channel = (n: number) => `C${String(n).padStart(9, '0')}`
  it('takes public channel ids and nothing else', () => {
    expect(ok(PutProactiveSlackChannelsSchema, { channelIds: ['C0TEST0001', 'C0TEST0002'], ifRev: 0 })).toBe(true)
    expect(ok(PutProactiveSlackChannelsSchema, { channelIds: [], ifRev: 0 })).toBe(true)
    for (const bad of ['G0TEST0001', 'U0TEST0001', 'D0TEST0001', 'c0test0001', 'C0TEST', '#general', ''])
      expect(ok(PutProactiveSlackChannelsSchema, { channelIds: [bad], ifRev: 0 }), bad).toBe(false)
  })
  it('refuses a repeat, an unknown key and a list past 50', () => {
    expect(ok(PutProactiveSlackChannelsSchema, { channelIds: ['C0TEST0001', 'C0TEST0001'], ifRev: 0 })).toBe(false)
    expect(ok(PutProactiveSlackChannelsSchema, { channelIds: [], ifRev: 0, alertsChannelId: 'C0TEST0001' })).toBe(false)
  })
  test.prop([fc.integer({ min: 0, max: 80 })])('the list holds at most 50', n => {
    const channelIds = Array.from({ length: n }, (_, i) => channel(i))
    expect(ok(PutProactiveSlackChannelsSchema, { channelIds, ifRev: 0 })).toBe(n <= PROACTIVE_SLACK_CHANNELS_MAX)
    expect(ok(ProactiveSlackChannelsSchema, { rev: 1, channels: channelIds.map(channelId => ({ channelId, name: 'general' })) })).toBe(n <= PROACTIVE_SLACK_CHANNELS_MAX)
  })
})

describe("N59's quotas (failure 5)", () => {
  it('say what the plan says', () => {
    expect(PROACTIVE_QUOTAS).toMatchObject({
      scriptsPerUtcDay: 150, plannedPollsPerDay: 150, triageCallsPerDay: 200, triageCandidatesPerCall: 10, triageCallsPerPoll: 2, runsPerDay: 6, runsAtOnce: 1,
      runCeilingMicro: 1_000_000, runSteps: 25, runMinutes: 45, cardsWaiting: 10, urgentLinesPerDay: 5, openFindings: 200, activeChecks: 10, suggestedChecks: 20,
      everyMin: 30, everyMax: 1440, grantDays: 90, ordersPerAction: 5, urgentOnlyShare: 0.8, dayStopTimes: 3,
    })
  })
  it('the planned polls a day are inside the hub counter, which is inside the 300 a day', () => {
    expect(PROACTIVE_QUOTAS.plannedPollsPerDay).toBeLessThanOrEqual(PROACTIVE_QUOTAS.scriptsPerUtcDay)
    expect(PROACTIVE_QUOTAS.scriptsPerUtcDay).toBeLessThan(300)
  })
  it('ten checks every two hours is 120 polls a day, inside the planned-polls quota (Q4)', () => {
    expect(PROACTIVE_QUOTAS.activeChecks * (24 * 60 / 120)).toBeLessThanOrEqual(PROACTIVE_QUOTAS.plannedPollsPerDay)
  })
  it('a run holds at most the whole minimum budget, and the minimum budget over 31 days still covers a run start hold of $0.25', () => {
    expect(PROACTIVE_QUOTAS.runCeilingMicro).toBeLessThan(PROACTIVE_BUDGET_MICRO.min)
    expect(PROACTIVE_BUDGET_MICRO.min / 31).toBeGreaterThanOrEqual(250_000)
  })
})
