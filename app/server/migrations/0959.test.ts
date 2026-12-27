// 0959_chat_files_parts on top of every earlier migration, on a database of its own: one nullable column and nothing else.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'
import { schemaOf } from '../testing/migration-kit.ts'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const db = e.RESTORE_DB

it('adds chat_files.parts, nullable with no default, and changes nothing else', async () => {
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name < '0959_'))
  const before = await schemaOf(db)
  const mine = e.TEST_MIGRATIONS.filter(m => m.name.startsWith('0959_'))
  expect(mine.map(m => m.name)).toEqual(['0959_chat_files_parts.sql'])
  await applyD1Migrations(db, mine)
  const now = await schemaOf(db)
  expect(now.others).toEqual(before.others)
  expect(now.tables.map(t => t.name)).toEqual(before.tables.map(t => t.name))
  for (const [i, t] of now.tables.entries()) {
    const columns = t.name === 'chat_files' ? t.columns.filter(c => c.name !== 'parts') : t.columns
    expect({ columns, foreignKeys: t.foreignKeys, indexes: t.indexes }, t.name).toEqual({ columns: before.tables[i]!.columns, foreignKeys: before.tables[i]!.foreignKeys, indexes: before.tables[i]!.indexes })
  }
  expect(now.tables.find(t => t.name === 'chat_files')!.columns.find(c => c.name === 'parts')).toMatchObject({ type: 'INTEGER', notnull: 0, dflt_value: null })
})
