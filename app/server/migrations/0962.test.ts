// 0962_routine_purged on top of every earlier migration, on a database of its own: one nullable column and nothing else.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'
import { schemaOf } from '../testing/migration-kit.ts'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const db = e.RESTORE_DB

it('adds when a routine was removed for good to routines, nullable with no default, and changes nothing else', async () => {
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name < '0962_'))
  const before = await schemaOf(db)
  const mine = e.TEST_MIGRATIONS.filter(m => m.name.startsWith('0962_'))
  expect(mine.map(m => m.name)).toEqual(['0962_routine_purged.sql'])
  await applyD1Migrations(db, mine)
  const now = await schemaOf(db)
  expect(now.others).toEqual(before.others)
  expect(now.tables.map(t => t.name)).toEqual(before.tables.map(t => t.name))
  for (const [i, t] of now.tables.entries()) {
    const was = before.tables[i]!
    const columns = t.name === 'routines' ? t.columns.filter(c => c.name !== 'purged_at_ms') : t.columns
    expect({ columns, foreignKeys: t.foreignKeys, indexes: t.indexes }, t.name).toEqual({ columns: was.columns, foreignKeys: was.foreignKeys, indexes: was.indexes })
  }
  expect(now.tables.find(t => t.name === 'routines')!.columns.find(c => c.name === 'purged_at_ms')).toMatchObject({ type: 'INTEGER', notnull: 0, dflt_value: null })
})
