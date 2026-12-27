// The migrations as applied (server/testing/apply-migrations.ts runs every file in server/migrations/). Ways it can
// fail, written down first:
//  1. the health route's list of shipped migrations misses a file (its migration signal would pass with one unapplied);
//  2. the audit log can be edited or shortened: an UPDATE or a DELETE, from a handler or a migration-shaped statement;
//  3. the service rows are missing or have no fixed ids;
//  4. the members table takes a row the design forbids (a person with no role, a service row with no name, two open
//     rows for one email).
import { env } from 'cloudflare:workers'
import type { D1Migration } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import { SHIPPED_MIGRATIONS } from '../ops/signals/core.ts'

const db = env.DB
const migrations = (env as unknown as { TEST_MIGRATIONS: D1Migration[] }).TEST_MIGRATIONS

describe('the shipped migrations (failure 1)', () => {
  it('are every file the test pool applies (read by @cloudflare/vitest-plugin, not by the signal)', async () => {
    const names = migrations.map(m => m.name.replace(/\.sql$/, '')).sort()
    expect(names).toEqual(expect.arrayContaining(['0001_members', '0002_settings', '0003_support_grants', '0004_audit_log', '0005_service_rows']))
    expect(SHIPPED_MIGRATIONS).toEqual(names)
  })
})

describe('the audit log is append-only (failure 2)', () => {
  const line = () => db.prepare("INSERT INTO audit_log (at_ms, actor_id, action, args_json, req_id) VALUES (1, 'm_system', 'grant.expired', '{}', 'r')").run()

  it('refuses UPDATE and DELETE, the row stays as written', async () => {
    const { meta } = await line()
    const id = meta.last_row_id
    await expect(db.prepare("UPDATE audit_log SET action = 'x' WHERE id = ?").bind(id).run()).rejects.toThrow(/append-only/)
    await expect(db.prepare('DELETE FROM audit_log WHERE id = ?').bind(id).run()).rejects.toThrow(/append-only/)
    expect(await db.prepare('SELECT action FROM audit_log WHERE id = ?').bind(id).first('action')).toBe('grant.expired')
  })

  it('refuses an insert onto an existing id (REPLACE INTO, INSERT OR REPLACE); a new line still goes in', async () => {
    const { meta } = await line()
    const id = meta.last_row_id
    for (const verb of ['REPLACE INTO', 'INSERT OR REPLACE INTO']) {
      await expect(db.prepare(`${verb} audit_log (id, at_ms, actor_id, action, args_json, req_id) VALUES (?, 2, 'm_system', 'x', '{}', 'r2')`).bind(id).run()).rejects.toThrow(/append-only/)
    }
    await expect(db.prepare("INSERT INTO audit_log (id, at_ms, actor_id, action, args_json, req_id) VALUES (?, 2, 'm_system', 'x', '{}', 'r2') ON CONFLICT(id) DO UPDATE SET action = excluded.action").bind(id).run()).rejects.toThrow(/append-only/)
    expect(await db.prepare('SELECT action FROM audit_log WHERE id = ?').bind(id).first('action')).toBe('grant.expired')
    const next = await line()
    expect(next.meta.last_row_id).toBeGreaterThan(id)
    expect((await db.prepare('INSERT INTO audit_log (id, at_ms, actor_id, action, req_id) VALUES (?, 1, ?, ?, ?)').bind(next.meta.last_row_id + 10, 'm_system', 'grant.expired', 'r').run()).meta.changes).toBe(1)
  })
})
