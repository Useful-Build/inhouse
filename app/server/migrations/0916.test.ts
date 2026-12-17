// 0916_question_library_delete on top of every earlier migration, on a database of its own. Ways it can fail:
//  1. it does more than add `delete_json` to `questions`: another table, index or trigger changes;
//  2. a question from before reads differently: a column it had changes, or the new one isn't NULL;
//  3. the column takes text that isn't JSON, which a reader would throw on.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const migrations = e.TEST_MIGRATIONS
const db = e.RESTORE_DB
const clean = (q: string) => q.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim()
const m0916 = migrations.find(m => m.name.startsWith('0916_'))
const statements = (m0916?.queries ?? []).map(clean).filter(q => q.length > 0)
type Row = Record<string, unknown>
const schema = async () => (await db.prepare(
  "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' AND name <> 'questions' ORDER BY type, name",
).all()).results
let before: Row
let after: Row
let schemaBefore: unknown[]

beforeAll(async () => {
  await applyD1Migrations(db, migrations.filter(m => m.name < '0916_'))
  await db.prepare(`INSERT INTO questions (id, chat_id, turn_id, tool_use_id, asked_of, asked_as, question, options_json, state, created_at_ms, expires_at_ms, connect_json)
    VALUES ('q_0916AAAAAAAAAAAAAAAAAA', 'c_0916', 't_0916', 'tu_0916', 'm_0916', 'owner', 'Connect Helpdesk?', '["Connect","Not now"]', 'open', 1, 2, '{"kind":"catalog","catalogKey":"helpdesk"}')`).run()
  before = (await db.prepare('SELECT * FROM questions').first<Row>())!
  schemaBefore = await schema()
  await applyD1Migrations(db, migrations.filter(m => m.name.startsWith('0916_')))
  after = (await db.prepare('SELECT * FROM questions').first<Row>())!
})

describe('0916_question_library_delete', () => {
  it('adds the one column to questions and nothing else (failure 1)', async () => {
    expect(m0916?.name).toBe('0916_question_library_delete.sql')
    expect(statements.map(q => q.replace(/;$/, ''))).toEqual([
      'ALTER TABLE questions ADD COLUMN delete_json TEXT CHECK (delete_json IS NULL OR json_valid(delete_json))',
    ])
    expect(await schema()).toEqual(schemaBefore)
  })

  it('reads an older question as before, its new column empty (failure 2)', () => {
    expect(after).toEqual({ ...before, delete_json: null })
  })

  it('refuses text that is not JSON (failure 3)', async () => {
    // New rows, each with its own card text: a question never gains a card's files after it is asked.
    let n = 0
    const ask = (v: unknown) => db.prepare(`INSERT INTO questions (id, chat_id, turn_id, tool_use_id, asked_of, asked_as, question, options_json, state, created_at_ms, expires_at_ms, delete_json)
      VALUES (?, 'c_0916', 't_0916', ?, 'm_0916', 'owner', 'Take this file out of the Library?', '["Yes","No"]', 'open', 1, 2, ?)`).bind(`q_0916BBBBBBBBBBBBBBBBB${++n}`, `tu_0916_${n}`, v).run()
    await expect(ask('{"files":')).rejects.toThrow(/CHECK/)
    await ask('{"files":[]}')
    await ask(null)
  })
})
