// 0924_slack_threads on top of every earlier migration, on a database of its own. Ways it can fail:
//  1. two tasks share a thread, or a task has two;
//  2. a deleted task leaves its thread or its messages behind, or can't be deleted for them.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const db = e.RESTORE_DB
const run = (sql: string) => db.prepare(sql).run()

it('a thread is one task, and goes with it', async () => {
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name < '0925_'))
  for (const id of ['c1', 'c2']) await run(`INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES ('${id}', 'm_system', 'x', 1, 1)`)
  const thread = (chat: string, ts: string) => run(`INSERT INTO slack_threads (chat_id, channel_id, thread_ts, asked_ts, shared, started_at_ms) VALUES ('${chat}', 'C1', '${ts}', '${ts}', 1, 1)`)
  await thread('c1', '1.1')
  await expect(thread('c2', '1.1')).rejects.toThrow(/UNIQUE/)
  await expect(thread('c1', '1.2')).rejects.toThrow(/UNIQUE/)
  await run("INSERT INTO slack_posts (key, chat_id, taken_at_ms) VALUES ('turn:t:0', 'c1', 1)")
  await run("DELETE FROM chats WHERE id = 'c1'")
  expect(await db.prepare('SELECT (SELECT COUNT(*) FROM slack_threads) + (SELECT COUNT(*) FROM slack_posts) AS n').first('n')).toBe(0)
})
