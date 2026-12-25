// 0948_memory_pending on top of every earlier migration, on a database of its own: it adds its empty columns to
// `memories`, keeps every row and the word index, and refuses a proposed text out of bounds.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const db = e.RESTORE_DB
const columns = async () => (await db.prepare('PRAGMA table_info(memories)').all<{ name: string }>()).results.map(c => c.name)

it('adds its columns, keeps the facts as they were, and bounds a proposed text', async () => {
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name < '0948_'))
  await db.prepare("INSERT INTO memories (id, scope, text, status, created_by, created_at_ms, updated_at_ms) VALUES ('mem_1', 'brand', 'We restock on Fridays', 'active', 'm_system', 1, 2)").run()
  const before = await columns()
  const old = await db.prepare('SELECT * FROM memories').first<Record<string, unknown>>()
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name.startsWith('0948_')))
  expect(await columns()).toEqual([...before, 'pending_text', 'pending_by', 'pending_at_ms', 'changed_by', 'earlier_text'])
  expect(await db.prepare('SELECT * FROM memories').first()).toEqual({ ...old, pending_text: null, pending_by: null, pending_at_ms: null, changed_by: null, earlier_text: null })
  expect((await db.prepare("SELECT rowid FROM memories_fts WHERE memories_fts MATCH 'restock'").all()).results).toHaveLength(1)
  for (const text of ['', 'x'.repeat(501)]) await expect(db.prepare('UPDATE memories SET pending_text = ?').bind(text).run()).rejects.toThrow(/CHECK/)
  await db.prepare('UPDATE memories SET pending_text = ?').bind('x'.repeat(500)).run()
})
