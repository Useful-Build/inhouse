// 0907_tool_connection_owner on top of every earlier migration, on a database of its own (the upgrade), and in the test
// config's own D1 with every migration applied (a fresh install). Ways it can fail:
//  1. it does more than add the two columns: another table, column, index or stored value changes, or a stored row is
//     changed or lost;
//  2. it fills anything: a stored connection must start with no owner told (`owner_known = 0`), because only the hub knows
//     whose it is and a null owner would read as "everyone's" (a personal connection named in another person's prompt);
//  3. a row can hold an owner the sync hasn't marked known, or a `owner_known` that isn't 0 or 1;
//  4. a row inserted the way the code before it did (no owner columns named) isn't read as unknown.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'

const e = env as Env & { DB: D1Database; RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const migrations = e.TEST_MIGRATIONS
const db = e.RESTORE_DB
const clean = (q: string) => q.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim()
const m0907 = migrations.find(m => m.name.startsWith('0907_'))
const statements = (m0907?.queries ?? []).map(clean).filter(q => q.length > 0)
type Row = Record<string, unknown>
const schema = async (d: D1Database) => (await d.prepare(
  "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' ORDER BY type, name",
).all<{ type: string; name: string; sql: string }>()).results
const OLD = 'account_id, slug, name, about, transport, path, connector, state, trusted, admin_may_sign_in, paused, generation, policy_rev, synced_at_ms, req_id, rev'

const connection = (slug: string) => db.prepare(
  `INSERT INTO tool_connections (account_id, slug, name, about, transport, path, connector, state, trusted, admin_may_sign_in, paused, generation, policy_rev, synced_at_ms, req_id)
   VALUES (?, ?, 'Invented desk', '', 'https', 'none', NULL, 'live', 0, 0, 0, 1, 1, 1, 'req_0907')`,
).bind(`mcp:${slug}`, slug)

let rowsBefore: Row[]
let rowsAfter: Row[]
let schemaBefore: Awaited<ReturnType<typeof schema>>
let schemaAfter: Awaited<ReturnType<typeof schema>>

beforeAll(async () => {
  await applyD1Migrations(db, migrations.filter(m => m.name < '0907_'))
  await db.batch([connection('deskone'), connection('desktwo')])
  rowsBefore = (await db.prepare(`SELECT ${OLD} FROM tool_connections ORDER BY account_id`).all<Row>()).results
  schemaBefore = await schema(db)
  expect(migrations.filter(m => m.name.startsWith('0907_')).map(m => m.name)).toEqual(['0907_tool_connection_owner.sql'])
  await applyD1Migrations(db, migrations.filter(m => m.name.startsWith('0907_')))
  rowsAfter = (await db.prepare(`SELECT ${OLD} FROM tool_connections ORDER BY account_id`).all<Row>()).results
  schemaAfter = await schema(db)
})

describe('0907_tool_connection_owner', () => {
  it('adds two columns to tool_connections and fills nothing, nothing else', () => {
    expect(statements).toHaveLength(2)
    expect(statements[0]).toBe('ALTER TABLE tool_connections ADD COLUMN owner TEXT')
    expect(statements[1]).toMatch(/^ALTER TABLE tool_connections ADD COLUMN owner_known INTEGER NOT NULL DEFAULT 0 CHECK/)
    expect(statements.every(q => q.startsWith('ALTER TABLE tool_connections ADD COLUMN '))).toBe(true)
    expect(schemaAfter.filter(s => s.name !== 'tool_connections')).toEqual(schemaBefore.filter(s => s.name !== 'tool_connections'))
    expect(rowsBefore).toHaveLength(2)
    expect(rowsAfter).toEqual(rowsBefore)
  })

  it('every stored connection starts unknown with no owner: it is named to no one until the sync fills it', async () => {
    const rows = (await db.prepare('SELECT account_id, owner, owner_known FROM tool_connections ORDER BY account_id').all<Row>()).results
    expect(rows).toEqual([
      { account_id: 'mcp:deskone', owner: null, owner_known: 0 },
      { account_id: 'mcp:desktwo', owner: null, owner_known: 0 },
    ])
    // A row written without naming the columns (the code before this) is unknown too.
    await connection('deskthree').run()
    expect(await db.prepare("SELECT owner, owner_known FROM tool_connections WHERE slug = 'deskthree'").first()).toEqual({ owner: null, owner_known: 0 })
  })

  it('an owner is stored only on a known row, and the flag is 0 or 1', async () => {
    const put = (slug: string, owner: string | null, known: number) => db.prepare(
      `INSERT INTO tool_connections (account_id, slug, name, about, transport, path, connector, state, trusted, admin_may_sign_in, paused, generation, policy_rev, synced_at_ms, req_id, owner, owner_known)
       VALUES (?, ?, 'Invented desk', '', 'https', 'none', NULL, 'live', 0, 0, 0, 1, 1, 1, 'req_0907', ?, ?)`,
    ).bind(`mcp:${slug}`, slug, owner, known).run()
    await expect(put('ownerunknown', 'm_a', 0)).rejects.toThrow(/constraint/i)
    await expect(put('flagtwo', null, 2)).rejects.toThrow(/constraint/i)
    await put('ownerknown', 'm_a', 1)
    await put('teamknown', null, 1)
    expect((await db.prepare('SELECT slug, owner, owner_known FROM tool_connections WHERE owner_known = 1 ORDER BY slug').all<Row>()).results)
      .toEqual([{ slug: 'ownerknown', owner: 'm_a', owner_known: 1 }, { slug: 'teamknown', owner: null, owner_known: 1 }])
  })

  it('a fresh install has the columns, with the same definition', async () => {
    const sql = (s: { name: string; sql: string }[]) => s.find(x => x.name === 'tool_connections')!.sql
    const cols = (await e.DB.prepare("SELECT name FROM pragma_table_info('tool_connections')").all<{ name: string }>()).results.map(c => c.name)
    expect(cols).toEqual(expect.arrayContaining(['owner', 'owner_known']))
    // The upgrade brought on through every later migration (a later one may add a column of its own) is the fresh install.
    await applyD1Migrations(db, migrations.filter(m => m.name > '0907_'))
    expect((await e.DB.prepare("SELECT sql FROM sqlite_master WHERE name = 'tool_connections'").first<{ sql: string }>())!.sql).toBe(sql(await schema(db)))
  })
})
