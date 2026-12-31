// A backup taken under an earlier release, restored with this release's code through to `restored`. The source is a
// database at that release's real migrations, backed up, then migrated to this release and aged by its retention, as a
// brand's live database is. Ways it can fail, written down first:
//  1. the import refuses the backup because this release's registry has a table, column or index the backup hasn't, or
//     lacks one it has;
//  2. the reconcile runs on a target that wasn't migrated to this release, or that skipped one migration (a column or an
//     index is missed as easily as a table), and doesn't name what's missing;
//  3. the replay stops at a store the deletion log names and the backup never had, or a row aged after the backup comes back;
//  4. a search index this release added since is left out of the rebuild;
//  5. migrated forward, its schema or rows differ from what the same migrations made of the live database.
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'
import { SYSTEM_MEMBER_ID } from '../../server/db/ids.ts'
import { restoreKey } from '../../server/db/r2-keys.ts'
import { retentionPass, retentionStores } from '../../server/ops/retention-handlers.ts'
import { applyMigrationsInOneBatch } from '../../server/testing/migrations-batch.ts'
import { resetDb } from '../../server/testing/reset-db.ts'
import { listDeletionLog } from '../delete/log.ts'
import { tables } from '../tables/index.ts'
import type { TableEntry } from '../tables/types.ts'
import { backup } from './backup.ts'
import { checkBeforeSwitch, confirmRestore, reconcile } from './reconcile/index.ts'
import { emptyBucket, migrations } from './reconcile/test-support.ts'
import { restore } from './restore.ts'
import { SCHEMA_SELECT, schemaFingerprint } from './schema.ts'
import type { SchemaRow } from './schema.ts'
import { TABLE_RULES, ownTables } from './tables.ts'
import type { TableRule } from './tables.ts'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const DAY = 86_400_000
/** The backup, a day ago: the deletion log's entries take the clock's time and must come after it. */
const B = Date.now() - DAY
const ADA = 'm_adminadminadminadmina'
const at = (nowMs: number, actorId = SYSTEM_MEMBER_ID) => ({ actorId, requestId: `req-earlier-${nowMs}`, nowMs })
const rows = async <T = Record<string, unknown>>(db: D1Database, sql: string) => (await db.prepare(sql).all<T>()).results
/** Everything a database holds: its schema, and every row of every table this release backs up. */
async function contents(db: D1Database): Promise<Record<string, unknown[]>> {
  const out: Record<string, unknown[]> = { schema: await schemaFingerprint(db, await rows<SchemaRow>(db, SCHEMA_SELECT)) }
  for (const { name, orderBy } of TABLE_RULES) out[name] = await rows(db, `SELECT * FROM "${name}" ORDER BY ${orderBy.join(', ')}`)
  return out
}

/**
 * The registry and rules an earlier release's backup ran with, read from its database: this release's where the table
 * still fits them, else the table whole by its primary key (a table dropped or changed since).
 */
async function releaseOf(db: D1Database): Promise<{ registry: TableEntry[]; rules: TableRule[] }> {
  const { canonical, derived } = await ownTables(db)
  const rules: TableRule[] = []
  for (const name of canonical) {
    const columns = await rows<{ name: string; pk: number }>(db, `PRAGMA table_info("${name}")`)
    const parents = (await rows<{ table: string }>(db, `PRAGMA foreign_key_list("${name}")`)).map(f => f.table).filter(p => p !== name)
    const now = TABLE_RULES.find(r => r.name === name)
    const fits = now !== undefined && [...now.orderBy, now.createdColumn ?? 'rowid'].every(c => c === 'rowid' || columns.some(k => k.name === c))
    const key = columns.filter(c => c.pk > 0).sort((a, b) => a.pk - b.pk).map(c => c.name)
    rules.push({ ...(fits ? now : { name, orderBy: key, mode: 'snapshot' as const }), after: parents })
  }
  const known = tables.filter(t => t.kind !== 'd1' || canonical.includes(t.name) || derived.includes(t.name))
  const dropped = canonical.filter(name => !known.some(t => t.name === name))
  return { rules, registry: [...known, ...dropped.map((name): TableEntry => ({ kind: 'd1', name, retention: 'config', personKeys: [], export: false }))] }
}

