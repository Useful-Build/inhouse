// A fresh schema for a test that ran on the shared databases, for the backup and restore suites.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { emptyBucket } from '../../ops/backup/reconcile/test-support.ts'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }

/** Drops every table, view and trigger of `db` and applies the migrations again: every one, or only those given. */
export async function resetDb(db: D1Database, migrations: D1Migration[] = e.TEST_MIGRATIONS): Promise<void> {
  const rows = (await db.prepare(
    "SELECT name, type FROM sqlite_master WHERE type IN ('trigger', 'view', 'table') AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'd1_%' AND name NOT LIKE '_cf_%'",
  ).all<{ name: string; type: string }>()).results
  const triggersAndViews = rows.filter(r => r.type === 'trigger' || r.type === 'view')
  const fts = rows.filter(r => r.type === 'table' && /_fts$/.test(r.name))
  const regular = rows.filter(r => r.type === 'table' && !/_fts/.test(r.name)).map(r => r.name)
  // Drop child tables before parents so foreign keys stay satisfied without disabling them inside a transaction.
  const parents = new Map<string, Set<string>>()
  for (const name of regular) {
    const fks = (await db.prepare(`PRAGMA foreign_key_list("${name}")`).all<{ table: string }>()).results
    parents.set(name, new Set(fks.map(f => f.table).filter(p => p !== name)))
  }
  const dropOrder: string[] = []
  const dropped = new Set<string>()
  const referencedBy = (parent: string) => regular.some(c => !dropped.has(c) && (parents.get(c)?.has(parent) ?? false))
  while (dropOrder.length < regular.length) {
    const leaf = regular.find(t => !dropped.has(t) && !referencedBy(t))
    if (!leaf) throw new Error('resetDb: cyclic foreign keys')
    dropOrder.push(leaf)
    dropped.add(leaf)
  }
  const stmts: string[] = []
  for (const r of triggersAndViews) stmts.push(`DROP ${r.type.toUpperCase()} IF EXISTS "${r.name}";`)
  // Virtual tables drop their own shadow tables; drop them before regular tables.
  for (const r of fts) stmts.push(`DROP TABLE IF EXISTS "${r.name}";`)
  for (const name of dropOrder) stmts.push(`DROP TABLE IF EXISTS "${name}";`)
  if (await db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'd1_migrations'").first() !== null) {
    stmts.push('DELETE FROM d1_migrations;')
  }
  if (stmts.length > 0) await db.exec(stmts.join('\n'))
  await applyD1Migrations(db, migrations)
}

/** Both databases on a fresh schema, and an empty bucket. */
export async function resetAll(): Promise<void> {
  await resetDb(e.DB)
  await resetDb(e.RESTORE_DB)
  await emptyBucket(e.FILES)
}
