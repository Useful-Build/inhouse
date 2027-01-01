// 0966_chat_files_pick on top of every earlier migration, on a database of its own that already holds a file: one nullable
// column and nothing else, and what was there before stays unchosen.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'
import { schemaOf } from '../testing/migration-kit.ts'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const db = e.RESTORE_DB

it('adds `pick` to chat_files, nullable with no default, so a file from before has none, and changes nothing else', async () => {
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name < '0966_'))
  await db.batch([
    db.prepare("INSERT INTO members (id, kind, role, status, name, email_norm, created_at_ms) VALUES ('m_pick', 'person', 'member', 'active', 'Mia Lund', 'mia.pick@example.com', 1)"),
    db.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES ('c_pick', 'm_pick', 'Pictures', 1, 1)"),
    db.prepare(`INSERT INTO chat_files (id, chat_id, kind, path, name, content_type, bytes, sha256, r2_key, state, turn_id, created_at_ms, ai_model, ai_call, ai_n)
      VALUES ('f_old', 'c_pick', 'output', 'outputs/mug.png', 'mug.png', 'image/png', 1, 'x', 'files/c_pick/f_old', 'saved', 't_old', 1, 'meta/muse-image-2.0', 'i_1', 1)`),
  ])
  const before = await schemaOf(db)
  const mine = e.TEST_MIGRATIONS.filter(m => m.name.startsWith('0966_'))
  expect(mine.map(m => m.name)).toEqual(['0966_chat_files_pick.sql'])
  await applyD1Migrations(db, mine)
  const now = await schemaOf(db)
  expect(now.others).toEqual(before.others)
  expect(now.tables.map(t => t.name)).toEqual(before.tables.map(t => t.name))
  for (const [i, t] of now.tables.entries()) {
    const columns = t.name === 'chat_files' ? t.columns.filter(c => c.name !== 'pick') : t.columns
    expect({ columns, foreignKeys: t.foreignKeys, indexes: t.indexes }, t.name).toEqual({ columns: before.tables[i]!.columns, foreignKeys: before.tables[i]!.foreignKeys, indexes: before.tables[i]!.indexes })
  }
  expect(now.tables.find(t => t.name === 'chat_files')!.columns.find(c => c.name === 'pick')).toMatchObject({ type: 'INTEGER', notnull: 0, dflt_value: null })
  expect(await db.prepare("SELECT pick FROM chat_files WHERE id = 'f_old'").first()).toEqual({ pick: null })
})
