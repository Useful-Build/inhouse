// Stage 1 M5-L (N58): the pool's readers. Route 42 and the `usage` store's `pool` view on the real migrations, numbers
// from literal fixtures. Ways it can fail, written down first:
//  1. a pool row offered as a month of chat's (the month list), or a pool turn counted in chat's totals, rows or days;
//  2. route 42 carrying `pool` where Proactive isn't built (the product build), or missing it where it is;
//  3. the pool's numbers wrong: the cap not the gate's now (0 while off), spent not the pool row's, today not today's held
//     plus spent in the brand's zone, the share not the cap over the month's days;
//  4. the state not the reserve's own rule for a start hold that isn't urgent (`off`, `month_spent`, `day_stopped`,
//     `urgent_only`, `ok`); a finished month read with today's cap or a today.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { UsageDataSchema } from '../../shared/contract/usage.ts'
import { openStores } from '../db/stores.ts'
import { ctx, personPrincipal } from '../db/test-support.ts'
import { getUsage, usageRoute } from './api.ts'
import { createUsageLedger } from './ledger.ts'
import { poolState } from './store.ts'
import { db, poolTurnIn, resetUsage, setGate, setSetting, turnIn } from './test-fixtures.ts'

const stores = openStores(env)
const ledger = createUsageLedger({ db, proactiveBuild: true })
/** 2026-11-15 12:00 UTC; November has 30 days. */
const NOW = Date.UTC(2026, 10, 15, 12, 0)

const read = async (handler: typeof getUsage, query = '', routeEnv?: object) => {
  const { c } = ctx(stores, personPrincipal('m_u_ada', 'member'), { path: `/api/usage${query}`, nowMs: NOW })
  const res = await handler(routeEnv === undefined ? c : { ...c, env: routeEnv })
  expect(res.status).toBe(200)
  return UsageDataSchema.parse(await res.json())
}
const testBuild = usageRoute({ testBuild: true })
const ON = { INHOUSE_TEST_BUILD: '1' }

beforeEach(async () => {
  await resetUsage('$10')
  await setGate({ enabled: true, budgetMicro: 30_000_000 })
})

describe('route 42 and the pool (failures 1, 2)', () => {
  it('carries `pool` only where Proactive is built, and chat\'s numbers are the same with background spend beside them', async () => {
    await ledger.reserve(turnIn('chat', { nowMs: NOW, memberId: 'm_u_ada' }))
    await ledger.settle('chat', 1_000_000, NOW)
    const chatOnly = await read(testBuild, '', ON)
    // Background spend this month and in October: a turn, a call, and an October pool row.
    await ledger.reserve(poolTurnIn('bg', { nowMs: NOW, urgent: true }))
    await ledger.settle('bg', 400_000, NOW)
    await ledger.reserveCall({ callId: 'tc', nowMs: NOW, holdMicro: 50_000, urgent: true })
    await ledger.settleCall('tc', 20_000, NOW)
    await ledger.reserve(poolTurnIn('oct', { nowMs: Date.UTC(2026, 9, 20, 12), urgent: true }))
    await ledger.settle('oct', 100_000, NOW)

    const product = await read(getUsage, '', ON)
    expect(product.pool).toBeUndefined()
    expect(await read(testBuild)).not.toHaveProperty('pool')
    const built = await read(testBuild, '', ON)
    const { pool, ...chat } = built
    const { pool: before, ...chatBefore } = chatOnly
    expect(chat).toEqual(chatBefore)
    expect(product).toEqual(chatBefore)
    // Only months with chat's own rows: the pool's October row isn't one.
    expect(chat.months).toEqual(['2026-11'])
    expect(chat.total).toEqual({ minor: 100, currency: 'USD' })
    expect(before).toEqual({ capMicro: 30_000_000, spentMicro: 0, todayMicro: 0, dayShareMicro: 1_000_000, state: 'ok' })
    expect(pool).toEqual({ capMicro: 30_000_000, spentMicro: 420_000, todayMicro: 420_000, dayShareMicro: 1_000_000, state: 'ok' })
  })

  it('a finished month shows the cap its pool row recorded and no today', async () => {
    await ledger.reserve(poolTurnIn('oct', { nowMs: Date.UTC(2026, 9, 20, 12), urgent: true }))
    await ledger.settle('oct', 100_000, NOW)
    await setGate({ enabled: false, budgetMicro: 30_000_000 })
    // October's row recorded $30 when it reserved; 31 days.
    expect((await read(testBuild, '?month=2026-10', ON)).pool)
      .toEqual({ capMicro: 30_000_000, spentMicro: 100_000, todayMicro: 0, dayShareMicro: 967_741, state: 'ok' })
    // This month, switched off: the cap is 0 now.
    expect((await read(testBuild, '', ON)).pool).toEqual({ capMicro: 0, spentMicro: 0, todayMicro: 0, dayShareMicro: 0, state: 'off' })
    // A month with no pool row: nothing recorded, off.
    expect((await read(testBuild, '?month=2026-09', ON)).pool).toEqual({ capMicro: 0, spentMicro: 0, todayMicro: 0, dayShareMicro: 0, state: 'off' })
  })
})

describe('the pool view (failures 3, 4)', () => {
  it('reads today in the brand\'s zone and states the reserve\'s own rule', async () => {
    await setSetting('g:tz', 'America/New_York')
    const late = Date.UTC(2026, 10, 16, 3, 0) // 22:00 on the 15th in New York
    await ledger.reserve(poolTurnIn('a', { nowMs: late, holdMicro: 600_000 }))
    const view = (nowMs: number) => stores.usage.pool({ month: null, nowMs, buildOn: true })
    // $0.60 held on the 15th: a start hold more makes $0.85 > $0.80: urgent only.
    expect(await view(late)).toEqual({ capMicro: 30_000_000, spentMicro: 0, todayMicro: 600_000, dayShareMicro: 1_000_000, state: 'urgent_only' })
    // The 16th (New York) has nothing yet.
    expect(await view(Date.UTC(2026, 10, 16, 12, 0))).toMatchObject({ todayMicro: 0, state: 'ok' })
    // The build off: the cap is 0 whatever the gate says.
    expect(await stores.usage.pool({ month: null, nowMs: late, buildOn: false })).toMatchObject({ capMicro: 0, state: 'off' })
    // A month after this one: none.
    expect(await stores.usage.pool({ month: '2026-12', nowMs: late, buildOn: true })).toBeNull()
  })

  it('states each pool state at its edges', () => {
    const at = (capMicro: number, spentMicro: number, dayMicro: number) => poolState({ capMicro, spentMicro, dayMicro, days: 30 })
    expect(at(0, 0, 0)).toBe('off')
    expect(at(30_000_000, 29_750_000, 0)).toBe('ok')
    expect(at(30_000_000, 29_750_001, 0)).toBe('month_spent')
    // Share $1: a start hold on $0.55 makes $0.80 (ok), on $0.56 $0.81 (urgent only); on $2.75 $3.00, on $2.76 past it.
    expect(at(30_000_000, 0, 550_000)).toBe('ok')
    expect(at(30_000_000, 0, 560_000)).toBe('urgent_only')
    expect(at(30_000_000, 0, 2_750_000)).toBe('urgent_only')
    expect(at(30_000_000, 0, 2_750_001)).toBe('day_stopped')
  })
})