/** Rows every release since the first case has the columns for, in tables a later migration rebuilds, indexes or ages. */
async function fill(db: D1Database): Promise<void> {
  const run = (sql: string, ...args: (string | number)[]) => db.prepare(sql).bind(...args).run()
  await run("INSERT INTO members (id, kind, role, status, name, email_norm, subject, rev, created_at_ms, invited_by) VALUES (?, 'person', 'admin', 'active', 'Ada', 'ada@example.test', 's1', 1, ?, 'm_system')", ADA, B - 9_000)
  await run("INSERT INTO audit_log (at_ms, actor_id, action, target_kind, target_id, args_json, req_id) VALUES (?, 'm_system', 'member.invited', 'member', ?, ?, 'r')", B - 9_000, ADA, JSON.stringify({ memberId: ADA, role: 'admin' }))
  await run("UPDATE routines SET hour = 7, rev = 3, updated_at_ms = ? WHERE id = 'routine-morning-check'", B - 9_000)
  await run("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES ('c_1', ?, 'Linen', ?, ?)", ADA, B - 8_000, B - 8_000)
  await run("INSERT INTO chat_messages (id, chat_id, run_id, turn_id, pos, role, author_id, text, at_ms) VALUES ('t_1.0', 'c_1', 'r', 't', 0, 'user', ?, 'restock the linen', ?)", ADA, B - 8_000)
  await run(`INSERT INTO questions (id, chat_id, turn_id, tool_use_id, asked_of, asked_as, question, options_json, state, created_at_ms, expires_at_ms)
    VALUES ('q_0000000000000000000001', 'c_1', 't', 'tu_1', ?, 'owner', 'Which supplier for the tablecloths?', '["a","b"]', 'open', ?, ?)`, ADA, B - 7_000, B + 7 * DAY)
  await run("INSERT INTO today_aside (item_id, reason, by, at_ms) VALUES ('i_1', 'dismissed', ?, ?)", ADA, B - 6_000)
  await run("INSERT INTO brand_skills (id, name, description, body, created_by, created_at_ms, updated_at_ms) VALUES ('s_1', 'returns', 'How we take returns', 'Ask for the order.', ?, ?, ?)", ADA, B - 6_000, B - 6_000)
  // One web request that turns 30 days old between the backup and the night after it, and one that doesn't.
  for (const atMs of [B - 30 * DAY + 60_000, B - DAY]) await run("INSERT INTO egress_fetches (at_ms, host, verdict, runner, container_gen) VALUES (?, 'example.com', 'allowed', 'r_1', 1)", atMs)
}

/** One night of this release's retention on the live database: it logs every store it ages, even with nothing to remove. */
async function age(): Promise<void> {
  const registry = tables.filter(t => t.kind !== 'do')
  for (let from = 0; from < retentionStores(registry).length;) {
    const pass = await retentionPass({ db: e.DB, bucket: e.FILES, nowMs: Date.now(), requestId: 'req-night', from, registry })
    expect(pass.failed).toEqual([])
    expect(pass.reached).toBeGreaterThan(from)
    from = pass.reached
  }
}

/** The later release's first migration, what it does, and whether every other later one applies without it. */
const CASES: [what: string, next: string, alone: boolean][] = [
  ['dropped tables and columns, and the releases since rebuilt others', '0841_drop_proactive.sql', false],
  ['rebuilt a table', '0911_today_aside_done.sql', false],
  ['added a table retention ages, and a column', '0952_stock_out_days.sql', true],
  ['added a search index', '0953_question_search.sql', true],
  ['added only an index', '0955_tools_pause_index.sql', true],
  ['added a table', '0964_customer_data_reads.sql', true],
  ['added only a column', '0965_routine_description.sql', true],
]

