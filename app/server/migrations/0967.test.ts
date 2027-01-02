// 0967_stock_day_levels on top of every earlier migration, on a database of its own: one new table and its index, nothing
// else touched, and one row a shop, variant and day.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'
import { schemaOf } from '../testing/migration-kit.ts'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const db = e.RESTORE_DB

it('adds the stock of each day, keyed by shop, variant and day, and changes nothing else', async () => {
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name < '0967_'))
  const before = await schemaOf(db)
  const mine = e.TEST_MIGRATIONS.filter(m => m.name.startsWith('0967_'))
  expect(mine.map(m => m.name)).toEqual(['0967_stock_day_levels.sql'])
  await applyD1Migrations(db, mine)
  const now = await schemaOf(db)
  expect(now.tables.filter(t => t.name !== 'stock_day_levels')).toEqual(before.tables)
  expect(now.others.filter(o => o.tbl_name !== 'stock_day_levels')).toEqual(before.others)
  expect(now.others.filter(o => o.tbl_name === 'stock_day_levels').map(o => o.name)).toEqual(['stock_day_levels_variant'])
  const table = now.tables.find(t => t.name === 'stock_day_levels')!
  expect(table.columns.map(c => [c.name, c.type, c.pk])).toEqual([['day_key', 'TEXT', 1], ['shop', 'TEXT', 0], ['variant_id', 'TEXT', 0], ['local_date', 'TEXT', 0], ['available', 'INTEGER', 0], ['read_at_ms', 'INTEGER', 0]])
  expect(table.foreignKeys).toEqual([])

  const insert = (key: string, date: string) => db.prepare("INSERT INTO stock_day_levels (day_key, shop, variant_id, local_date, available, read_at_ms) VALUES (?, 'store-a', 'v1', ?, -2, 1)").bind(key, date).run()
  await insert('store-a v1 2026-11-16', '2026-11-16')
  await expect(insert('store-a v1 2026-11-16', '2026-11-16')).rejects.toThrow(/UNIQUE/)
  await expect(insert('store-a v1 today', 'today')).rejects.toThrow(/CHECK/)
})
