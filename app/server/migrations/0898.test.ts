// 0898_outbox_mark_rev (Stage 2 S-40 hardening, PR #915 GPT H2) on top of every earlier migration: a differential check
// on a database of its own, migrated through every earlier one, then 0898. Ways it can fail:
//  1. it does more than add the column, create the insert trigger and pin the stored rows;
//  2. a stored action changes other than its new column, or a row is lost; a connected tool's row the mark covers today
//     isn't pinned to the mark's revision (it would be stranded: the member's Approve refused, the card not the admins'),
//     another connected tool's row isn't pinned 0 (pinned, not covered), or another operation's row is pinned;
//  3. the schema changes elsewhere: a table, column, default, key or index other than these is changed, lost or added;
//  4. a row inserted after it isn't pinned as the outbox reads the mark (its revision while it names the row's tool,
//     else 0; only `mcp.tool.call`), whichever way it is inserted, or the trigger names another setting key;
//  5. an insert that names `mark_rev` (the backup's restore, ops/backup/restore.ts) is re-pinned to the mark now
//     instead of keeping the value it gave (the restored row would differ from its source and fail the proof).
//  6. an app insert names `mark_rev`: its row would skip the trigger and keep whatever it gave (a copy of another row's
//     pin), so the mark could cover a card it never covered at its insert. (A connected tool's batch remainder must copy
//     its parent's pin, batch/answer.ts and batch/send.ts: the one insert that may name it, and this test changes with it.)
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import { MEMBERS_APPROVE_KEY } from '../permissions/members-approve.ts'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const migrations = e.TEST_MIGRATIONS
const db = e.RESTORE_DB
/** A statement without its comment lines, on one line. */
const clean = (q: string) => q.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim()
const m0898 = migrations.find(m => m.name.startsWith('0898_'))
const statements = (m0898?.queries ?? []).map(clean).filter(q => q.length > 0)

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

const ACTION = (id: string, operation: string, accountId: string) => db.prepare(
  `INSERT INTO outbox_actions (id, rev, state, verdict, origin, via, asked_by, approver, chat_id, account_id, account_gen, operation,
     policy_rev, scope_json, scope_key, args_json, payload_hash, records, units, card_json, expires_at_ms, created_at_ms, updated_at_ms)
   VALUES (?, 1, 'waiting', 'exact', 'chat', 'tool', 'm_0898', 'm_0898', 'c_0898', ?, 1000, ?, 3,
     '{}', ?, '{}', ?, 1, 1, '{"title":"T","lines":[],"label":"Tool","nudge":false}', 9, 1, 1)`,
).bind(id, accountId, operation, `k_${id}`, `h_${id}`)
const MARK = (valueJson: string) => db.prepare(
  `INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES ('brand', ?, ?, 1, 1, 'm_0898', 'r')
   ON CONFLICT (owner, key) DO UPDATE SET value_json = excluded.value_json, rev = rev + 1`,
).bind(MEMBERS_APPROVE_KEY, valueJson)
const pinOf = (id: string) => db.prepare('SELECT mark_rev FROM outbox_actions WHERE id = ?').bind(id).first<number | null>('mark_rev')

let schemaBefore: Awaited<ReturnType<typeof schemaOf>>
let schemaAfter: Awaited<ReturnType<typeof schemaOf>>
let rowsBefore: Record<string, unknown>[]
let rowsAfter: Record<string, unknown>[]
const rows = async () => (await db.prepare('SELECT * FROM outbox_actions ORDER BY id').all<Record<string, unknown>>()).results

beforeAll(async () => {
  await applyD1Migrations(db, migrations.filter(m => m.name < '0898_'))
  await db.batch([
    db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES ('m_0898', 'person', 'member', 'active', 'Invented Person', 0)"),
    // The mark at revision 3, naming mcp:notes.
    MARK('"mcp:desk"'), MARK('"mcp:other"'), MARK('"mcp:notes"'),
    ACTION('ac_0898_notes', 'mcp.tool.call', 'mcp:notes'),
    ACTION('ac_0898_desk', 'mcp.tool.call', 'mcp:desk'),
    ACTION('ac_0898_shop', 'shopify.order.tag_add', 'shopify:store'),
  ])
  schemaBefore = await schemaOf()
  rowsBefore = await rows()
  const mine = migrations.filter(m => m.name.startsWith('0898_'))
  expect(mine.map(m => m.name)).toEqual(['0898_outbox_mark_rev.sql'])
  await applyD1Migrations(db, mine)
  schemaAfter = await schemaOf()
  rowsAfter = await rows()
})

