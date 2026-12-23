// 0941_stock_reorder on top of every earlier migration, on a database of its own: it adds three tables and touches nothing
// else, a fact keeps one row per variant, and a value the reorder sum can't take (an unknown fact, a cost of nothing) is refused.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const db = e.RESTORE_DB
const schema = async () => (await db.prepare(
  "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' ORDER BY type, name",
).all<{ type: string; name: string; sql: string }>()).results

it('adds the three tables and nothing else, and refuses what the sum cannot take', async () => {
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name < '0941_'))
  const before = await schema()
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name.startsWith('0941_')))
  const after = await schema()
  expect(after.filter(x => !before.some(b => b.type === x.type && b.name === x.name)).map(x => x.name)).toEqual(['product_supply', 'stock_levels', 'stock_sales_days'])
  expect(after.filter(x => before.some(b => b.type === x.type && b.name === x.name))).toEqual(before)
  const fact = (name: string) => db.prepare("INSERT INTO product_supply (variant_id, fact, value_json, set_by, set_at_ms) VALUES ('v1', ?, '14', 'm_system', 1)").bind(name).run()
  await fact('delivery_days')
  await expect(fact('delivery_days')).rejects.toThrow(/UNIQUE/)
  await expect(fact('colour')).rejects.toThrow(/CHECK/)
  await expect(db.prepare("INSERT INTO stock_levels (variant_id, title, tracked, available, incoming, unit_cost_minor, currency, read_at_ms) VALUES ('v1', 't', 1, 1, 0, 0, 'USD', 1)").run()).rejects.toThrow(/CHECK/)
})
