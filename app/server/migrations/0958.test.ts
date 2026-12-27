// 0958_permission_uses_operation on top of every earlier migration, on a database of its own. Ways it can fail:
//  1. it changes more than the column, the trigger, the backfill and the index;
//  2. a stored use isn't given its grant's operation, or changes in anything else;
//  3. a use an older Worker inserts afterwards, naming no operation, isn't given one, so it never counts to the brand's day;
//  4. an insert that names the operation (the backup's restore) is overwritten, even where its grant is gone;
//  5. the reservation leaves it to the trigger, whose write D1 counts as a second change;
//  6. the brand's day sum doesn't use the index.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import { POLICY_REV } from '../permissions/policy.ts'
import { account, ceiling } from '../permissions/test-support.ts'
import { operationDayInUseSql, reserveUseSql } from '../permissions/uses.ts'
import { schemaOf } from '../testing/migration-kit.ts'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const db = e.RESTORE_DB
const OP = 'shopify.order.tag_add'
const DAY = '2026-11-26'

const GRANT = (id: string, operation: string) => db.prepare(
  `INSERT INTO permission_grants (id, holder, holder_member, account_id, account_gen, operation, scope_json, scope_key, per_day,
     policy_rev, granted_by, granted_role, ceiling_rev, granted_at_ms)
   VALUES (?, 'brand', NULL, 'shopify:store', 1, ?, '{}', ?, 5, ${POLICY_REV}, 'm_0958', 'admin', 1, 1)`,
).bind(id, operation, `k_${id}`)
// The columns a Worker from before 0958 writes.
const USE = (actionId: string, grantId: string, units: number) => db.prepare(
  `INSERT INTO permission_uses (id, action_id, action_rev, grant_id, day, units, at_ms) VALUES (? || '#1', ?, 1, ?, ?, ?, 1)`,
).bind(actionId, actionId, grantId, DAY, units)
const uses = async () => (await db.prepare('SELECT * FROM permission_uses ORDER BY id').all<Record<string, unknown>>()).results
const operationOf = (actionId: string) => db.prepare('SELECT operation FROM permission_uses WHERE action_id = ?').bind(actionId).first<string | null>('operation')
const brandDay = async () => {
  const s = operationDayInUseSql(OP, DAY)
  return db.prepare(s.sql).bind(...s.params).first<number>('n')
}

let schemaBefore: Awaited<ReturnType<typeof schemaOf>>
let usesBefore: Record<string, unknown>[]

beforeAll(async () => {
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name < '0958_'))
  await db.batch([
    GRANT('pg_tags', OP), GRANT('pg_other', 'shopify.order.note_set'),
    USE('ac_tags', 'pg_tags', 2), USE('ac_other', 'pg_other', 1), USE('ac_orphan', 'pg_gone', 1),
  ])
  schemaBefore = await schemaOf(db)
  usesBefore = await uses()
  const mine = e.TEST_MIGRATIONS.filter(m => m.name.startsWith('0958_'))
  expect(mine.map(m => m.name)).toEqual(['0958_permission_uses_operation.sql'])
  await applyD1Migrations(db, mine)
})

describe('0958_permission_uses_operation', () => {
  it('adds the column, the trigger and the index, and changes nothing else in the schema', async () => {
    const now = await schemaOf(db)
    const added = ['permission_uses_operation', 'permission_uses_operation_day']
    expect(now.others.filter(o => added.includes(o.name)).map(o => o.type)).toEqual(['index', 'trigger'])
    expect(now.others.filter(o => !added.includes(o.name))).toEqual(schemaBefore.others)
    expect(now.tables.map(t => t.name)).toEqual(schemaBefore.tables.map(t => t.name))
    for (const [i, t] of now.tables.entries()) {
      const was = schemaBefore.tables[i]!
      const columns = t.name === 'permission_uses' ? t.columns.filter(c => c.name !== 'operation') : t.columns
      expect(columns, t.name).toEqual(was.columns)
    }
  })

  it('gives each stored use its grant\'s operation and leaves the rest of the row', async () => {
    const byAction: Record<string, string | null> = { ac_tags: OP, ac_other: 'shopify.order.note_set', ac_orphan: null }
    expect(await uses()).toEqual(usesBefore.map(r => ({ ...r, operation: byAction[r.action_id as string] })))
  })

  it('counts a use an older Worker inserts, naming no operation, to the brand\'s day', async () => {
    expect(await brandDay()).toBe(2)
    await USE('ac_old_worker', 'pg_tags', 3).run()
    expect(await operationOf('ac_old_worker')).toBe(OP)
    expect(await brandDay()).toBe(5)
  })

  it('keeps the operation an insert names, with or without its grant', async () => {
    for (const [actionId, grantId] of [['ac_named', 'pg_other'], ['ac_named_orphan', 'pg_gone']]) {
      await db.prepare(`INSERT INTO permission_uses (id, action_id, action_rev, grant_id, day, units, at_ms, operation) VALUES (? || '#1', ?, 1, ?, ?, 1, 1, ?)`)
        .bind(actionId, actionId, grantId, DAY, OP).run()
      expect(await operationOf(actionId!)).toBe(OP)
    }
  })

  it('names the operation in the reservation itself, which changes its one row and no more', async () => {
    await ceiling(db, OP, { enabled: true, perDayMax: 50, loweredRev: 1 })
    await account(db, 'shopify:store', 1)
    const s = reserveUseSql({ actionId: 'ac_reserved', actionRev: 1, grantId: 'pg_tags', day: '2026-11-27', units: 1, atMs: 1 })
    expect((await db.prepare(s.sql).bind(...s.params).run()).meta.changes).toBe(1)
    expect(await operationOf('ac_reserved')).toBe(OP)
  })

  it('reads the brand\'s day through the index', async () => {
    for (const s of [operationDayInUseSql(OP, DAY), reserveUseSql({ actionId: 'ac_plan', actionRev: 1, grantId: 'pg_tags', day: DAY, units: 1, atMs: 1 })]) {
      const plan = await db.prepare(`EXPLAIN QUERY PLAN ${s.sql}`).bind(...s.params).all<{ detail: string }>()
      expect(plan.results.filter(r => r.detail.includes('permission_uses_operation_day')).length, s.sql).toBe(2)
    }
  })
})