it.each(CASES)('restores a backup from before a release that %s (%s)', async (_what, next, alone) => {
  const old = e.TEST_MIGRATIONS.filter(m => m.name < next)
  expect(migrations).toContain(next)
  await emptyBucket(e.FILES)
  await resetDb(e.DB, old)
  await resetDb(e.RESTORE_DB, old)
  await fill(e.DB)
  const taken = await backup({ db: e.DB, bucket: e.FILES, nowMs: B, ...await releaseOf(e.DB) })
  expect(taken.migrations).toEqual(old.map(m => m.name).sort())

  // The live database goes on: the later migrations, then a night of retention.
  await applyMigrationsInOneBatch(e.DB, e.TEST_MIGRATIONS)
  const live = await contents(e.DB)
  await age()
  const logged = (await listDeletionLog(e.FILES, {})).flatMap(l => l.entry.cutoffs ?? []).map(c => c.store)
  expect(logged).toContain('stock_out_days')
  expect(await rows(e.DB, 'SELECT n FROM egress_fetches')).toHaveLength(1)

  // The import, at the backup's migrations (failure 1).
  const nowMs = Date.now()
  const record = await restore({
    bucket: e.FILES, target: e.RESTORE_DB, live: e.DB, backupId: taken.backupId, at: at(nowMs),
    // Not rewound: their recovery time is past the night's log.
    durableObjects: tables.filter(t => t.kind === 'do').map(t => ({ name: t.name, recoveredAtMs: nowMs + 600_000 })),
  })
  expect(record.status, record.reason).toBe('restored_unreconciled')
  expect(record.d1.tables.map(t => t.name)).toEqual(taken.tables.map(t => t.name))
  expect(record.d1.tables.every(t => t.verified)).toBe(true)
  const deps = { bucket: e.FILES, target: e.RESTORE_DB, restoreId: record.restoreId, at: at(nowMs + 1), migrations }

  // A target that isn't at this release refuses, by name, before any step ran (failure 2).
  if (alone) await applyMigrationsInOneBatch(e.RESTORE_DB, e.TEST_MIGRATIONS.filter(m => m.name !== next))
  const early = await reconcile(deps)
  expect(early).toMatchObject({ refused: alone ? `target_not_migrated: the restored database lacks this release's [${next}]` : expect.stringContaining(`target_not_migrated: the restored database lacks this release's [${next}, `) })
  expect(await e.FILES.head(restoreKey(record.restoreId, 'fts.json'))).toBeNull()
  expect(await confirmRestore({ ...deps, at: at(nowMs + 2, ADA), approvedBy: ADA })).toMatchObject({ refused: 'not_reconciled: audit' })

  // Migrated forward, it's what the same migrations made of the live database (failure 5), and it finishes (3 and 4).
  await applyMigrationsInOneBatch(e.RESTORE_DB, e.TEST_MIGRATIONS)
  expect(await contents(e.RESTORE_DB)).toEqual(live)
  const done = await reconcile({ ...deps, at: at(nowMs + 3) })
  if (!('ok' in done)) throw new Error(done.refused)
  expect(done.ok.reconcile?.replay?.runs.flatMap(r => r.stores)).toContain('stock_out_days')
  expect(await rows(e.RESTORE_DB, 'SELECT n FROM egress_fetches')).toEqual(await rows(e.DB, 'SELECT n FROM egress_fetches'))
  expect(await rows(e.RESTORE_DB, "SELECT rowid FROM questions_fts WHERE questions_fts MATCH 'tablecloth'")).toHaveLength(1)
  const confirmed = await confirmRestore({ ...deps, at: at(nowMs + 4, ADA), approvedBy: ADA })
  if (!('ok' in confirmed)) throw new Error(confirmed.refused)
  expect(confirmed.ok.status).toBe('restored')
  // The record names this release's indexes, not the backup's (failure 4).
  expect(confirmed.ok.d1.derived.map(d => [d.name, d.state])).toEqual((await ownTables(e.RESTORE_DB)).derived.map(name => [name, 'rebuilt']))
  expect(await checkBeforeSwitch({ bucket: e.FILES, restoreId: record.restoreId, live: e.DB })).toEqual({ ok: true })
})
