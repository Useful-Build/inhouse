// 0944_purchase_orders on top of every earlier migration, on a database of its own: it adds two tables and touches nothing
// else, one approval keeps one order, and an order is either open or closed by someone for a known reason.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const db = e.RESTORE_DB
const schema = async () => (await db.prepare(
  "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' ORDER BY type, name",
).all<{ type: string; name: string; sql: string }>()).results

it('adds the two tables and nothing else, and keeps one order an approval', async () => {
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name < '0944_'))
  const before = await schema()
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name.startsWith('0944_')))
  const after = await schema()
  expect(after.filter(x => !before.some(b => b.type === x.type && b.name === x.name)).map(x => x.name)).toEqual(['purchase_order_lines', 'purchase_orders'])
  expect(after.filter(x => before.some(b => b.type === x.type && b.name === x.name))).toEqual(before)
  const order = (number: number, action: string) => db.prepare("INSERT INTO purchase_orders (number, action_id, supplier, currency, expected_on, created_by, created_at_ms) VALUES (?, ?, 'S', 'USD', '2026-11-30', 'm_system', 1)").bind(number, action).run()
  await order(1, 'ac_1')
  await expect(order(2, 'ac_1')).rejects.toThrow(/UNIQUE/)
  await expect(order(1, 'ac_2')).rejects.toThrow(/UNIQUE/)
  await expect(db.prepare("UPDATE purchase_orders SET closed_why = 'arrived' WHERE number = 1").run()).rejects.toThrow(/CHECK/)
  await expect(db.prepare("UPDATE purchase_orders SET closed_why = 'lost', closed_by = 'm_system', closed_at_ms = 2 WHERE number = 1").run()).rejects.toThrow(/CHECK/)
})
