// 0953_question_search on top of every earlier migration, on a database of its own: the questions already there are
// indexed, and nothing that was there changes.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'
import { entriesOf } from '../testing/migration-kit.ts'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const db = e.RESTORE_DB

it('indexes the questions asked before it and changes nothing else', async () => {
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name < '0953_'))
  await db.prepare(
    `INSERT INTO questions (id, chat_id, turn_id, tool_use_id, asked_of, asked_as, question, options_json, state, answer, answered_by,
       answered_at_ms, created_at_ms, expires_at_ms, ended_at_ms)
     VALUES ('q_0000000000000000000000', 'c_1', 't_1', 'tu_1', 'm_1', 'owner', 'Which colour?', '["Blue","Green"]', 'answered', 'Green', 'm_1', 2, 1, 9, 2)`,
  ).run()
  const before = await entriesOf(db)
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name.startsWith('0953_')))
  const added = (name: string) => name.startsWith('questions_fts') || name === 'questions_words'
  expect((await entriesOf(db)).filter(o => !added(o.name))).toEqual(before)
  expect((await db.prepare("SELECT rowid FROM questions_fts WHERE questions_fts MATCH 'green'").all()).results).toHaveLength(1)
})
