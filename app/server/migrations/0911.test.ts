// 0911_today_aside_done on top of every earlier migration, on a database of its own (the upgrade). Ways it can fail:
//  1. it does more than rebuild `today_aside`: another table, index or trigger changes;
//  2. a stored record changes or is lost in the rebuild (reason, who, when, rev, request id, an Undo's null reason);
//  3. the table changes in any other way than the CHECK: a column, a default, the key or the members reference;
//  4. `done` still can't be stored, or a reason that isn't one can, or a record naming no member goes in.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const migrations = e.TEST_MIGRATIONS
const db = e.RESTORE_DB
const clean = (q: string) => q.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim()
const statements = (migrations.find(m => m.name.startsWith('0911_'))?.queries ?? []).map(clean).filter(q => q.length > 0)
type Row = Record<string, unknown>
const schema = async () => (await db.prepare(
  "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' ORDER BY type, name",
).all<{ type: string; name: string; sql: string }>()).results
const tableSql = async () => (await db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'today_aside'").first<{ sql: string }>())!.sql
const rows = async () => (await db.prepare('SELECT item_id, reason, by, at_ms, rev, req_id FROM today_aside ORDER BY item_id').all<Row>()).results
const aside = (id: string, reason: string | null, rev = 1, by = 'm_0911') =>
  db.prepare('INSERT INTO today_aside (item_id, reason, by, at_ms, rev, req_id) VALUES (?, ?, ?, 5, ?, ?)').bind(id, reason, by, rev, `req_${id}`)

let schemaBefore: Awaited<ReturnType<typeof schema>>
let schemaAfter: Awaited<ReturnType<typeof schema>>
let sqlBefore: string
let rowsBefore: Row[]

beforeAll(async () => {
  await applyD1Migrations(db, migrations.filter(m => m.name < '0911_'))
  await db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES ('m_0911', 'person', 'member', 'active', 'Invented Person', 0)").run()
  await db.batch([aside('p_snoozed', 'snoozed', 2), aside('p_dismissed', 'dismissed'), aside('p_declined', 'declined', 3), aside('p_undone', null, 4)])
  schemaBefore = await schema()
  sqlBefore = await tableSql()
  rowsBefore = await rows()
  expect(migrations.filter(m => m.name.startsWith('0911_')).map(m => m.name)).toEqual(['0911_today_aside_done.sql'])
  await applyD1Migrations(db, migrations.filter(m => m.name.startsWith('0911_')))
  schemaAfter = await schema()
})

describe('0911_today_aside_done', () => {
  it('rebuilds today_aside and nothing else (failure 1)', () => {
    expect(statements.map(s => s.split(' (')[0])).toEqual([
      'CREATE TABLE today_aside_new', 'INSERT INTO today_aside_new', 'DROP TABLE today_aside', 'ALTER TABLE today_aside_new RENAME TO today_aside',
    ])
    expect(schemaAfter.filter(s => s.name !== 'today_aside')).toEqual(schemaBefore.filter(s => s.name !== 'today_aside'))
  })

  it('keeps every stored record as it was, an Undo included (failure 2)', async () => {
    expect(rowsBefore).toHaveLength(4)
    expect(await rows()).toEqual(rowsBefore)
  })

  it('changes only the CHECK: the same columns, defaults, key and members reference (failure 3)', async () => {
    const one = (q: string) => q.replace(/\s+/g, ' ').trim()
    expect(one(await tableSql())).toBe(one(sqlBefore)
      .replace('CREATE TABLE today_aside (', 'CREATE TABLE "today_aside" (')
      .replace("CHECK (reason IN ('snoozed','dismissed','declined'))", "CHECK (reason IN ('snoozed','dismissed','declined','done'))"))
    await db.prepare("INSERT INTO today_aside (item_id, reason, by, at_ms) VALUES ('p_default', 'done', 'm_0911', 5)").run()
    expect(await db.prepare("SELECT rev FROM today_aside WHERE item_id = 'p_default'").first('rev')).toBe(1)
  })

  it("takes done, refuses a reason that isn't one, and still needs a member (failure 4)", async () => {
    await aside('p_done', 'done').run()
    expect(await db.prepare("SELECT reason FROM today_aside WHERE item_id = 'p_done'").first('reason')).toBe('done')
    await expect(aside('p_other', 'finished').run()).rejects.toThrow(/CHECK/)
    await expect(aside('p_nobody', 'done', 1, 'm_nobody').run()).rejects.toThrow(/FOREIGN KEY/)
  })
})
