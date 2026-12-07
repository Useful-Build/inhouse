// 0902_drop_inhouse_actor (one door, Release 2) on top of every earlier migration, on a database of its own. Ways it can
// fail:
//  1. the commit fails: a row that references a team row (any of the references to `members`) is left without its
//     parent by the rebuild, or a deferred foreign key check is still owed at the commit;
//  2. a team row is deleted, gets a new id, loses its name, or keeps a way in (an email, a sign-in subject, an open
//     status), or a person or service row changes;
//  3. a row of any other table changes, the audit log included, or another notice, a read of one or another setting is
//     deleted;
//  4. the schema changes beyond the two `members` CHECKs, the dropped column and the two dropped tables: a column,
//     default, key, index or trigger of `members` (or anything else) lost or changed;
//  5. a team row can still be written, or the two tables or the column survive.
// Checks 1 to 3 are a property over random databases, each compared with the same data put straight into a database
// built to 0902 (the differential): every table, row for row, and the schema.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { fc } from '@fast-check/vitest'
import { beforeAll, describe, expect, it } from 'vitest'
import { runs } from '../../shared/testing/prop-runs.ts'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const migrations = e.TEST_MIGRATIONS
const db = e.RESTORE_DB
/** A statement without its comment lines, on one line. */
const clean = (q: string) => q.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim()
const m0902 = migrations.find(m => m.name.startsWith('0902_'))
const statements = (m0902?.queries ?? []).map(clean).filter(q => q.length > 0)

const RETIRED_TEMPLATES = ['connection_admin_step', 'connection_login_given']
const RETIRED_KEYS = ['t:mcp_writes', 's:cap_ceiling']
const DROPPED_TABLES = ['support_grants', 'team_requests']

type Values = Record<string, unknown>
interface Row { table: string; values: Values }
const row = (table: string, values: Values): Row => ({ table, values })

// ---------- the database: its schema, a reset to a snapshot, a dump of every row ----------

type Entry = { type: string; name: string; tbl_name: string; sql: string | null }
const entries = async () => (await db.prepare(
  "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' ORDER BY rowid",
).all<Entry>()).results
const byName = (xs: Entry[]) => [...xs].sort((a, b) => `${a.type} ${a.name}`.localeCompare(`${b.type} ${b.name}`))

/** The plain tables (not an FTS5 table, not one of its shadow tables), and the tables in creation order, shadows aside. */
function tablesOf(all: Entry[]) {
  const virtual = all.filter(x => x.type === 'table' && /^CREATE VIRTUAL TABLE/i.test(x.sql ?? '')).map(x => x.name)
  const tables = all.filter(x => x.type === 'table' && !virtual.some(v => x.name.startsWith(`${v}_`)))
  return { tables, plain: tables.filter(t => !virtual.includes(t.name)).map(t => t.name) }
}

/** The schema as the database holds it: every table, index, trigger and view, with each table's columns, keys and indexes. */
async function schemaOf() {
  const all = await entries()
  const tables = []
  for (const t of byName(all.filter(x => x.type === 'table'))) {
    const q = (sql: string) => db.prepare(sql).bind(t.name).all().then(r => r.results)
    tables.push({
      name: t.name,
      sql: t.sql === null ? null : clean(t.sql),
      columns: await q('SELECT name, type, "notnull", dflt_value, pk, hidden FROM pragma_table_xinfo(?) ORDER BY cid'),
      foreignKeys: await q('SELECT "table", "from", "to", on_update, on_delete FROM pragma_foreign_key_list(?) ORDER BY id, seq'),
      indexes: await q('SELECT name, "unique", origin, partial FROM pragma_index_list(?) ORDER BY name'),
    })
  }
  const others = byName(all.filter(x => x.type !== 'table')).map(x => ({ ...x, sql: x.sql === null ? null : clean(x.sql) }))
  return { tables, others }
}

