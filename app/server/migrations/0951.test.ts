// 0951_library_page_indexes on top of every earlier migration, on a database of its own: two indexes and nothing else.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'
import { entriesOf } from '../testing/migration-kit.ts'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const db = e.RESTORE_DB
const schema = () => entriesOf(db)

it('adds the two indexes of the Library page and nothing else', async () => {
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name < '0951_'))
  const before = await schema()
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name.startsWith('0951_')))
  const added = new Set(['chat_files_listed', 'library_marks_deleted'])
  const now = await schema()
  expect(now.filter(o => added.has(o.name)).map(o => o.type)).toEqual(['index', 'index'])
  expect(now.filter(o => !added.has(o.name))).toEqual(before)
})
