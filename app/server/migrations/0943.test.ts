// 0943_today_fix_records on top of every earlier migration, on a database of its own. It would fail if a fix from before
// changed, or read as one whose card named no records rather than one nobody can say that of.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const db = e.RESTORE_DB
const rows = async () => (await db.prepare('SELECT * FROM today_fixes').all<Record<string, unknown>>()).results

it('adds the records, unknown for a fix from before', async () => {
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name < '0943_'))
  await db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES ('m_0943', 'person', 'member', 'active', 'Invented Person', 0)").run()
  await db.prepare("INSERT INTO today_fixes (id, kind, item_id, chat_id, started_by, started_at_ms) VALUES ('fx_1', 'late-orders', 'p_1', 'c_1', 'm_0943', 1)").run()
  const before = await rows()
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name.startsWith('0943_')))
  expect(await rows()).toEqual(before.map(r => ({ ...r, records_json: null })))
})
