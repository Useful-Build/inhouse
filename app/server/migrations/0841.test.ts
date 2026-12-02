// 0841_drop_proactive (the M5 removal) on top of every earlier migration: it undoes 0840_proactive. Ways it can fail:
//  1. it does more than undo 0840: a statement other than dropping 0840's index, columns and tables, or a write;
//  2. something 0840 added survives: a table, a column or the index;
//  3. 0840 then 0841 leave a schema that differs from the one before 0840 (a differential check, on a database migrated
//     through 0841 and no further): a table, column, default, CHECK, index or
//     trigger that every migration before 0840 made is changed, lost or added (a CHECK 0840 put on a column it added goes
//     with that column; a column-level CHECK left behind would show in the table's SQL).
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const migrations = e.TEST_MIGRATIONS
/** A statement without its comment lines, on one line. */
const clean = (q: string) => q.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim()
const m0841 = migrations.find(m => m.name.startsWith('0841_'))
const statements = (m0841?.queries ?? []).map(clean).filter(q => q.length > 0)

/** What 0840 added, written out from it. */
const TABLES = ['proactive_gate', 'watch_checks', 'findings', 'proactive_briefs', 'proactive_slack_channels', 'proactive_runs', 'usage_calls', 'usage_pool_days']
const COLUMNS = [
  'permission_grants.runs_in', 'permission_grants.expires_at_ms',
  'outbox_actions.proactive_epoch', 'outbox_actions.finding_id', 'outbox_actions.prior_absent_json', 'outbox_actions.reverses',
  'usage_turns.ceiling_micro', 'usage_turns.pool_day',
  'chats.unattended',
]
const INDEXES = ['outbox_actions_reverses', 'watch_checks_due', 'findings_check', 'proactive_runs_open', 'usage_calls_day']

type Entry = { type: string; name: string; tbl_name: string; sql: string | null }
/** The schema as the database holds it: every table, index, trigger and view, with each table's columns, keys and indexes. */
async function schemaOf(db: D1Database) {
  const entries = (await db.prepare(
    "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' ORDER BY type, name",
  ).all<Entry>()).results
  const tables = []
  for (const t of entries.filter(x => x.type === 'table')) {
    const q = (sql: string) => db.prepare(sql).bind(t.name).all().then(r => r.results)
    tables.push({
      name: t.name,
      sql: t.sql === null ? null : clean(t.sql),
      columns: await q('SELECT name, type, "notnull", dflt_value, pk, hidden FROM pragma_table_xinfo(?) ORDER BY cid'),
      foreignKeys: await q('SELECT "table", "from", "to", on_update, on_delete FROM pragma_foreign_key_list(?) ORDER BY id, seq'),
      indexes: await q('SELECT name, "unique", origin, partial FROM pragma_index_list(?) ORDER BY name'),
    })
  }
  const others = entries.filter(x => x.type !== 'table').map(x => ({ ...x, sql: x.sql === null ? null : clean(x.sql) }))
  return { tables, others }
}

let before: Awaited<ReturnType<typeof schemaOf>>
let after: Awaited<ReturnType<typeof schemaOf>>

beforeAll(async () => {
  // The differential, on one database of its own: its schema after every migration before 0840, then after 0840 and
  // 0841 on top (nothing later, so a later migration never moves this check). env.DB, with every migration, is checked
  // for what 0840 added below.
  await applyD1Migrations(e.RESTORE_DB, migrations.filter(m => m.name < '0840_'))
  before = await schemaOf(e.RESTORE_DB)
  const pair = migrations.filter(m => m.name >= '0840_' && m.name <= '0841_drop_proactive.sql')
  expect(pair.map(m => m.name)).toEqual(['0840_proactive.sql', '0841_drop_proactive.sql'])
  await applyD1Migrations(e.RESTORE_DB, pair)
  after = await schemaOf(e.RESTORE_DB)
})

describe('0841_drop_proactive', () => {
  it('is in the migration set right after 0840, the only other number in M5\'s range', () => {
    expect(m0841?.name).toBe('0841_drop_proactive.sql')
    expect(migrations.filter(m => m.name >= '0840_' && m.name < '0880_').map(m => m.name)).toEqual(['0840_proactive.sql', '0841_drop_proactive.sql'])
  })

  it('only drops what 0840 added: its one index on an existing table, its nine columns and its eight tables (failure 1)', () => {
    const expected = [
      'DROP INDEX outbox_actions_reverses;',
      ...['reverses', 'prior_absent_json', 'finding_id', 'proactive_epoch'].map(c => `ALTER TABLE outbox_actions DROP COLUMN ${c};`),
      ...['expires_at_ms', 'runs_in'].map(c => `ALTER TABLE permission_grants DROP COLUMN ${c};`),
      ...['pool_day', 'ceiling_micro'].map(c => `ALTER TABLE usage_turns DROP COLUMN ${c};`),
      'ALTER TABLE chats DROP COLUMN unattended;',
      ...['usage_calls', 'usage_pool_days', 'proactive_runs', 'proactive_slack_channels', 'proactive_briefs', 'findings', 'watch_checks', 'proactive_gate'].map(t => `DROP TABLE ${t};`),
    ]
    expect(statements.map(q => (q.endsWith(';') ? q : `${q};`))).toEqual(expected)
    expect([...new Set(statements.flatMap(q => [...q.matchAll(/^DROP TABLE (\w+)/g)].map(m => m[1])))].sort()).toEqual([...TABLES].sort())
    for (const q of statements) expect(q, q).not.toMatch(/\b(INSERT|REPLACE|UPDATE|DELETE|CREATE|RENAME)\b/i)
  })

  it('leaves none of 0840\'s tables, columns or indexes (failure 2)', async () => {
    const names = (await e.DB.prepare('SELECT name FROM sqlite_master').all<{ name: string }>()).results.map(r => r.name)
    for (const t of [...TABLES, ...INDEXES]) expect(names, t).not.toContain(t)
    for (const c of COLUMNS) {
      const [table, column] = c.split('.') as [string, string]
      const cols = (await e.DB.prepare('SELECT name FROM pragma_table_info(?)').bind(table).all<{ name: string }>()).results.map(r => r.name)
      expect(cols.length, table).toBeGreaterThan(0)
      expect(cols, c).not.toContain(column)
    }
  })

  it('the schema is exactly the one before 0840: every table, column, key, index, trigger and view (failure 3)', () => {
    expect(before.tables.length).toBeGreaterThan(50)
    expect(after.tables.map(t => t.name)).toEqual(before.tables.map(t => t.name))
    for (const [i, t] of after.tables.entries()) expect(t, t.name).toEqual(before.tables[i])
    expect(after.others).toEqual(before.others)
  })
})
