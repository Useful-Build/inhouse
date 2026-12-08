// 0903_connected_switch on top of every earlier migration, on a database of its own: the insert trigger that pins
// `outbox_actions.mark_rev` reads "Members can use changes" as a set of tools, a partial index serves the switch writes'
// volume cap, and D1's copy of a connection's tools takes Ask each time. Ways it can fail:
//  1. it does more than replace the trigger, add the cap's index and widen `tool_connection_tools.mode`: another table,
//     column, index or stored row changes;
//  2. a new connected tool's row isn't pinned as the outbox reads the set (permissions/members-approve.ts
//     `membersApproveStored`): its revision while the set holds the row's tool, else 0; null for any other operation;
//  3. one id matches inside another (`mcp:notes` in `mcp:notesdesk`), or a forged value (not JSON, not a string) fails
//     the insert instead of pinning 0;
//  4. an insert that names `mark_rev` (the backup's restore) is re-pinned;
//  5. a stored tool row changes or is lost in the rebuild, the table changes in any other way (a column, a CHECK, the
//     key, the unique hub name), or `ask` still can't be stored (or a mode that isn't one can).
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import { MEMBERS_APPROVE_KEY, membersApproveStored } from '../permissions/members-approve.ts'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const migrations = e.TEST_MIGRATIONS
const db = e.RESTORE_DB
const clean = (q: string) => q.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim()
const m0903 = migrations.find(m => m.name.startsWith('0903_'))
const statements = (m0903?.queries ?? []).map(clean).filter(q => q.length > 0)
const schema = async () => (await db.prepare(
  "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' ORDER BY type, name",
).all<{ type: string; name: string; sql: string }>()).results

const ACTION = (id: string, operation: string, accountId: string, markRev?: number) => db.prepare(
  `INSERT INTO outbox_actions (id, rev, state, verdict, origin, via, asked_by, approver, chat_id, account_id, account_gen, operation,
     policy_rev, scope_json, scope_key, args_json, payload_hash, records, units, card_json, expires_at_ms, created_at_ms, updated_at_ms${markRev === undefined ? '' : ', mark_rev'})
   VALUES (?, 1, 'waiting', 'exact', 'chat', 'tool', 'm_0903', 'm_0903', 'c_0903', ?, 1000, ?, 3,
     '{}', ?, '{}', ?, 1, 1, '{"title":"T","lines":[],"label":"Tool","nudge":false}', 9, 1, 1${markRev === undefined ? '' : ', ?'})`,
).bind(id, accountId, operation, `k_${id}`, `h_${id}`, ...(markRev === undefined ? [] : [markRev]))
const MARK = (valueJson: string) => db.prepare(
  `INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES ('brand', ?, ?, 1, 1, 'm_0903', 'r')
   ON CONFLICT (owner, key) DO UPDATE SET value_json = excluded.value_json, rev = rev + 1`,
).bind(MEMBERS_APPROVE_KEY, valueJson)
const pinOf = (id: string) => db.prepare('SELECT mark_rev FROM outbox_actions WHERE id = ?').bind(id).first<number | null>('mark_rev')
const markRev = () => db.prepare(`SELECT rev FROM settings WHERE owner = 'brand' AND key = ?`).bind(MEMBERS_APPROVE_KEY).first<number>('rev')
const rows = async () => (await db.prepare('SELECT * FROM outbox_actions ORDER BY id').all<Record<string, unknown>>()).results

