// 0895_routine_grants (Stage 2 S-41) on top of every earlier migration: a differential check on a database of its own,
// migrated through 0895 and no further. Ways it can fail:
//  1. it does more than add the four columns and swap the live index: another statement, or a write;
//  2. a grant or an action stored before it changes (a value, or a new column that isn't null), or one is lost;
//  3. the schema changes elsewhere: a table, column, default, CHECK, key or index other than these is changed, lost or
//     added;
//  4. the new live index lets two live grants share a key and a routine (or two person grants share a key), or refuses a
//     person's grant and a routine grant on the same key, or two routines' grants on it.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const migrations = e.TEST_MIGRATIONS
const db = e.RESTORE_DB
/** A statement without its comment lines, on one line. */
const clean = (q: string) => q.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim()
const m0895 = migrations.find(m => m.name.startsWith('0895_'))
const statements = (m0895?.queries ?? []).map(clean).filter(q => q.length > 0)

const ADDED = { permission_grants: ['routine_id', 'instruction_sha'], outbox_actions: ['routine_id', 'instruction_sha'] } as const

type Entry = { type: string; name: string; tbl_name: string; sql: string | null }
async function schemaOf() {
  const entries = (await db.prepare(
    "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' ORDER BY type, name",
  ).all<Entry>()).results
  const tables = []
  for (const t of entries.filter(x => x.type === 'table')) {
    const q = (sql: string) => db.prepare(sql).bind(t.name).all<Record<string, unknown>>().then(r => r.results)
    tables.push({
      name: t.name,
      columns: await q('SELECT name, type, "notnull", dflt_value, pk, hidden FROM pragma_table_xinfo(?) ORDER BY cid'),
      foreignKeys: await q('SELECT "table", "from", "to", on_update, on_delete FROM pragma_foreign_key_list(?) ORDER BY id, seq'),
      indexes: await q('SELECT name, "unique", origin, partial FROM pragma_index_list(?) ORDER BY name'),
    })
  }
  const others = entries.filter(x => x.type !== 'table').map(x => ({ ...x, sql: x.sql === null ? null : clean(x.sql) }))
  return { tables, others }
}

const GRANT = (id: string, holder: string, scopeKey: string) => db.prepare(
  `INSERT INTO permission_grants (id, holder, holder_member, account_id, account_gen, operation, scope_json, scope_key, per_day, units_max,
     policy_rev, granted_by, granted_role, ceiling_rev, source_action, granted_at_ms)
   VALUES (?, ?, ?, 'shopify:store', 1000, 'shopify.order.tag_add', '{"shop":"store-a"}', ?, 50, 5, 3, ?, 'member', 1, NULL, 7)`,
).bind(id, `member:${holder}`, holder, scopeKey, holder)
const ACTION = (id: string, origin: string) => db.prepare(
  `INSERT INTO outbox_actions (id, rev, state, verdict, origin, via, asked_by, approver, chat_id, account_id, account_gen, operation,
     policy_rev, scope_json, scope_key, args_json, payload_hash, records, units, card_json, expires_at_ms, created_at_ms, updated_at_ms)
   VALUES (?, 1, 'waiting', 'ask', ?, 'tool', 'm_0895', 'm_0895', 'c_0895', 'shopify:store', 1000, 'shopify.order.tag_add', 3,
     '{"shop":"store-a"}', 'shop=store-a', '{}', ?, 1, 1, '{"title":"T","lines":[],"label":"Shopify","nudge":false}', 9, 1, 1)`,
).bind(id, origin, `h_${id}`)

let schemaBefore: Awaited<ReturnType<typeof schemaOf>>
let schemaAfter: Awaited<ReturnType<typeof schemaOf>>
let rowsBefore: { grants: Record<string, unknown>[]; actions: Record<string, unknown>[] }
let rowsAfter: { grants: Record<string, unknown>[]; actions: Record<string, unknown>[] }
const rows = async () => ({
  grants: (await db.prepare('SELECT * FROM permission_grants ORDER BY id').all<Record<string, unknown>>()).results,
  actions: (await db.prepare('SELECT * FROM outbox_actions ORDER BY id').all<Record<string, unknown>>()).results,
})

beforeAll(async () => {
  await applyD1Migrations(db, migrations.filter(m => m.name < '0895_'))
  await db.batch([
    db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES ('m_0895', 'person', 'member', 'active', 'Invented Person', 0)"),
    GRANT('pg_0895AAAAAAAAAAAAAAAAAA', 'm_0895', 'shop=store-a'),
    ACTION('ac_0895_chat', 'chat'),
    ACTION('ac_0895_routine', 'routine'),
  ])
  await db.prepare("UPDATE permission_grants SET revoked_at_ms = 9, revoked_by = 'm_0895', revoke_reason = 'removed' WHERE id = 'pg_0895AAAAAAAAAAAAAAAAAA'").run()
  await GRANT('pg_0895BBBBBBBBBBBBBBBBBB', 'm_0895', 'shop=store-a').run()
  schemaBefore = await schemaOf()
  rowsBefore = await rows()
  const mine = migrations.filter(m => m.name.startsWith('0895_'))
  expect(mine.map(m => m.name)).toEqual(['0895_routine_grants.sql'])
  await applyD1Migrations(db, mine)
  schemaAfter = await schemaOf()
  rowsAfter = await rows()
})

