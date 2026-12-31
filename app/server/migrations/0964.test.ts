// 0964_customer_data_reads on top of every earlier migration, on a database of its own: one new table and its two
// indexes, nothing else touched, and the table takes ids only.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'
import { schemaOf } from '../testing/migration-kit.ts'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const db = e.RESTORE_DB

it('adds the access log of customer details and changes nothing else; a customer id is digits or nothing', async () => {
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name < '0964_'))
  const before = await schemaOf(db)
  const mine = e.TEST_MIGRATIONS.filter(m => m.name.startsWith('0964_'))
  expect(mine.map(m => m.name)).toEqual(['0964_customer_data_reads.sql'])
  await applyD1Migrations(db, mine)
  const now = await schemaOf(db)
  expect(now.tables.filter(t => t.name !== 'customer_data_reads')).toEqual(before.tables)
  expect(now.others.filter(o => o.tbl_name !== 'customer_data_reads')).toEqual(before.others)
  expect(now.others.filter(o => o.tbl_name === 'customer_data_reads').map(o => o.name)).toEqual(['customer_data_reads_chat', 'customer_data_reads_customer'])
  const table = now.tables.find(t => t.name === 'customer_data_reads')!
  expect(table.columns.map(c => c.name)).toEqual(['id', 'at_ms', 'member_id', 'chat_id', 'turn_id', 'req_id', 'tool', 'customer_id'])
  expect(table.foreignKeys).toEqual([])

  const insert = (customerId: string | null) => db.prepare("INSERT INTO customer_data_reads (at_ms, member_id, chat_id, turn_id, req_id, tool, customer_id) VALUES (1, 'm_1', 'c_1', 't_1', NULL, 'customer_lookup', ?)").bind(customerId).run()
  await insert('7001')
  await insert(null)
  for (const bad of ['gid://shopify/Customer/7001', 'ada.example@example.com', 'Ada Example', '', '7'.repeat(33)]) await expect(insert(bad), bad).rejects.toThrow(/CHECK/)
})
