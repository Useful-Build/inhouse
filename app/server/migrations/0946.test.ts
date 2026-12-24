// 0946_slack_seen on top of every earlier migration, on a database of its own. It would fail if a thread from before
// changed, or had a mark nobody set.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const db = e.RESTORE_DB
const rows = async () => (await db.prepare('SELECT * FROM slack_threads ORDER BY chat_id').all<Record<string, unknown>>()).results

it('adds how far each thread is read, unknown for one from before', async () => {
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name < '0946_'))
  await db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES ('m_0946', 'person', 'member', 'active', 'Invented Person', 0)").run()
  await db.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES ('c_1', 'm_0946', 'T', 1, 1)").run()
  await db.prepare("INSERT INTO slack_threads (chat_id, channel_id, thread_ts, asked_ts, shared, started_at_ms) VALUES ('c_1', 'C0TEST0001', '1.1', '2.2', 1, 1)").run()
  const before = await rows()
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name.startsWith('0946_')))
  expect(await rows()).toEqual(before.map(r => ({ ...r, seen_ts: null })))
})
