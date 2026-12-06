// Two server test files (isolation-a.test.ts, isolation-b.test.ts) write the same rows under the same names: the same
// settings key in D1. Storage is per test file (the vitest plugin's isolation),
// so each must find nothing there before it writes, whichever file runs first, or both at once (CH-45: the one-batch
// migrations must not share a database between files). Each file runs this once.
import { env } from 'cloudflare:workers'
import { expect } from 'vitest'

const OWNER = 'isolation-probe'
const KEY = 'same-name-in-both-files'

export async function probeIsolation(file: string): Promise<void> {
  const db = (env as Env).DB
  const read = () => db.prepare('SELECT value_json FROM settings WHERE owner = ? AND key = ?').bind(OWNER, KEY).all<{ value_json: string }>()
  expect((await read()).results, `${file}: another file's settings row leaked in`).toEqual([])
  const ledger = await db.prepare('SELECT COUNT(*) AS n FROM d1_migrations').first<{ n: number }>()
  expect(ledger?.n, `${file}: the d1_migrations ledger isn't this file's own (once per migration)`).toBe((env as Env & { TEST_MIGRATIONS: unknown[] }).TEST_MIGRATIONS.length)
  await db.prepare('INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES (?, ?, ?, 1, 0, ?, ?)')
    .bind(OWNER, KEY, JSON.stringify(file), file, file).run()
  expect((await read()).results).toEqual([{ value_json: JSON.stringify(file) }])
}
