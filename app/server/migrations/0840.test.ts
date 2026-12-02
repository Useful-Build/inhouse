// 0840_proactive (Stage 1 M5-R, section 6 of the M5 plan) on top of every earlier migration. Ways it can fail:
//  1. a statement that isn't additive: a DROP, a RENAME, a trigger, a write (INSERT, REPLACE, UPDATE, DELETE), or an
//     ALTER other than ADD COLUMN;
//  2. a table rebuilt: a CREATE TABLE of a name an earlier migration made (the only way to change an existing CHECK);
//  3. an added column an existing write can't leave out (NOT NULL with no constant default), or one with no table;
//  4. a seeded row: a new table not empty once every migration has run;
//  5. the tables and columns differ from section 6's list;
//  6. the constraints the later packages lean on don't hold: one open background run, the gate on only with an
//     Admin-set budget, one reversal per action, a background grant's `runs_in`.
// The M5 removal's 0841 drops all of it (0841.test.ts), so the database checks run on a database migrated through 0840
// only: the schema every deployed brand had between the two.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const db = e.RESTORE_DB
const migrations = e.TEST_MIGRATIONS
const fails = async (sql: string, ...args: unknown[]) => {
  let error: unknown = null
  try { await db.prepare(sql).bind(...args).run() } catch (err) { error = err }
  return error !== null
}
/** A statement without its leading comment lines, on one line. */
const clean = (q: string) => q.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim()
const m0840 = migrations.find(m => m.name.startsWith('0840_'))
const earlier = migrations.filter(m => m.name < '0840_').flatMap(m => m.queries.map(clean))
const statements = (m0840?.queries ?? []).map(clean).filter(q => q.length > 0)

/** Section 6's new tables and new columns, written out from the plan. */
const NEW_TABLES = ['proactive_gate', 'watch_checks', 'findings', 'proactive_briefs', 'proactive_slack_channels', 'proactive_runs', 'usage_calls', 'usage_pool_days']
const NEW_COLUMNS = [
  'permission_grants.runs_in', 'permission_grants.expires_at_ms',
  'outbox_actions.proactive_epoch', 'outbox_actions.finding_id', 'outbox_actions.prior_absent_json', 'outbox_actions.reverses',
  'usage_turns.ceiling_micro', 'usage_turns.pool_day',
  'chats.unattended',
]

