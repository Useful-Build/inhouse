// The one-batch migrations (CH-45, server/testing/migrations-batch.ts) against the plugin's step-by-step replay. This
// file's DB was migrated by the setup file (apply-migrations.ts, the one batch); RESTORE_DB starts empty here and gets
// the plugin's applyD1Migrations, one batch per migration. Ways it could go wrong, written down first:
//  1. a table, index, trigger or view differs (a statement dropped, reordered past one it depends on, or run twice);
//  2. the d1_migrations ledger differs: a row missing, the order or ids changed (the backup reads them,
//     ops/backup/backup.ts), or the ledger's own table definition changed;
//  3. a row a migration seeds differs, or an AUTOINCREMENT counter (sqlite_sequence);
//  4. a second run applies something again instead of skipping what the ledger lists;
//  5. the comparison itself is blind (it would pass two different databases).
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { applyMigrationsInOneBatch } from './migrations-batch.ts'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }

// A few migrations seed rows stamped with the time they ran (the system routines' created_at_ms, for one): two
// databases migrated a second apart differ there and nowhere else, so a value read from the clock during this file reads
// as <clock>. Anything else that differs is a real difference.
const T0 = Date.now()
const clockless = (row: Record<string, unknown>) =>
  JSON.stringify(row, (_k, v: unknown) => (typeof v === 'number' && v >= T0 - 3_600_000 && v <= Date.now() + 3_600_000 ? '<clock>' : v))

interface Snapshot { schema: unknown[]; ledger: unknown[]; rows: Record<string, unknown[]> }

/** Everything the migrations made: every schema object's SQL, the ledger (without its clock), every table's rows. */
async function snapshot(db: D1Database): Promise<Snapshot> {
  // D1's own tables (_cf_*) are the runtime's, not the migrations'. substr, not LIKE: in LIKE `_` matches any character.
  const schema = (await db.prepare(`SELECT type, name, tbl_name, sql FROM sqlite_master WHERE substr(name, 1, 4) != '_cf_' ORDER BY type, name`).all()).results
  const ledger = (await db.prepare('SELECT id, name FROM d1_migrations ORDER BY id').all()).results
  const rows: Record<string, unknown[]> = {}
  for (const t of schema.filter(s => s.type === 'table' && s.name !== 'd1_migrations')) {
    const name = String(t.name)
    // Sorted here: some tables are WITHOUT ROWID, and a set of rows has no order of its own.
    rows[name] = (await db.prepare(`SELECT * FROM "${name.replace(/"/g, '""')}"`).all<Record<string, unknown>>()).results.map(clockless).sort()
  }
  return { schema, ledger, rows }
}

// RESTORE_DB is empty before the first test (storage is per file), so the replay happens once, in order, below.
describe('the server tests\' migrations in one batch', () => {
  it('one batch (the setup file, on DB) equals the plugin\'s replay (on RESTORE_DB)', async () => {
    expect(e.TEST_MIGRATIONS.length).toBeGreaterThan(50)
    const empty = await e.RESTORE_DB.prepare(`SELECT name FROM sqlite_master WHERE substr(name, 1, 4) != '_cf_'`).all()
    expect(empty.results).toEqual([])
    await applyD1Migrations(e.RESTORE_DB, e.TEST_MIGRATIONS)
    const batched = await snapshot(e.DB)
    const replayed = await snapshot(e.RESTORE_DB)
    expect(batched.ledger).toEqual(e.TEST_MIGRATIONS.map((m, i) => ({ id: i + 1, name: m.name })))
    expect(batched.schema.length).toBeGreaterThan(e.TEST_MIGRATIONS.length)
    expect(batched).toEqual(replayed)
  }, 60_000)

  it('a second run applies nothing, as the plugin\'s does', async () => {
    const before = await snapshot(e.DB)
    expect(await applyMigrationsInOneBatch(e.DB, e.TEST_MIGRATIONS)).toBe(0)
    expect(await snapshot(e.DB)).toEqual(before)
  })

  it('a migration the ledger lacks is applied, after the listed ones, with the next id', async () => {
    const extra: D1Migration = { name: '9999_batch_probe.sql', queries: ['CREATE TABLE batch_probe (k TEXT PRIMARY KEY)', "INSERT INTO batch_probe (k) VALUES ('seeded')"] }
    expect(await applyMigrationsInOneBatch(e.RESTORE_DB, [...e.TEST_MIGRATIONS, extra])).toBe(1)
    const after = await snapshot(e.RESTORE_DB)
    expect(after.ledger.at(-1)).toEqual({ id: e.TEST_MIGRATIONS.length + 1, name: extra.name })
    expect(after.rows.batch_probe).toEqual([JSON.stringify({ k: 'seeded' })])
  })

  it('sees a difference: RESTORE_DB now has one more table and ledger row than DB', async () => {
    expect(await snapshot(e.RESTORE_DB)).not.toEqual(await snapshot(e.DB))
  })

  it('a failing statement applies none of the batch', async () => {
    const before = await snapshot(e.DB)
    const broken: D1Migration[] = [
      { name: '9998_ok.sql', queries: ['CREATE TABLE batch_ok (k TEXT)'] },
      { name: '9999_broken.sql', queries: ['CREATE TABLE batch_broken (k TEXT', 'SELECT 1'] },
    ]
    // The error names the range that was pending (none of it applied), and keeps D1's own error as its cause.
    await expect(applyMigrationsInOneBatch(e.DB, [...e.TEST_MIGRATIONS, ...broken])).rejects.toThrow(/^applying 2 migration\(s\) in one batch \(9998_ok\.sql to 9999_broken\.sql\) failed, none applied: /)
    expect(await snapshot(e.DB)).toEqual(before)
  })
})
