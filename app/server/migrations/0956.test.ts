import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'
import { entriesOf } from '../testing/migration-kit.ts'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const db = e.RESTORE_DB
const schema = () => entriesOf(db)

it('adds only supplier terms and refuses duplicate or product-only facts', async () => {
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name < '0956_'))
  const before = await schema()
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name.startsWith('0956_')))
  const after = await schema()
  expect(after.filter(x => !before.some(b => b.type === x.type && b.name === x.name)).map(x => x.name)).toEqual(['supplier_supply'])
  expect(after.filter(x => before.some(b => b.type === x.type && b.name === x.name))).toEqual(before)
  const fact = (name: string) => db.prepare("INSERT INTO supplier_supply (supplier, fact, value_json, set_by, set_at_ms) VALUES ('v1', ?, '14', 'm_system', 1)").bind(name).run()
  await fact('delivery_days')
  await expect(fact('delivery_days')).rejects.toThrow(/UNIQUE/)
  await expect(fact('unit_cost')).rejects.toThrow(/CHECK/)
})