describe('0895_routine_grants', () => {
  it('adds the four columns and swaps the live index, nothing else (failure 1)', () => {
    expect(statements.map(q => q.replace(/;$/, ''))).toEqual([
      'ALTER TABLE permission_grants ADD COLUMN routine_id TEXT',
      'ALTER TABLE permission_grants ADD COLUMN instruction_sha TEXT',
      'ALTER TABLE outbox_actions ADD COLUMN routine_id TEXT',
      'ALTER TABLE outbox_actions ADD COLUMN instruction_sha TEXT',
      "CREATE UNIQUE INDEX permission_grants_live_by_routine ON permission_grants(holder, account_id, operation, scope_key, IFNULL(routine_id, '')) WHERE revoked_at_ms IS NULL",
      'DROP INDEX permission_grants_live',
    ])
  })

  it('keeps every grant and action as it was, the new columns null (failure 2)', () => {
    expect(rowsBefore.grants).toHaveLength(2)
    expect(rowsBefore.actions).toHaveLength(2)
    expect(rowsAfter.grants).toEqual(rowsBefore.grants.map(r => ({ ...r, routine_id: null, instruction_sha: null })))
    expect(rowsAfter.actions).toEqual(rowsBefore.actions.map(r => ({ ...r, routine_id: null, instruction_sha: null })))
  })

  it('changes the schema only by the four columns and the index (failure 3)', () => {
    expect(schemaAfter.tables.map(t => t.name)).toEqual(schemaBefore.tables.map(t => t.name))
    for (const [i, t] of schemaAfter.tables.entries()) {
      const was = schemaBefore.tables[i]!
      const added = (ADDED as Record<string, readonly string[]>)[t.name] ?? []
      expect(t.columns.filter(c => !added.includes(c.name as string)), t.name).toEqual(was.columns)
      expect(t.columns.filter(c => added.includes(c.name as string)), t.name).toEqual(
        added.map(name => ({ name, type: 'TEXT', notnull: 0, dflt_value: null, pk: 0, hidden: 0 })))
      expect(t.foreignKeys, t.name).toEqual(was.foreignKeys)
      if (t.name === 'permission_grants') {
        expect(t.indexes).toEqual([
          ...was.indexes.filter(x => x.name !== 'permission_grants_live'),
          { name: 'permission_grants_live_by_routine', unique: 1, origin: 'c', partial: 1 },
        ].sort((a, b) => String(a.name).localeCompare(String(b.name))))
      } else {
        expect(t.indexes, t.name).toEqual(was.indexes)
      }
    }
    const index = (o: typeof schemaAfter.others) => o.filter(x => x.name !== 'permission_grants_live' && x.name !== 'permission_grants_live_by_routine')
    expect(index(schemaAfter.others)).toEqual(index(schemaBefore.others))
    expect(schemaBefore.others.map(x => x.name)).toContain('permission_grants_live')
    expect(schemaAfter.others.map(x => x.name)).not.toContain('permission_grants_live')
  })

  it('one live grant per key and routine: a person\'s and each routine\'s may share a key, never two of one (failure 4)', async () => {
    const routine = (id: string, routineId: string) => db.prepare("UPDATE permission_grants SET routine_id = ?, instruction_sha = ? WHERE id = ?").bind(routineId, 'a'.repeat(64), id)
    // A second person grant on the live key is refused, as before.
    await expect(GRANT('pg_0895CCCCCCCCCCCCCCCCCC', 'm_0895', 'shop=store-a').run()).rejects.toThrow(/UNIQUE/)
    // A routine grant on the same key sits beside it; a second for the same routine doesn't; another routine's does.
    await db.batch([GRANT('pg_0895DDDDDDDDDDDDDDDDDD', 'm_0895', 'shop=store-b'), routine('pg_0895DDDDDDDDDDDDDDDDDD', 'rt_A')])
    await db.prepare("UPDATE permission_grants SET scope_key = 'shop=store-a' WHERE id = 'pg_0895DDDDDDDDDDDDDDDDDD'").run()
    await expect(db.batch([GRANT('pg_0895EEEEEEEEEEEEEEEEEE', 'm_0895', 'shop=store-c'), routine('pg_0895EEEEEEEEEEEEEEEEEE', 'rt_A'),
      db.prepare("UPDATE permission_grants SET scope_key = 'shop=store-a' WHERE id = 'pg_0895EEEEEEEEEEEEEEEEEE'")])).rejects.toThrow(/UNIQUE/)
    await db.batch([GRANT('pg_0895FFFFFFFFFFFFFFFFFF', 'm_0895', 'shop=store-c'), routine('pg_0895FFFFFFFFFFFFFFFFFF', 'rt_B'),
      db.prepare("UPDATE permission_grants SET scope_key = 'shop=store-a' WHERE id = 'pg_0895FFFFFFFFFFFFFFFFFF'")])
    const live = (await db.prepare("SELECT id, routine_id FROM permission_grants WHERE revoked_at_ms IS NULL AND scope_key = 'shop=store-a' ORDER BY id").all()).results
    expect(live).toEqual([
      { id: 'pg_0895BBBBBBBBBBBBBBBBBB', routine_id: null },
      { id: 'pg_0895DDDDDDDDDDDDDDDDDD', routine_id: 'rt_A' },
      { id: 'pg_0895FFFFFFFFFFFFFFFFFF', routine_id: 'rt_B' },
    ])
  })
})
