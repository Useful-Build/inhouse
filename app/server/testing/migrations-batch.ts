// The server tests' migrations in one D1 batch (codebase health round, CH-45). @cloudflare/vitest-plugin's
// applyD1Migrations sends one batch per migration (55 and more round trips into the D1 Durable Object for every server
// test file); this sends every migration's statements, each followed by its d1_migrations row, in one batch. The result is
// the plugin's: the same d1_migrations table and schema, the same rows in the same order (ids 1 to n), a migration already
// listed there skipped. A D1 batch is one transaction, so a failing statement applies nothing and the error names it.
// server/testing/migrations-batch.test.ts compares it with the plugin's step-by-step replay. The test build, the deploys
// and the backup's migration-order tests still apply migrations one by one.
import type { D1Migration } from 'cloudflare:test'

export async function applyMigrationsInOneBatch(db: D1Database, migrations: D1Migration[], table = 'd1_migrations'): Promise<number> {
  // The plugin's ledger table, column for column (dist/worker/lib/cloudflare/test-internal.mjs, applyD1Migrations).
  const id = `"${table.replace(/"/g, '""')}"`
  await db.prepare(`CREATE TABLE IF NOT EXISTS ${id} (
		id         INTEGER PRIMARY KEY AUTOINCREMENT,
		name       TEXT UNIQUE,
		applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
	);`).run()
  const applied = new Set((await db.prepare(`SELECT name FROM ${id};`).all<{ name: string }>()).results.map(r => r.name))
  const insert = db.prepare(`INSERT INTO ${id} (name) VALUES (?);`)
  const todo = migrations.filter(m => !applied.has(m.name))
  const statements = todo.flatMap(m => [...m.queries.map(q => db.prepare(q)), insert.bind(m.name)])
  if (!statements.length) return 0
  try {
    await db.batch(statements)
  } catch (e) {
    // One transaction: nothing of this range was applied. Name it, so a broken migration isn't a bare D1 error.
    const range = todo.length === 1 ? todo[0]!.name : `${todo[0]!.name} to ${todo.at(-1)!.name}`
    throw new Error(`applying ${todo.length} migration(s) in one batch (${range}) failed, none applied: ${e instanceof Error ? e.message : String(e)}`, { cause: e })
  }
  return todo.length
}