const TOOL_COLUMNS = 'account_id, name, hub_name, def_hash, mode, hidden, generation, synced_at_ms'
const tools = async () => (await db.prepare(`SELECT ${TOOL_COLUMNS} FROM tool_connection_tools ORDER BY account_id, name`).all<Record<string, unknown>>()).results
const toolTableSql = async () => (await db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tool_connection_tools'").first<{ sql: string }>())!.sql
const TOOL = (name: string, hubName: string, mode: string, hidden: string | null = null) => db.prepare(
  `INSERT INTO tool_connection_tools (${TOOL_COLUMNS}) VALUES ('mcp:notes', ?, ?, ?, ?, ?, 3, 7)`,
).bind(name, hubName, 'a'.repeat(64), mode, hidden)
let toolsBefore: Record<string, unknown>[]
let toolSqlBefore: string
let schemaBefore: Awaited<ReturnType<typeof schema>>
let schemaAfter: Awaited<ReturnType<typeof schema>>
let rowsBefore: Record<string, unknown>[]

beforeAll(async () => {
  await applyD1Migrations(db, migrations.filter(m => m.name < '0903_'))
  await db.batch([
    db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES ('m_0903', 'person', 'member', 'active', 'Invented Person', 0)"),
    MARK('"mcp:desk"'), MARK('"mcp:notes"'),
    ACTION('ac_0903_notes', 'mcp.tool.call', 'mcp:notes'),
    ACTION('ac_0903_desk', 'mcp.tool.call', 'mcp:desk'),
    ACTION('ac_0903_shop', 'shopify.order.tag_add', 'shopify:store'),
    db.prepare(
      `INSERT INTO tool_connections (account_id, slug, name, about, transport, path, state, trusted, admin_may_sign_in, paused, generation, policy_rev, synced_at_ms, req_id)
       VALUES ('mcp:notes', 'notes', 'Notes', 'Invented notes', 'https', 'key', 'live', 0, 0, 0, 3, 4, 1, 'r')`,
    ),
    TOOL('notes_write', 'notes_notes_write', 'write'), TOOL('notes_search', 'notes_notes_search', 'read'),
    TOOL('notes_delete', 'notes_notes_delete', 'off', 'changed'), TOOL('notes_new', 'notes_notes_new', 'new'),
  ])
  schemaBefore = await schema()
  rowsBefore = await rows()
  toolsBefore = await tools()
  toolSqlBefore = await toolTableSql()
  expect(migrations.filter(m => m.name.startsWith('0903_')).map(m => m.name)).toEqual(['0903_connected_switch.sql'])
  await applyD1Migrations(db, migrations.filter(m => m.name.startsWith('0903_')))
  schemaAfter = await schema()
})

describe('0903_members_mark_set', () => {
  it('replaces the insert trigger, adds the cap\'s index and rebuilds the tools copy, nothing else; stored rows keep their pins (failures 1 and 4)', async () => {
    expect(statements[0]).toBe('DROP TRIGGER outbox_actions_pin_mark')
    expect(statements).toHaveLength(8)
    expect(statements.slice(3).map(q => q.split(' (')[0]!.split(' SELECT')[0])).toEqual([
      'CREATE TABLE tool_connection_tools_new', 'INSERT INTO tool_connection_tools_new', 'DROP TABLE tool_connection_tools',
      'ALTER TABLE tool_connection_tools_new RENAME TO tool_connection_tools', 'CREATE UNIQUE INDEX tool_connection_tools_hub_name ON tool_connection_tools(hub_name)',
    ])
    expect(statements[1]).toMatch(/^CREATE TRIGGER outbox_actions_pin_mark AFTER INSERT ON outbox_actions WHEN NEW\.operation = 'mcp\.tool\.call' AND NEW\.mark_rev IS NULL BEGIN /)
    expect(statements[2]).toBe("CREATE INDEX outbox_actions_switch ON outbox_actions (account_id, created_at_ms) WHERE operation = 'mcp.tool.call' AND verdict = 'run'")
    const mine = ['outbox_actions_pin_mark', 'outbox_actions_switch', 'tool_connection_tools']
    const others = (s: typeof schemaBefore) => s.filter(x => !mine.includes(x.name))
    expect(others(schemaAfter)).toEqual(others(schemaBefore))
    expect(schemaAfter.filter(x => mine.includes(x.name)).map(x => x.type)).toEqual(['index', 'table', 'trigger'])
    // The cap's count reads the index (a full scan of every action at each switch write would grow with the table).
    const plan = await db.prepare(
      "EXPLAIN QUERY PLAN SELECT COUNT(*) FROM outbox_actions WHERE operation = 'mcp.tool.call' AND verdict = 'run' AND account_id = ? AND created_at_ms > ?",
    ).bind('mcp:notes', 0).all<{ detail: string }>()
    expect(plan.results.map(r => r.detail).join(' ')).toContain('outbox_actions_switch')
    expect(rowsBefore.map(r => [r.id, r.mark_rev])).toEqual([['ac_0903_desk', 0], ['ac_0903_notes', 2], ['ac_0903_shop', null]])
    expect(await rows()).toEqual(rowsBefore)
  })

  it('pins each new row as the outbox reads the set, for any stored text (failures 2 and 3)', async () => {
    const texts = [
      '"mcp:notes"', '"mcp:desk\\nmcp:notes"', '"mcp:notes\\nmcp:desk"', '"mcp:notesdesk"', '"mcp:note"', '"mcp:desk\\n"',
      '"\\nmcp:notes\\n"', '"mcp:notes "', ' "mcp:notes" ', '"mcp:notes', '["mcp:notes"]', '{"t":"mcp:notes"}', 'null', '""', '7',
      '"mcp:desk\\r\\nmcp:notes"', '"mcp:desk\\u000amcp:notes"', 'not json',
    ]
    let n = 0
    for (const text of texts) {
      await MARK(text).run()
      const rev = await markRev()
      for (const accountId of ['mcp:notes', 'mcp:desk', 'mcp:notesdesk']) {
        const id = `ac_0903_${n++}`
        await ACTION(id, 'mcp.tool.call', accountId).run()
        const want = membersApproveStored(text).includes(accountId) ? rev : 0
        expect(await pinOf(id), `${text} / ${accountId}`).toBe(want)
      }
      const other = `ac_0903_${n++}`
      await ACTION(other, 'shopify.order.tag_add', 'mcp:notes').run()
      expect(await pinOf(other)).toBeNull()
    }
    // A set naming two tools covers both at once.
    expect(membersApproveStored('"mcp:desk\\nmcp:notes"')).toEqual(['mcp:desk', 'mcp:notes'])
  })

  it('keeps the value an insert names (failure 4)', async () => {
    await MARK('"mcp:notes"').run()
    await ACTION('ac_0903_named', 'mcp.tool.call', 'mcp:notes', 1).run()
    expect(await pinOf('ac_0903_named')).toBe(1)
  })
})

describe('tool_connection_tools takes Ask each time (failure 5)', () => {
  it('keeps every stored tool row, and the table is the same but for the one mode', async () => {
    expect(toolsBefore).toHaveLength(4)
    expect(await tools()).toEqual(toolsBefore)
    const clean1 = (q: string) => q.replace(/\s+/g, ' ').trim()
    expect(clean1(await toolTableSql())).toBe(clean1(toolSqlBefore)
      .replace("CREATE TABLE tool_connection_tools (", 'CREATE TABLE "tool_connection_tools" (')
      .replace("mode IN ('new', 'read', 'write', 'off')", "mode IN ('new', 'read', 'write', 'ask', 'off')"))
    // The key and the unique hub name, as before (the key's own index takes the rebuilt table's first name).
    const keys = await db.prepare("SELECT \"unique\", origin FROM pragma_index_list('tool_connection_tools') ORDER BY origin").all()
    expect(keys.results).toEqual([{ unique: 1, origin: 'c' }, { unique: 1, origin: 'pk' }])
  })

  it('stores ask; refuses a mode that is none, a repeated hub name and a tool of no connection', async () => {
    await TOOL('notes_ask', 'notes_notes_ask', 'ask').run()
    expect(await db.prepare("SELECT mode FROM tool_connection_tools WHERE name = 'notes_ask'").first('mode')).toBe('ask')
    await expect(TOOL('notes_on', 'notes_notes_on', 'on').run()).rejects.toThrow(/CHECK/)
    await expect(TOOL('notes_other', 'notes_notes_ask', 'read').run()).rejects.toThrow(/UNIQUE/)
    await expect(db.prepare(`INSERT INTO tool_connection_tools (${TOOL_COLUMNS}) VALUES ('mcp:gone', 'x', 'gone_x', ?, 'read', NULL, 1, 1)`).bind('a'.repeat(64)).run()).rejects.toThrow(/FOREIGN KEY/)
  })
})