describe('0898_outbox_mark_rev', () => {
  it('adds the column, the insert trigger and the pin of stored rows, nothing else (failure 1)', () => {
    expect(statements.map(q => q.replace(/;$/, ''))).toEqual([
      'ALTER TABLE outbox_actions ADD COLUMN mark_rev INTEGER',
      "CREATE TRIGGER outbox_actions_pin_mark AFTER INSERT ON outbox_actions WHEN NEW.operation = 'mcp.tool.call' AND NEW.mark_rev IS NULL BEGIN UPDATE outbox_actions SET mark_rev = COALESCE((SELECT s.rev FROM settings s WHERE s.owner = 'brand' AND s.key = 't:mcp_member_approve' AND s.value_json = '\"' || NEW.account_id || '\"'), 0) WHERE id = NEW.id; END",
      "UPDATE outbox_actions SET mark_rev = COALESCE((SELECT s.rev FROM settings s WHERE s.owner = 'brand' AND s.key = 't:mcp_member_approve' AND s.value_json = '\"' || outbox_actions.account_id || '\"'), 0) WHERE operation = 'mcp.tool.call'",
    ])
    // The trigger and the pin name the setting the outbox reads.
    expect(MEMBERS_APPROVE_KEY).toBe('t:mcp_member_approve')
  })

  it('keeps every action as it was, pinning only the connected tool\'s row the mark covers today (failure 2)', () => {
    expect(rowsBefore).toHaveLength(3)
    const pins: Record<string, number | null> = { ac_0898_notes: 3, ac_0898_desk: 0, ac_0898_shop: null }
    expect(rowsAfter).toEqual(rowsBefore.map(r => ({ ...r, mark_rev: pins[r.id as string] })))
  })

  it('changes the schema only by the column and the trigger (failure 3)', () => {
    expect(schemaAfter.tables.map(t => t.name)).toEqual(schemaBefore.tables.map(t => t.name))
    for (const [i, t] of schemaAfter.tables.entries()) {
      const was = schemaBefore.tables[i]!
      const added = t.name === 'outbox_actions' ? ['mark_rev'] : []
      expect(t.columns.filter(c => !added.includes(c.name as string)), t.name).toEqual(was.columns)
      expect(t.columns.filter(c => added.includes(c.name as string)), t.name).toEqual(
        added.map(name => ({ name, type: 'INTEGER', notnull: 0, dflt_value: null, pk: 0, hidden: 0 })))
      expect(t.foreignKeys, t.name).toEqual(was.foreignKeys)
      expect(t.indexes, t.name).toEqual(was.indexes)
    }
    expect(schemaAfter.others.filter(x => x.name !== 'outbox_actions_pin_mark')).toEqual(schemaBefore.others)
    expect(schemaAfter.others.filter(x => x.name === 'outbox_actions_pin_mark').map(x => ({ type: x.type, tbl_name: x.tbl_name }))).toEqual([{ type: 'trigger', tbl_name: 'outbox_actions' }])
  })

  it('pins each new row as the outbox reads the mark, whichever insert made it (failure 4)', async () => {
    await db.batch([ACTION('ac_0898_n2', 'mcp.tool.call', 'mcp:notes'), ACTION('ac_0898_d2', 'mcp.tool.call', 'mcp:desk'), ACTION('ac_0898_s2', 'shopify.order.tag_add', 'mcp:notes')])
    expect([await pinOf('ac_0898_n2'), await pinOf('ac_0898_d2'), await pinOf('ac_0898_s2')]).toEqual([3, 0, null])
    // An insert from a select (a batch's remainder is made that way) is pinned too.
    await db.prepare(
      `INSERT INTO outbox_actions (id, rev, state, verdict, origin, via, asked_by, approver, chat_id, account_id, account_gen, operation, policy_rev,
         scope_json, scope_key, args_json, payload_hash, records, units, card_json, expires_at_ms, created_at_ms, updated_at_ms)
       SELECT 'ac_0898_copy', rev, state, verdict, origin, via, asked_by, approver, chat_id, account_id, account_gen, operation, policy_rev,
         scope_json, 'k_copy', args_json, 'h_copy', records, units, card_json, expires_at_ms, created_at_ms, updated_at_ms FROM outbox_actions WHERE id = 'ac_0898_n2'`,
    ).run()
    expect(await pinOf('ac_0898_copy')).toBe(3)
    // Saved again (a new revision), removed (stored null) and forged: pinned to the revision now, or 0.
    await MARK('"mcp:notes"').run()
    await ACTION('ac_0898_n4', 'mcp.tool.call', 'mcp:notes').run()
    await MARK('null').run()
    await ACTION('ac_0898_none', 'mcp.tool.call', 'mcp:notes').run()
    await MARK('"mcp:notes" ').run()
    await ACTION('ac_0898_forged', 'mcp.tool.call', 'mcp:notes').run()
    expect([await pinOf('ac_0898_n4'), await pinOf('ac_0898_none'), await pinOf('ac_0898_forged')]).toEqual([4, 0, 0])
    // Rows already there keep the revision they were made under.
    expect(await pinOf('ac_0898_n2')).toBe(3)
  })

  it('keeps the value an insert names, as the restore puts a row back, and pins only when it names none (failure 5)', async () => {
    await MARK('"mcp:notes"').run()
    const now = await db.prepare(`SELECT rev FROM settings WHERE owner = 'brand' AND key = ?`).bind(MEMBERS_APPROVE_KEY).first<number>('rev')
    const named = (id: string, markRev: number | null) => db.prepare(
      `INSERT INTO outbox_actions (id, rev, state, verdict, origin, via, asked_by, approver, chat_id, account_id, account_gen, operation, policy_rev,
         scope_json, scope_key, args_json, payload_hash, records, units, card_json, expires_at_ms, created_at_ms, updated_at_ms, mark_rev)
       SELECT ?, rev, state, verdict, origin, via, asked_by, approver, chat_id, account_id, account_gen, operation, policy_rev,
         scope_json, 'k_' || ?, args_json, 'h_' || ?, records, units, card_json, expires_at_ms, created_at_ms, updated_at_ms, ? FROM outbox_actions WHERE id = 'ac_0898_n2'`,
    ).bind(id, id, id, markRev).run()
    // A row made before the mark (0), under an older revision (3) and under a removed mark (0) keep their pins, though the
    // mark names their tool now at another revision.
    await named('ac_0898_r0', 0)
    await named('ac_0898_r3', 3)
    expect([await pinOf('ac_0898_r0'), await pinOf('ac_0898_r3')]).toEqual([0, 3])
    // Named null is no value: pinned as any new row.
    await named('ac_0898_rn', null)
    expect(await pinOf('ac_0898_rn')).toBe(now)
  })

  it('no app insert into outbox_actions names mark_rev: every app row is pinned by the trigger (failure 6)', () => {
    const sources = import.meta.glob<string>(['../**/*.ts', '!../**/*.test.ts'], { query: '?raw', import: 'default', eager: true })
    let inserts = 0
    for (const [file, src] of Object.entries(sources)) {
      // A column array spread into an insert (store.ts INSERT_COLUMNS, batch/request.ts BATCH_COLUMNS) names it as a literal.
      expect(src, file).not.toMatch(/['"]mark_rev['"]/)
      for (const m of src.matchAll(/INSERT INTO outbox_actions\s*\(([^)]*)\)/g)) {
        inserts++
        expect(m[1], file).not.toMatch(/\bmark_rev\b/)
      }
    }
    // The scan read the outbox's own inserts (store.ts, batch/request.ts, batch/answer.ts, batch/send.ts), or it proved nothing.
    expect(inserts).toBeGreaterThanOrEqual(4)
  })
})
