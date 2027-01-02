// D1 refuses a statement with more than 100 bound values, and a claim it refuses is an approved send that never goes
// out. So what the claims bind must not grow with the operation table, and must stay far from the limit.
// https://developers.cloudflare.com/d1/platform/limits/
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { batchClaimStmt, itemClaimStmt } from '../outbox/batch/send.ts'
import { claimStmt } from '../outbox/claim.ts'
import { OPERATION_KEYS } from '../outbox/operations/index.ts'
import { claimGuardSql } from './claim-guard.ts'
import type { GuardTable } from './claim-guard.ts'

/** Well below D1's 100, and low enough that one more value for each operation would pass it. */
const BOUND_MAX = 40

const NO_EFFECTS = { money: false, customer: false, destructive: false, access: false, unreviewed: false } as const
const tableOf = (entry: GuardTable[keyof GuardTable]) => Object.fromEntries(OPERATION_KEYS.map(k => [k, entry])) as GuardTable
/** Every operation in none of the guard's lists, and every operation in all the lists its connector allows. */
const TABLES = {
  none: tableOf({ connector: 'shopify', memberMay: false, effects: NO_EFFECTS }),
  mcp: tableOf({ connector: 'mcp', memberMay: true, effects: { ...NO_EFFECTS, unreviewed: true } }),
  slack: tableOf({ connector: 'slack', memberMay: true, effects: { ...NO_EFFECTS, unreviewed: true } }),
}

describe('what a claim binds', () => {
  it(`each claim binds at most ${BOUND_MAX} values`, () => {
    const at = { actionId: 'ac_params', nowMs: 1, pauseGen: 0, stamp: 's' }
    const bound = {
      single: claimStmt(at).params.length,
      batch: batchClaimStmt(at).params.length,
      item: itemClaimStmt({ ...at, itemId: 'it_params' }).params.length,
    }
    expect(Object.entries(bound).filter(([, n]) => n > BOUND_MAX), `bound values: ${JSON.stringify(bound)}`).toEqual([])
  })

  it('the guard binds the same number of values whatever the operations are, and D1 runs it', async () => {
    const guards = Object.entries(TABLES).map(([name, table]) => ({ name, ...claimGuardSql('outbox_actions', table) }))
    const counts = Object.fromEntries(guards.map(g => [g.name, g.params.length]))
    expect(new Set(Object.values(counts)).size, `bound values: ${JSON.stringify(counts)}`).toBe(1)
    for (const g of guards) {
      expect(await env.DB.prepare(`SELECT COUNT(*) AS n FROM outbox_actions WHERE ${g.sql}`).bind(...g.params).first<number>('n')).toBe(0)
    }
  })
})