type Parsed = { kind: 'table'; name: string } | { kind: 'index'; name: string; on: string } | { kind: 'column'; table: string; column: string; def: string } | { kind: 'other'; sql: string }
/** What one statement does, by its shape; anything that isn't a new table, index or column is `other`. */
function parse(q: string): Parsed {
  let m = /^CREATE TABLE (\w+) \(/i.exec(q)
  if (m) return { kind: 'table', name: m[1] }
  m = /^CREATE (?:UNIQUE )?INDEX (\w+) ON (\w+)\s*\(/i.exec(q)
  if (m) return { kind: 'index', name: m[1], on: m[2] }
  m = /^ALTER TABLE (\w+) ADD COLUMN (\w+) (.*)$/i.exec(q)
  if (m) return { kind: 'column', table: m[1], column: m[2], def: m[3] }
  return { kind: 'other', sql: q }
}
const earlierTables = new Set(earlier.flatMap(q => [...q.matchAll(/CREATE (?:VIRTUAL )?TABLE (?:IF NOT EXISTS )?(\w+)/gi)].map(m => m[1])))
const earlierIndexes = new Set(earlier.flatMap(q => [...q.matchAll(/CREATE (?:UNIQUE )?INDEX (?:IF NOT EXISTS )?(\w+)/gi)].map(m => m[1])))

beforeAll(async () => {
  await applyD1Migrations(db, migrations.filter(m => m.name <= '0840_proactive.sql'))
  expect(await db.prepare("SELECT name FROM d1_migrations ORDER BY id DESC LIMIT 1").first<string>('name')).toBe('0840_proactive.sql')
})

describe('0840_proactive', () => {
  it('is in the migration set, after 0801 and before any other M5 number but the removal (0841)', () => {
    expect(m0840?.name).toBe('0840_proactive.sql')
    expect(migrations.filter(m => m.name >= '0840_' && m.name < '0880_').map(m => m.name)).toEqual(['0840_proactive.sql', '0841_drop_proactive.sql'])
  })

  it('is only new tables, new indexes and added columns: no drop, rename, trigger, write or other ALTER (failure 1)', () => {
    expect(statements.length).toBeGreaterThan(0)
    expect(statements.map(parse).filter(p => p.kind === 'other')).toEqual([])
    for (const q of statements) expect(q, q).not.toMatch(/\b(DROP|RENAME|TRIGGER|INSERT|REPLACE|UPDATE|DELETE)\b/i)
  })

  it('creates no table or index an earlier migration made: nothing is rebuilt, so no existing CHECK changes (failure 2)', () => {
    const parsed = statements.map(parse)
    expect(parsed.filter(p => p.kind === 'table' && earlierTables.has(p.name))).toEqual([])
    expect(parsed.filter(p => p.kind === 'index' && earlierIndexes.has(p.name))).toEqual([])
  })

  it('adds each column to a table that already exists, nullable or with a constant default (failure 3)', () => {
    for (const p of statements.map(parse)) {
      if (p.kind !== 'column') continue
      expect(earlierTables.has(p.table), `${p.table}.${p.column}`).toBe(true)
      if (/\bNOT NULL\b/i.test(p.def)) expect(p.def, `${p.table}.${p.column}`).toMatch(/\bDEFAULT ('[^']*'|-?\d+)/i)
      expect(p.def, `${p.table}.${p.column}`).not.toMatch(/\b(PRIMARY KEY|UNIQUE|REFERENCES)\b/i)
    }
  })

  it('seeds no row: every new table is empty once every migration has run (failure 4)', async () => {
    for (const t of NEW_TABLES) expect((await db.prepare(`SELECT count(*) AS n FROM ${t}`).first<number>('n')), t).toBe(0)
    // The gate's missing row is "off" (N54): nothing creates it.
    expect(await db.prepare('SELECT 1 FROM proactive_gate WHERE id = 1').first()).toBeNull()
  })

  it('creates exactly section 6\'s tables and columns (failure 5)', async () => {
    const parsed = statements.map(parse)
    expect(parsed.filter(p => p.kind === 'table').map(p => (p as { name: string }).name)).toEqual(NEW_TABLES)
    expect(parsed.filter(p => p.kind === 'column').map(p => `${(p as { table: string }).table}.${(p as { column: string }).column}`)).toEqual(NEW_COLUMNS)
    for (const c of NEW_COLUMNS) {
      const [table, column] = c.split('.')
      const info = (await db.prepare(`SELECT name, dflt_value FROM pragma_table_info('${table}')`).all<{ name: string; dflt_value: string | null }>()).results
      expect(info.map(i => i.name), c).toContain(column)
    }
    // The existing rows keep working: a grant made before 0840 runs in `all`, a chat isn't unattended.
    const dflt = async (t: string, col: string) => (await db.prepare(`SELECT dflt_value FROM pragma_table_info('${t}') WHERE name = ?`).bind(col).first<string | null>('dflt_value'))
    expect(await dflt('permission_grants', 'runs_in')).toBe("'all'")
    expect(await dflt('chats', 'unattended')).toBe('0')
  })

  it('holds the constraints the later packages lean on (failure 6)', async () => {
    // One open background run at a time; a closed one doesn't count.
    const run = 'INSERT INTO proactive_runs (id, finding_id, episode, epoch, check_rev, state, claimed_at_ms, ended_at_ms) VALUES (?, ?, 1, 1, 1, ?, 1, ?)'
    expect(await fails(run, 'run_a', 'fd_a', 'claimed', null)).toBe(false)
    expect(await fails(run, 'run_b', 'fd_b', 'started', null)).toBe(true)
    expect(await fails(run, 'run_c', 'fd_c', 'ended', 2)).toBe(false)
    expect(await fails(run, 'run_d', 'fd_d', 'refused', null)).toBe(true)
    await db.prepare("UPDATE proactive_runs SET state = 'lost', ended_at_ms = 3 WHERE id = 'run_a'").run()
    expect(await fails(run, 'run_e', 'fd_e', 'claimed', null)).toBe(false)
    // The gate: on only with a budget an Admin set; times as HH:MM.
    const gate = "INSERT INTO proactive_gate (id, enabled, epoch, budget_micro, budget_set_by, quiet_from, quiet_to, brief_at, rev, updated_by, updated_at_ms) VALUES (1, ?, 0, ?, ?, ?, '07:00', '07:30', 1, 'm_admin', 1)"
    expect(await fails(gate, 1, null, null, '20:00')).toBe(true)
    expect(await fails(gate, 1, 0, 'm_admin', '20:00')).toBe(true)
    expect(await fails(gate, 1, 100_000_000, null, '20:00')).toBe(true)
    expect(await fails(gate, 0, null, null, '24:00')).toBe(true)
    expect(await fails(gate, 0, null, null, '20:00')).toBe(false)
    expect(await fails("INSERT INTO proactive_gate (id, enabled, epoch, quiet_from, quiet_to, brief_at, rev, updated_by, updated_at_ms) VALUES (2, 0, 0, '20:00', '07:00', '07:30', 1, 'm_admin', 1)")).toBe(true)
    // A grant's `runs_in` is closed; a reversal names one action once.
    const grant = `INSERT INTO permission_grants (id, holder, account_id, account_gen, operation, scope_json, scope_key, per_day, policy_rev, granted_by, granted_role, ceiling_rev, granted_at_ms, runs_in)
      VALUES (?, 'brand', 'shopify:x', 1, 'shopify.order.tag_add', '{}', ?, 1, 1, 'm_admin', 'admin', 1, 1, ?)`
    expect(await fails(grant, 'pg_a', 'k_a', 'chat')).toBe(true)
    expect(await fails(grant, 'pg_b', 'k_b', 'background')).toBe(false)
    expect(await db.prepare("SELECT runs_in, expires_at_ms FROM permission_grants WHERE id = 'pg_b'").first()).toEqual({ runs_in: 'background', expires_at_ms: null })
    // #830 review: the shapes the plan's notes don't fix stay the code's (no CHECK to rebuild later): a finding's id, and a
    // check's entity field name past 64 characters.
    expect(await fails(`INSERT INTO findings (id, dedupe_key, check_id, entity_key, episode, state, urgent, fields_json, fingerprint, verdict, status, first_seen_ms, last_seen_ms, last_changed_ms)
      VALUES ('finding-of-another-shape', ?, 'wc_x', 'sku-1', 1, 'open', 0, '{}', ?, 'tell', 'none', 1, 1, 1)`, 'd'.repeat(64), 'e'.repeat(64))).toBe(false)
    const check = `INSERT INTO watch_checks (id, state, name, mode, script, script_hash, tools_json, rule_json, entity, watch_json, every_min, urgent, may_act, enabled, created_at_ms)
      VALUES (?, 'suggested', 'A check', 'threshold', 'return 1', ?, '[]', '{}', ?, '[]', 120, 0, 0, 1, 1)`
    expect(await fails(check, `wc_${'L'.repeat(22)}`, 'a'.repeat(64), 'e'.repeat(100))).toBe(false)
    expect(await fails(check, `wc_${'E'.repeat(22)}`, 'a'.repeat(64), '')).toBe(true)
    const idx = (await db.prepare("SELECT sql FROM sqlite_master WHERE name = 'outbox_actions_reverses'").first<string>('sql'))!
    expect(clean(idx)).toBe('CREATE UNIQUE INDEX outbox_actions_reverses ON outbox_actions(reverses) WHERE reverses IS NOT NULL')
  })
})