const insert = (r: Row) => {
  const cols = Object.keys(r.values)
  return db.prepare(`INSERT INTO "${r.table}" (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).bind(...cols.map(c => r.values[c]))
}

/** Every plain table's rows, each table's sorted, by table name. */
async function dump(): Promise<Record<string, Values[]>> {
  const { plain } = tablesOf(await entries())
  const results = await db.batch(plain.map(t => db.prepare(`SELECT * FROM "${t}"`)))
  return Object.fromEntries(plain.map((t, i) => [t, (results[i]!.results as Values[]).map(v => [JSON.stringify(v), v] as const).sort(([a], [b]) => a.localeCompare(b)).map(([, v]) => v)]))
}

interface Snapshot { tables: Entry[]; rest: string[]; seeds: Row[] }
/** The schema in creation order and the rows the migrations seeded, to put the database back to between runs. */
async function snapshot(): Promise<Snapshot> {
  const all = await entries()
  const { tables } = tablesOf(all)
  const seeds = Object.entries(await dump()).flatMap(([table, rows]) => rows.map(values => row(table, values)))
  return { tables, rest: all.filter(x => x.type !== 'table' && x.sql !== null).map(x => x.sql!), seeds }
}

/**
 * Every table dropped, each before the tables it references (an FTS5 table takes its shadows), then the snapshot made
 * again with its seeded rows.
 */
async function reset(s: Snapshot) {
  const names = tablesOf(await entries()).tables.map(t => t.name)
  const parents = (await db.batch(names.map(t => db.prepare('SELECT "table" AS parent FROM pragma_foreign_key_list(?)').bind(t))))
    .map(r => (r.results as { parent: string }[]).map(x => x.parent))
  const order: string[] = []
  while (order.length < names.length) {
    const left = names.filter(t => !order.includes(t))
    const free = left.filter(t => !left.some(c => c !== t && parents[names.indexOf(c)]!.includes(t)))
    if (free.length === 0) throw new Error(`reset: a foreign key cycle among ${left.join(', ')}`)
    order.push(...free)
  }
  await db.batch(order.map(t => db.prepare(`DROP TABLE "${t}"`)))
  // Seeds go in under deferred checks: a rebuilt parent table comes later in the schema than its children.
  await db.batch([
    ...s.tables.map(t => db.prepare(t.sql!)), ...s.rest.map(q => db.prepare(q)), db.prepare('PRAGMA defer_foreign_keys = ON'), ...s.seeds.map(insert),
  ])
}

/** 0902 as D1 applies a migration: its statements in one batch, one transaction. */
const run0902 = () => db.batch(m0902!.queries.map(q => db.prepare(q)))

// ---------- the data: people, team rows, a child row for every reference to members ----------

const STATUSES = ['invited', 'active', 'removed'] as const
const EMAILS = ['ana@brand.example', 'ops@inhouse.example', 'kai@brand.example']
const SUBJECTS = ['sub-a', 'sub-b', 'sub-c']
const MEMBER_COLUMNS = { title: null, photo_key: null, rev: 1, invited_by: null, pseudonymised_at_ms: null, req_id: null }

interface Person { role: 'member' | 'admin'; status: typeof STATUSES[number]; email: string | null; subject: string | null; removedAt: number | null; pseudonymised: boolean }
interface Team { status: typeof STATUSES[number]; name: string | null; email: string | null; subject: string | null; createdAt: number; removedAt: number | null; rev: number }
interface World {
  people: Person[]
  team: Team[]
  /** Per reference to members, how many more rows than the one that names a team row. */
  extra: number[]
  /** Indexes into the members, read modulo their count. */
  picks: number[]
  connections: { adminMaySignIn: 0 | 1; tools: number }[]
  grants: number
  retiredNotices: { template: string; audience: 'admins' | 'team'; reads: number }[]
  settings: string[]
}

const personArb = fc.record({
  role: fc.constantFrom('member' as const, 'admin' as const),
  status: fc.constantFrom(...STATUSES),
  email: fc.option(fc.constantFrom(...EMAILS), { nil: null }),
  subject: fc.option(fc.constantFrom(...SUBJECTS), { nil: null }),
  removedAt: fc.option(fc.integer({ min: 1, max: 1_000_000 }), { nil: null }),
  pseudonymised: fc.boolean(),
})
const teamArb = fc.record({
  status: fc.constantFrom(...STATUSES),
  name: fc.option(fc.constantFrom('Inhouse team', 'Ops (Inhouse)'), { nil: null }),
  email: fc.option(fc.constantFrom(...EMAILS), { nil: null }),
  subject: fc.option(fc.constantFrom(...SUBJECTS), { nil: null }),
  createdAt: fc.integer({ min: 1, max: 1_000_000 }),
  removedAt: fc.option(fc.integer({ min: 1, max: 1_000_000 }), { nil: null }),
  rev: fc.integer({ min: 1, max: 5 }),
})
const worldArb: fc.Arbitrary<World> = fc.record({
  people: fc.array(personArb, { maxLength: 5 }),
  team: fc.array(teamArb, { minLength: 1, maxLength: 3 }),
  extra: fc.array(fc.integer({ min: 0, max: 2 }), { minLength: 32, maxLength: 32 }),
  picks: fc.array(fc.nat(), { minLength: 128, maxLength: 128 }),
  connections: fc.array(fc.record({ adminMaySignIn: fc.constantFrom(0 as const, 1 as const), tools: fc.integer({ min: 0, max: 2 }) }), { maxLength: 2 }),
  grants: fc.integer({ min: 0, max: 2 }),
  retiredNotices: fc.array(fc.record({ template: fc.constantFrom(...RETIRED_TEMPLATES), audience: fc.constantFrom('admins' as const, 'team' as const), reads: fc.integer({ min: 0, max: 2 }) }), { maxLength: 3 }),
  settings: fc.subarray([...RETIRED_KEYS, 's:cap', 't:webfetch_mode', 't:tone']),
})

const notice = (id: string, over: Values): Row => row('notices', { id, audience: 'admins', audience_member_id: null, template: 'job_finished', fields_json: '{}', body: null, icon: 'bell', person_id: null, at_ms: 1, waiting: 0, link_json: '{}', source: 'jobs', ...over })

/** One row naming `by` in each reference to members (`k` keeps the row's keys apart). */
const CHILDREN: Record<string, (by: string, k: string) => Row[]> = {
  'activity_lines.actor_id': (by, k) => [row('activity_lines', { id: `al_a${k}`, at_ms: 1, kind: 'change', template: 't', fields_json: '{}', actor_id: by, source: 'test', source_key: `a${k}` })],
  'activity_lines.subject_id': (by, k) => [row('activity_lines', { id: `al_s${k}`, at_ms: 1, kind: 'change', template: 't', fields_json: '{}', subject_id: by, source: 'test', source_key: `s${k}` })],
  'audit_log.actor_id': (by, k) => [row('audit_log', { at_ms: 1, actor_id: by, action: 'grant.created', target_kind: 'grant', target_id: `g_${k}`, args_json: '{}', req_id: `r${k}` })],
  'brand_skills.created_by': (by, k) => [row('brand_skills', { id: `bs_c${k}`, name: `made-${k}`, description: 'D.', body: 'B.', created_by: by, created_at_ms: 1, updated_at_ms: 1 })],
  'brand_skills.updated_by': (by, k) => [row('brand_skills', { id: `bs_u${k}`, name: `edited-${k}`, description: 'D.', body: 'B.', updated_by: by, created_at_ms: 1, updated_at_ms: 2 })],
  'chats.owner_id': (by, k) => [row('chats', { id: `c_${k}`, owner_id: by, title: 'A chat', created_at_ms: 1, last_at_ms: 1 })],
  'connector_accounts.connected_by': (by, k) => [row('connector_accounts', { account_id: `slack:c${k}`, connector: 'slack', last_state: 'connected', last_state_at_ms: 1, connected_by: by, connected_at_ms: 1 })],
  'connector_accounts.disconnected_by': (by, k) => [row('connector_accounts', { account_id: `slack:d${k}`, connector: 'slack', last_state: 'disconnected', last_state_at_ms: 2, disconnected_by: by, disconnected_at_ms: 2 })],
  'library_marks.deleted_by': (by, k) => [row('library_marks', { file_id: `f_${k}`, source: 'chat', deleted_at_ms: 1, deleted_by: by })],
  'library_uploads.created_by': (by, k) => [row('library_uploads', { id: `lu_${k}`, name: 'a.csv', content_type: 'text/csv', bytes: 1, sha256: 'x', r2_key: `library/lu_${k}`, state: 'saved', created_by: by, created_at_ms: 1 })],
  'memories.owner_id': (by, k) => [row('memories', { id: `mem_${k}`, scope: 'person', owner_id: by, text: 'A fact.', status: 'active', created_by: by, created_at_ms: 1, updated_at_ms: 1 })],
  'notice_reads.member_id': (by, k) => [notice(`n_r${k}`, {}), row('notice_reads', { member_id: by, notice_id: `n_r${k}`, at_ms: 2 })],
  'notices.audience_member_id': (by, k) => [notice(`n_a${k}`, { audience: 'member', audience_member_id: by })],
  'notices.person_id': (by, k) => [notice(`n_p${k}`, { person_id: by })],
  'notify_channels.added_by': (by, k) => [row('notify_channels', { channel_id: `CA${k}`, name: `added-${k}`, added_by: by, added_at_ms: 1 })],
  'notify_channels.removed_by': (by, k) => [row('notify_channels', { channel_id: `CR${k}`, name: `removed-${k}`, added_by: by, added_at_ms: 1, removed_by: by, removed_at_ms: 2 })],
  'permission_grants.holder_member': (by, k) => [row('permission_grants', {
    id: `pg_${k}`, holder: `member:${by}`, holder_member: by, account_id: 'shopify:store', account_gen: 1, operation: 'shopify.product.update',
    scope_json: '{}', scope_key: `s${k}`, per_day: 1, policy_rev: 1, granted_by: by, granted_role: 'admin', ceiling_rev: 1, granted_at_ms: 1,
  })],
  'routines.creator_id': (by, k) => [row('routines', {
    id: `rt_${k}`, origin: 'team', name: 'A routine', instruction: 'Do it.', days_mask: 1, hour: 9, minute: 0, missed: 'skip', need: 0,
    creator_id: by, checked_until_ms: 1, created_at_ms: 1, updated_at_ms: 1,
  })],
  'team_requests.requested_by': (by, k) => [row('team_requests', { id: `tr_${k}`, kind: 'tool', text: 'A tool.', requested_by: by, status: 'open', created_at_ms: 1, updated_at_ms: 1 })],
  'today_aside.by': (by, k) => [row('today_aside', { item_id: `ti_${k}`, reason: 'dismissed', by, at_ms: 1 })],
}
const REFERENCES = Object.keys(CHILDREN).sort()

/** The rows of a world as a 0901 database holds them, in an order the foreign keys accept. */
function rowsOf(w: World): Row[] {
  const out: Row[] = []
  // A person's open email and every subject of one kind are unique (the members indexes): a later duplicate is dropped.
  const openEmails = new Set<string>()
  const subjects = { person: new Set<string>(), inhouse: new Set<string>() }
  const free = <T>(set: Set<T>, v: T | null) => (v === null || set.has(v) ? null : (set.add(v), v))
  w.people.forEach((p, i) => {
    const open = p.status !== 'removed'
    out.push(row('members', {
      ...MEMBER_COLUMNS, id: `m_p${i}`, kind: 'person', role: p.role, status: p.status, name: p.pseudonymised ? null : `Person ${i}`,
      email_norm: open ? free(openEmails, p.email) : p.email, subject: free(subjects.person, p.subject), service_name: null, created_at_ms: i + 1,
      removed_at_ms: p.status === 'removed' ? p.removedAt ?? 1 : null, pseudonymised_at_ms: p.pseudonymised ? 1 : null,
    }))
  })
  w.team.forEach((t, i) => {
    out.push(row('members', {
      ...MEMBER_COLUMNS, id: `m_t${i}`, kind: 'inhouse', role: null, status: t.status, name: t.name, email_norm: t.email,
      subject: free(subjects.inhouse, t.subject), service_name: null, rev: t.rev, created_at_ms: t.createdAt, removed_at_ms: t.removedAt,
    }))
  })
  const team = w.team.map((_, i) => `m_t${i}`)
  const everyone = [...w.people.map((_, i) => `m_p${i}`), ...team, 'm_system', 'm_smoke']
  let p = 0
  const pick = <T>(xs: T[]) => xs[w.picks[p++ % w.picks.length]! % xs.length]!
  REFERENCES.forEach((ref, r) => {
    out.push(...CHILDREN[ref]!(pick(team), `${r}_0`))
    for (let j = 1; j <= w.extra[r]!; j++) out.push(...CHILDREN[ref]!(pick(everyone), `${r}_${j}`))
  })
  w.connections.forEach((c, i) => {
    const slug = ['alpha', 'beta'][i]!
    out.push(row('tool_connections', {
      account_id: `mcp:${slug}`, slug, name: slug, about: '', transport: 'https', path: 'signin', connector: null, state: 'live', trusted: 0,
      admin_may_sign_in: c.adminMaySignIn, paused: 0, generation: 1, policy_rev: 1, synced_at_ms: 1, req_id: `r_${slug}`,
    }))
    for (let j = 0; j < c.tools; j++) {
      out.push(row('tool_connection_tools', { account_id: `mcp:${slug}`, name: `tool${j}`, hub_name: `${slug}_tool${j}`, def_hash: 'a'.repeat(64), mode: 'read', generation: 1, synced_at_ms: 1 }))
    }
  })
  for (let i = 0; i < w.grants; i++) {
    const by = pick(team)
    out.push(row('support_grants', { id: `g_${i}`, created_by: by, created_at_ms: 1, ends_at_ms: 2, ended_at_ms: 2, ended_by: by }))
  }
  w.retiredNotices.forEach((n, i) => {
    out.push(notice(`n_old${i}`, { template: n.template, audience: n.audience, source: 'connections' }))
    const readers = new Set(Array.from({ length: n.reads }, () => pick(everyone)))
    for (const by of readers) out.push(row('notice_reads', { member_id: by, notice_id: `n_old${i}`, at_ms: 3 }))
  })
  for (const key of w.settings) out.push(row('settings', { owner: 'brand', key, value_json: 'true', rev: 1, updated_at_ms: 1, updated_by: pick(team), req_id: `r_${key}` }))
  return out
}

/** A team row as 0902 leaves it: a removed Admin with no email and no sign-in subject; its id, name and the rest kept. */
const retire = (m: Values): Values => ({
  ...m, kind: 'person', role: 'admin', status: 'removed', email_norm: null, subject: null, removed_at_ms: m.removed_at_ms ?? m.created_at_ms,
})

/** The same data as a database built straight to 0902 holds it. */
function at0902(rows: Row[]): Row[] {
  const retiredNotices = new Set(rows.filter(r => r.table === 'notices' && RETIRED_TEMPLATES.includes(r.values.template as string)).map(r => r.values.id))
  return rows.flatMap(r => {
    if (DROPPED_TABLES.includes(r.table)) return []
    if (r.table === 'notices' && retiredNotices.has(r.values.id)) return []
    if (r.table === 'notice_reads' && retiredNotices.has(r.values.notice_id)) return []
    if (r.table === 'settings' && RETIRED_KEYS.includes(r.values.key as string)) return []
    if (r.table === 'tool_connections') {
      const { admin_may_sign_in: _dropped, ...values } = r.values
      return [row(r.table, values)]
    }
    return [r.table === 'members' && r.values.kind === 'inhouse' ? row('members', retire(r.values)) : r]
  })
}

let s0901: Snapshot
let s0902: Snapshot
let schema0901: Awaited<ReturnType<typeof schemaOf>>
let schema0902: Awaited<ReturnType<typeof schemaOf>>

beforeAll(async () => {
  await applyD1Migrations(db, migrations.filter(m => m.name < '0902_'))
  schema0901 = await schemaOf()
  s0901 = await snapshot()
  await run0902()
  schema0902 = await schemaOf()
  s0902 = await snapshot()
})

/**
 * Migrates the world's rows from 0901 and compares the result with the same data put into a database built to 0902.
 * Answers the migrated database's rows.
 */
async function migrateAndCompare(w: World): Promise<Record<string, Values[]>> {
  const rows = rowsOf(w)
  await reset(s0901)
  await db.batch(rows.map(insert))
  const before = await dump()
  await run0902()
  // Failure 1: the commit went through, and nothing is left owing.
  expect((await db.prepare('PRAGMA foreign_key_check').all()).results).toEqual([])
  const after = await dump()
  const schemaAfter = byName(await entries())

  // Failure 2: each team row retired in place, every other member row as it was.
  expect(after.members!.map(m => m.id).sort()).toEqual(before.members!.map(m => m.id).sort())
  for (const m of before.members!) expect(after.members!.find(x => x.id === m.id), String(m.id)).toEqual(m.kind === 'inhouse' ? retire(m) : m)
  // Failure 3: the audit log row for row, and (below) every other table.
  expect(after.audit_log).toEqual(before.audit_log)
  for (const t of DROPPED_TABLES) expect(after[t], t).toBeUndefined()

  await reset(s0902)
  await db.batch(at0902(rows).map(insert))
  expect(await dump()).toEqual(after)
  expect(byName(await entries())).toEqual(schemaAfter)
  return after
}

describe('0902_drop_inhouse_actor', () => {
  it('is the migration after 0901, and rebuilds members under its final name with the foreign keys deferred', () => {
    expect(m0902?.name).toBe('0902_drop_inhouse_actor.sql')
    expect(migrations.map(m => m.name).filter(n => n >= '0902')).toEqual(['0902_drop_inhouse_actor.sql'])
    expect(statements[0]).toBe('PRAGMA defer_foreign_keys = ON')
    expect(statements.filter(q => /^CREATE TABLE members\b/.test(q))).toHaveLength(1)
    for (const q of statements) expect(q, q).not.toMatch(/\bRENAME\b|\bUPDATE\b|audit_log/i)
  })

  it('every reference to members at 0901 gets a child row naming a team row', () => {
    const refs = schema0901.tables.flatMap(t => (t.foreignKeys as { table: string; from: string }[]).filter(k => k.table === 'members').map(k => `${t.name}.${k.from}`))
    expect(refs.sort()).toEqual(REFERENCES)
  })

  it('changes the schema only by the two members CHECKs, the dropped column and the two dropped tables (failure 4)', () => {
    const tables0901 = schema0901.tables.filter(t => !DROPPED_TABLES.includes(t.name))
    expect(schema0902.tables.map(t => t.name)).toEqual(tables0901.map(t => t.name))
    for (const [i, t] of schema0902.tables.entries()) {
      const was = tables0901[i]!
      if (t.name === 'members') {
        expect(t.sql).toBe(was.sql!
          .replace("kind IN ('person', 'inhouse', 'service')", "kind IN ('person', 'service')")
          .replace(" OR (kind = 'inhouse' AND role IS NULL AND service_name IS NULL)", ''))
        expect({ ...t, sql: null }).toEqual({ ...was, sql: null })
      } else if (t.name === 'tool_connections') {
        expect(t.sql).toBe(was.sql!.replace('admin_may_sign_in INTEGER NOT NULL CHECK (admin_may_sign_in IN (0, 1)), ', ''))
        expect(t.columns).toEqual((was.columns as { name: string }[]).filter(c => c.name !== 'admin_may_sign_in'))
        expect({ ...t, sql: null, columns: null }).toEqual({ ...was, sql: null, columns: null })
      } else {
        expect(t, t.name).toEqual(was)
      }
    }
    // Every index and trigger, the three of members made again as they were; only team_requests' index goes.
    expect(schema0902.others).toEqual(schema0901.others.filter(x => !DROPPED_TABLES.includes(x.tbl_name)))
    expect(schema0901.others.filter(x => DROPPED_TABLES.includes(x.tbl_name)).map(x => x.name)).toEqual(['team_requests_status'])
  })

  it('retires every team row in place and changes nothing else, as a database built straight to 0902 holds the same data (failures 1 to 3)', async () => {
    await fc.assert(fc.asyncProperty(worldArb, async w => { await migrateAndCompare(w) }), { numRuns: runs('default') })
  }, 120_000)

  it('a team row that shares its email and subject with an active Admin, its notices, settings and connection', async () => {
    const admin: Person = { role: 'admin', status: 'active', email: EMAILS[1]!, subject: SUBJECTS[0]!, removedAt: null, pseudonymised: false }
    const teamRow: Team = { status: 'active', name: 'Inhouse team', email: EMAILS[1]!, subject: SUBJECTS[0]!, createdAt: 5, removedAt: null, rev: 2 }
    const after = await migrateAndCompare({
      people: [admin], team: [teamRow], extra: REFERENCES.map(() => 1), picks: [0, 1, 2, 3],
      connections: [{ adminMaySignIn: 1, tools: 1 }], grants: 1,
      retiredNotices: [{ template: RETIRED_TEMPLATES[0]!, audience: 'admins', reads: 2 }, { template: RETIRED_TEMPLATES[1]!, audience: 'team', reads: 1 }],
      settings: [...RETIRED_KEYS, 's:cap'],
    })
    expect(after.members!.filter(m => m.id === 'm_p0' || m.id === 'm_t0')).toEqual([
      expect.objectContaining({ id: 'm_p0', kind: 'person', role: 'admin', status: 'active', name: 'Person 0', email_norm: EMAILS[1], subject: SUBJECTS[0], removed_at_ms: null, rev: 1 }),
      expect.objectContaining({ id: 'm_t0', kind: 'person', role: 'admin', status: 'removed', name: 'Inhouse team', email_norm: null, subject: null, removed_at_ms: 5, rev: 2 }),
    ])
    expect(after.settings!.map(s => s.key)).toEqual(['s:cap'])
    expect(after.notices!.filter(n => n.source === 'connections')).toEqual([])
    expect(after.notice_reads!.filter(r => String(r.notice_id).startsWith('n_old'))).toEqual([])
    expect(after.connector_accounts!.filter(a => a.connected_by === 'm_t0').length).toBeGreaterThan(0)
  })

  it('refuses a team row and has neither table nor the column (failure 5)', async () => {
    await reset(s0902)
    const put = (kind: string, role: string | null) => db.prepare('INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES (?, ?, ?, ?, ?, 1)').bind(`m_${kind}${role ?? ''}`, kind, role, 'active', 'Ops').run()
    await expect(put('inhouse', null)).rejects.toThrow(/CHECK/)
    await expect(put('inhouse', 'admin')).rejects.toThrow(/CHECK/)
    await put('person', 'admin')
    const names = (await entries()).map(x => x.name)
    for (const t of [...DROPPED_TABLES, 'team_requests_status', 'members_hold']) expect(names, t).not.toContain(t)
    const cols = (await db.prepare("SELECT name FROM pragma_table_info('tool_connections')").all<{ name: string }>()).results.map(c => c.name)
    expect(cols).toContain('trusted')
    expect(cols).not.toContain('admin_may_sign_in')
  })
})
