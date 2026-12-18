// 0915_routine_run_report on top of every earlier migration, on a database of its own. Ways it can fail:
//  1. it does more than add the one column to `routine_slots`: another table, index or trigger changes;
//  2. a slot from before reads differently: a column it had changes, or the new one isn't NULL.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const migrations = e.TEST_MIGRATIONS
const db = e.RESTORE_DB
const clean = (q: string) => q.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim()
const m0915 = migrations.find(m => m.name.startsWith('0915_'))
const statements = (m0915?.queries ?? []).map(clean).filter(q => q.length > 0)
type Row = Record<string, unknown>
const schema = async () => (await db.prepare(
  "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' AND name <> 'routine_slots' ORDER BY type, name",
).all()).results
const KEY = 'routine-morning-check|2026-06-01|07:30'
let before: Row
let after: Row
let schemaBefore: unknown[]

beforeAll(async () => {
  await applyD1Migrations(db, migrations.filter(m => m.name < '0915_'))
  await db.prepare(`INSERT INTO routine_slots (slot_key, routine_id, kind, local_date, local_time, tz, due_at_ms, deadline_ms, state, chat_id, client_key, prompt_text, submit_json, routine_rev, creator_id, claimed_at_ms, result_text)
    VALUES ('${KEY}', 'routine-morning-check', 'scheduled', '2026-06-01', '07:30', 'UTC', 1, 2, 'ended', 'rc_0915', 'rs_0915', 'p', '{}', 1, 'm_system', 1, 'found 2 things')`).run()
  before = (await db.prepare('SELECT * FROM routine_slots').first<Row>())!
  schemaBefore = await schema()
  await applyD1Migrations(db, migrations.filter(m => m.name.startsWith('0915_')))
  after = (await db.prepare('SELECT * FROM routine_slots').first<Row>())!
})

describe('0915_routine_run_report', () => {
  it('adds the one column to routine_slots and nothing else (failure 1)', async () => {
    expect(m0915?.name).toBe('0915_routine_run_report.sql')
    expect(statements.map(q => q.replace(/;$/, ''))).toEqual(['ALTER TABLE routine_slots ADD COLUMN report_text TEXT'])
    expect(await schema()).toEqual(schemaBefore)
  })

  it('reads an older slot as before, its report empty (failure 2)', () => {
    expect(after).toEqual({ ...before, report_text: null })
  })
})
