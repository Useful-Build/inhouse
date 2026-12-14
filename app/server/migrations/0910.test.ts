// 0910_tool_connection_left_out on top of every earlier migration, on a database of its own (the upgrade), and in the
// test config's own D1 with every migration applied (a fresh install). Ways it can fail:
//  1. it does more than add the one column: another table, column, index or stored value changes, or a stored row is
//     changed or lost;
//  2. a stored connection starts marked as left out (the Tools page would say so of a tool whose list fits);
//  3. the mark can hold anything but 0 or 1, or a row written the way the code before it did (no mark named) isn't 0.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'

const e = env as Env & { DB: D1Database; RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const migrations = e.TEST_MIGRATIONS
const db = e.RESTORE_DB
const clean = (q: string) => q.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim()
const statements = (migrations.find(m => m.name.startsWith('0910_'))?.queries ?? []).map(clean).filter(q => q.length > 0)
type Row = Record<string, unknown>
const schema = async (d: D1Database) => (await d.prepare(
  "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' ORDER BY type, name",
).all<{ type: string; name: string; sql: string }>()).results
const OLD = 'account_id, slug, name, about, transport, path, connector, state, trusted, admin_may_sign_in, paused, owner, owner_known, generation, policy_rev, synced_at_ms, req_id, rev'

const connection = (slug: string) => db.prepare(
  `INSERT INTO tool_connections (account_id, slug, name, about, transport, path, connector, state, trusted, admin_may_sign_in, paused, generation, policy_rev, synced_at_ms, req_id)
   VALUES (?, ?, 'Invented desk', '', 'https', 'none', NULL, 'live', 0, 0, 0, 1, 1, 1, 'req_0910')`,
).bind(`mcp:${slug}`, slug)

let rowsBefore: Row[]
let rowsAfter: Row[]
let schemaBefore: Awaited<ReturnType<typeof schema>>
let schemaAfter: Awaited<ReturnType<typeof schema>>

beforeAll(async () => {
  await applyD1Migrations(db, migrations.filter(m => m.name < '0910_'))
  await db.batch([connection('deskone'), connection('desktwo')])
  rowsBefore = (await db.prepare(`SELECT ${OLD} FROM tool_connections ORDER BY account_id`).all<Row>()).results
  schemaBefore = await schema(db)
  expect(migrations.filter(m => m.name.startsWith('0910_')).map(m => m.name)).toEqual(['0910_tool_connection_left_out.sql'])
  await applyD1Migrations(db, migrations.filter(m => m.name.startsWith('0910_')))
  rowsAfter = (await db.prepare(`SELECT ${OLD} FROM tool_connections ORDER BY account_id`).all<Row>()).results
  schemaAfter = await schema(db)
})

describe('0910_tool_connection_left_out', () => {
  it('adds one column to tool_connections and changes nothing else', () => {
    expect(statements).toEqual(['ALTER TABLE tool_connections ADD COLUMN tools_left_out INTEGER NOT NULL DEFAULT 0 CHECK (tools_left_out IN (0, 1))'])
    expect(schemaAfter.filter(s => s.name !== 'tool_connections')).toEqual(schemaBefore.filter(s => s.name !== 'tool_connections'))
    expect(rowsBefore).toHaveLength(2)
    expect(rowsAfter).toEqual(rowsBefore)
  })

  it('every stored connection starts unmarked, a row written without naming the mark too, and the mark is 0 or 1', async () => {
    expect((await db.prepare('SELECT account_id, tools_left_out FROM tool_connections ORDER BY account_id').all<Row>()).results)
      .toEqual([{ account_id: 'mcp:deskone', tools_left_out: 0 }, { account_id: 'mcp:desktwo', tools_left_out: 0 }])
    await connection('deskthree').run()
    expect(await db.prepare("SELECT tools_left_out FROM tool_connections WHERE slug = 'deskthree'").first()).toEqual({ tools_left_out: 0 })
    const marked = (slug: string, mark: number) => db.prepare(
      `INSERT INTO tool_connections (account_id, slug, name, about, transport, path, connector, state, trusted, admin_may_sign_in, paused, generation, policy_rev, synced_at_ms, req_id, tools_left_out)
       VALUES (?, ?, 'Invented desk', '', 'https', 'none', NULL, 'live', 0, 0, 0, 1, 1, 1, 'req_0910', ?)`,
    ).bind(`mcp:${slug}`, slug, mark).run()
    await expect(marked('marktwo', 2)).rejects.toThrow(/constraint/i)
    await marked('markone', 1)
    expect(await db.prepare("SELECT tools_left_out FROM tool_connections WHERE slug = 'markone'").first()).toEqual({ tools_left_out: 1 })
  })

  it('a fresh install has the column, with the same definition as the upgrade brought on through every later migration', async () => {
    await applyD1Migrations(db, migrations.filter(m => m.name > '0910_'))
    const fresh = (await e.DB.prepare("SELECT sql FROM sqlite_master WHERE name = 'tool_connections'").first<{ sql: string }>())!.sql
    expect(fresh).toContain('tools_left_out INTEGER NOT NULL DEFAULT 0')
    expect(fresh).toBe((await schema(db)).find(x => x.name === 'tool_connections')!.sql)
  })
})
