// 0909_chat_opened on top of every earlier migration, on a database of its own (the upgrade), and in the test config's own
// D1 with every migration applied (a fresh install). Ways it can fail:
//  1. it does more than add the one column and fill it: another table, column, index or stored value changes, or a stored
//     chat is changed or lost;
//  2. a stored chat reads as never opened, or opened before its last activity, so the first list after the release shows
//     every old task as not read;
//  3. a chat inserted the way the code before it did (no column named) isn't read as never opened.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'

const e = env as Env & { DB: D1Database; RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const migrations = e.TEST_MIGRATIONS
const db = e.RESTORE_DB
const clean = (q: string) => q.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim()
const statements = (migrations.find(m => m.name.startsWith('0909_'))?.queries ?? []).map(clean).filter(q => q.length > 0)
type Row = Record<string, unknown>
const schema = async (d: D1Database) => (await d.prepare(
  "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' ORDER BY type, name",
).all<{ type: string; name: string; sql: string }>()).results
const OLD = 'id, owner_id, title, custom_title, pinned, deleted_at_ms, created_at_ms, last_at_ms, rev, req_id'

const chat = (id: string, lastAt: number) => db.prepare(
  'INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, ?, ?, 1000, ?)',
).bind(id, 'm_0909', 'Invented chat', lastAt)

let rowsBefore: Row[]
let rowsAfter: Row[]
let schemaBefore: Awaited<ReturnType<typeof schema>>
let schemaAfter: Awaited<ReturnType<typeof schema>>

beforeAll(async () => {
  await applyD1Migrations(db, migrations.filter(m => m.name < '0909_'))
  await db.prepare("INSERT INTO members (id, kind, role, status, name, email_norm, created_at_ms) VALUES ('m_0909', 'person', 'member', 'active', 'Ada', 'ada-0909@example.com', 1)").run()
  await db.batch([chat('c_quiet', 1000), chat('c_answered', 5000)])
  rowsBefore = (await db.prepare(`SELECT ${OLD} FROM chats ORDER BY id`).all<Row>()).results
  schemaBefore = await schema(db)
  expect(migrations.filter(m => m.name.startsWith('0909_')).map(m => m.name)).toEqual(['0909_chat_opened.sql'])
  await applyD1Migrations(db, migrations.filter(m => m.name.startsWith('0909_')))
  rowsAfter = (await db.prepare(`SELECT ${OLD} FROM chats ORDER BY id`).all<Row>()).results
  schemaAfter = await schema(db)
})

describe('0909_chat_opened', () => {
  it('adds one column to chats and fills only it; nothing else changes (failure 1)', () => {
    expect(statements).toEqual(['ALTER TABLE chats ADD COLUMN opened_at_ms INTEGER', 'UPDATE chats SET opened_at_ms = last_at_ms'])
    expect(schemaAfter.filter(s => s.name !== 'chats')).toEqual(schemaBefore.filter(s => s.name !== 'chats'))
    expect(rowsBefore).toHaveLength(2)
    expect(rowsAfter).toEqual(rowsBefore)
  })

  it('every stored chat counts as opened at its last activity, so none reads as not read (failure 2)', async () => {
    expect((await db.prepare('SELECT id, last_at_ms, opened_at_ms FROM chats ORDER BY id').all<Row>()).results).toEqual([
      { id: 'c_answered', last_at_ms: 5000, opened_at_ms: 5000 },
      { id: 'c_quiet', last_at_ms: 1000, opened_at_ms: 1000 },
    ])
  })

  it('a chat inserted without naming the column reads as never opened (failure 3)', async () => {
    await chat('c_later', 7000).run()
    expect(await db.prepare("SELECT opened_at_ms FROM chats WHERE id = 'c_later'").first()).toEqual({ opened_at_ms: null })
  })

  it('a fresh install has the column, with the same definition', async () => {
    expect((await e.DB.prepare("SELECT sql FROM sqlite_master WHERE name = 'chats'").first<{ sql: string }>())!.sql)
      .toBe(schemaAfter.find(x => x.name === 'chats')!.sql)
  })
})
