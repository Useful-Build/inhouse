// 0963_chat_files_ai_owed on top of every earlier migration, on a database of its own: three nullable columns, one index and nothing else.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'
import { schemaOf } from '../testing/migration-kit.ts'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const db = e.RESTORE_DB

const ADDED = { ai_source: 'TEXT', ai_ask: 'TEXT', ai_tries: 'INTEGER' }

it('adds where an owed picture is, what was asked and how often it was tried to chat_files, nullable with no default, and their index, and changes nothing else', async () => {
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name < '0963_'))
  const before = await schemaOf(db)
  const mine = e.TEST_MIGRATIONS.filter(m => m.name.startsWith('0963_'))
  expect(mine.map(m => m.name)).toEqual(['0963_chat_files_ai_owed.sql'])
  await applyD1Migrations(db, mine)
  const now = await schemaOf(db)
  expect(now.others.filter(x => x.name !== 'chat_files_ai_owed')).toEqual(before.others)
  expect(now.tables.map(t => t.name)).toEqual(before.tables.map(t => t.name))
  for (const [i, t] of now.tables.entries()) {
    const mineHere = t.name === 'chat_files'
    const columns = mineHere ? t.columns.filter(c => !Object.hasOwn(ADDED, String(c.name))) : t.columns
    const indexes = mineHere ? t.indexes.filter(x => x.name !== 'chat_files_ai_owed') : t.indexes
    expect({ columns, foreignKeys: t.foreignKeys, indexes }, t.name).toEqual({ columns: before.tables[i]!.columns, foreignKeys: before.tables[i]!.foreignKeys, indexes: before.tables[i]!.indexes })
  }
  const files = now.tables.find(t => t.name === 'chat_files')!
  for (const [name, type] of Object.entries(ADDED)) expect(files.columns.find(c => c.name === name), name).toMatchObject({ type, notnull: 0, dflt_value: null })
  expect(files.indexes.find(x => x.name === 'chat_files_ai_owed')).toMatchObject({ unique: 0, partial: 1 })
})
