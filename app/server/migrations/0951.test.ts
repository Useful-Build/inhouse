// 0951_library_page_indexes on top of every earlier migration, on a database of its own: two indexes and nothing else.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const db = e.RESTORE_DB
const schema = async () => (await db.prepare(
  "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' ORDER BY type, name",
).all<{ type: string; name: string; sql: string }>()).results

it('adds the two indexes of the Library page and nothing else', async () => {
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name < '0951_'))
  const before = await schema()
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name.startsWith('0951_')))
  const added = new Set(['chat_files_listed', 'library_marks_deleted'])
  const now = await schema()
  expect(now.filter(o => added.has(o.name)).map(o => o.type)).toEqual(['index', 'index'])
  expect(now.filter(o => !added.has(o.name))).toEqual(before)
})
