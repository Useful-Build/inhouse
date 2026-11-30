// The `usagePool` op (Stage 1 M5-L) through `runTestFakes`, on the real D1. Ways it can fail, written down first:
//  1. a malformed body (an unknown field, a bad month or day, a negative amount) isn't a 400, or writes anyway;
//  2. it touches anything but the pool's month row and the named day row (chat's row, a hold);
//  3. the hook's `reset` leaves a set spend behind instead of what the settled turns and calls add up to.
import { env as baseEnv } from 'cloudflare:workers'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createUsageLedger } from '../../usage/ledger.ts'
import { db, monthRow, poolTurnIn, resetUsage, setGate, turnIn } from '../../usage/test-fixtures.ts'
import { runTestFakes, type TestFakesEnv } from '../test-fakes.ts'

const env: TestFakesEnv = { DB: (baseEnv as unknown as { DB: D1Database }).DB, HUB_CONNECT: { testFakes: async () => ({ ok: true, value: { reset: true } }) } }
const NOW = Date.UTC(2026, 10, 15, 12, 0)
const ledger = createUsageLedger({ db, proactiveBuild: true })

beforeEach(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  await resetUsage('$10')
  await setGate({ enabled: true, budgetMicro: 30_000_000 })
})

describe('the usagePool op', () => {
  it('sets the pool\'s spend for a month and a day, and nothing else', async () => {
    await ledger.reserve(turnIn('chat', { nowMs: NOW }))
    await ledger.reserve(poolTurnIn('bg', { nowMs: NOW, urgent: true }))
    const chat = await monthRow('2026-11')
    const r = await runTestFakes({ op: 'usagePool', month: '2026-11', spentMicro: 29_900_000, day: { day: '2026-11-15', spentMicro: 2_000_000 } }, env)
    expect(r).toEqual({ status: 200, body: {
      month: { cap_micro: 30_000_000, reserved_micro: 250_000, spent_micro: 29_900_000 },
      day: { reserved_micro: 250_000, spent_micro: 2_000_000 },
    } })
    expect(await monthRow('2026-11')).toEqual(chat)
    // The ledger reads it: the month can't take a start hold.
    expect(await ledger.reserve(poolTurnIn('next', { nowMs: NOW, urgent: true }))).toEqual({ refused: 'budget_month' })
    // A month with no row yet: made with a cap of 0 (the next reserve refreshes it).
    expect(await runTestFakes({ op: 'usagePool', month: '2026-12', spentMicro: 5 }, env))
      .toEqual({ status: 200, body: { month: { cap_micro: 0, reserved_micro: 0, spent_micro: 5 }, day: null } })
  })

  it('refuses a malformed body with a 400 and writes nothing', async () => {
    for (const body of [
      { op: 'usagePool', month: '2026-13', spentMicro: 1 },
      { op: 'usagePool', month: '2026-11', spentMicro: -1 },
      { op: 'usagePool', month: '2026-11', spentMicro: 1.5 },
      { op: 'usagePool', month: '2026-11', spentMicro: 1, reservedMicro: 1 },
      { op: 'usagePool', month: '2026-11', spentMicro: 1, day: { day: '2026-11-32', spentMicro: 1 } },
      { op: 'usagePool', month: '2026-11:proactive', spentMicro: 1 },
    ]) expect((await runTestFakes(body, env)).status, JSON.stringify(body)).toBe(400)
    expect(await db.prepare('SELECT COUNT(*) AS n FROM usage_months').first()).toEqual({ n: 0 })
  })

  it('reset puts every pool row\'s spend back to what its settled turns and calls add up to', async () => {
    await ledger.reserve(poolTurnIn('bg', { nowMs: NOW, urgent: true }))
    await ledger.settle('bg', 70_000, NOW)
    await ledger.reserveCall({ callId: 'tc', nowMs: NOW, holdMicro: 40_000, urgent: true })
    await ledger.settleCallAtBound('tc', NOW)
    await ledger.reserveCall({ callId: 'held', nowMs: NOW, holdMicro: 30_000, urgent: true })
    await runTestFakes({ op: 'usagePool', month: '2026-11', spentMicro: 29_000_000, day: { day: '2026-11-15', spentMicro: 9 } }, env)
    await runTestFakes({ op: 'reset' }, env)
    expect(await monthRow('2026-11:proactive')).toMatchObject({ spent_micro: 110_000, reserved_micro: 30_000 })
    expect(await db.prepare("SELECT spent_micro, reserved_micro FROM usage_pool_days WHERE day = '2026-11-15'").first())
      .toEqual({ spent_micro: 110_000, reserved_micro: 30_000 })
  })
})
