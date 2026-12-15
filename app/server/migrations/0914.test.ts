// 0914_routine_run_meta on top of every earlier migration, on a database of its own. Ways it can fail:
//  1. it does more than add the six columns to `routine_slots`: another table, index or trigger changes;
//  2. a slot from before reads differently: a column it had changes, or a new one isn't NULL (`quiet` 0);
//  3. a column takes a value the end never writes (a negative duration, a `quiet` other than 0 or 1).
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const migrations = e.TEST_MIGRATIONS
const db = e.RESTORE_DB
const clean = (q: string) => q.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim()
const m0914 = migrations.find(m => m.name.startsWith('0914_'))
const statements = (m0914?.queries ?? []).map(clean).filter(q => q.length > 0)
type Row = Record<string, unknown>
const schema = async () => (await db.prepare(
  "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' AND name <> 'routine_slots' ORDER BY type, name",
).all()).results
const KEY = 'routine-morning-check|2026-06-01|07:30'
let before: Row
let after: Row
let schemaBefore: unknown[]

beforeAll(async () => {
  await applyD1Migrations(db, migrations.filter(m => m.name < '0914_'))
  await db.prepare(`INSERT INTO routine_slots (slot_key, routine_id, kind, local_date, local_time, tz, due_at_ms, deadline_ms, state, chat_id, client_key, prompt_text, submit_json, routine_rev, creator_id, claimed_at_ms, result_text)
    VALUES ('${KEY}', 'routine-morning-check', 'scheduled', '2026-06-01', '07:30', 'UTC', 1, 2, 'ended', 'rc_0914', 'rs_0914', 'p', '{}', 1, 'm_system', 1, 'Found 2 things')`).run()
  before = (await db.prepare('SELECT * FROM routine_slots').first<Row>())!
  schemaBefore = await schema()
  await applyD1Migrations(db, migrations.filter(m => m.name.startsWith('0914_')))
  after = (await db.prepare('SELECT * FROM routine_slots').first<Row>())!
})

describe('0914_routine_run_meta', () => {
  it('adds the six columns to routine_slots and nothing else (failure 1)', async () => {
    expect(m0914?.name).toBe('0914_routine_run_meta.sql')
    expect(statements.map(q => q.replace(/;$/, ''))).toEqual([
      'ALTER TABLE routine_slots ADD COLUMN duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0)',
      'ALTER TABLE routine_slots ADD COLUMN failed_step TEXT',
      'ALTER TABLE routine_slots ADD COLUMN read_areas_json TEXT',
      'ALTER TABLE routine_slots ADD COLUMN skipped_tools_json TEXT',
      'ALTER TABLE routine_slots ADD COLUMN summary_text TEXT',
      'ALTER TABLE routine_slots ADD COLUMN quiet INTEGER NOT NULL DEFAULT 0 CHECK (quiet IN (0, 1))',
    ])
    expect(await schema()).toEqual(schemaBefore)
  })

  it('reads an older slot as before, its new columns empty (failure 2)', () => {
    expect(after).toEqual({ ...before, duration_ms: null, failed_step: null, read_areas_json: null, skipped_tools_json: null, summary_text: null, quiet: 0 })
  })

  it('refuses a value the end never writes (failure 3)', async () => {
    const set = (col: string, v: unknown) => db.prepare(`UPDATE routine_slots SET ${col} = ? WHERE slot_key = ?`).bind(v, KEY).run()
    for (const [col, bad] of [['duration_ms', -1], ['quiet', 2], ['quiet', -1]] as const) await expect(set(col, bad), `${col} ${bad}`).rejects.toThrow(/CHECK/)
    await expect(set('quiet', null)).rejects.toThrow(/NOT NULL/)
    for (const [col, good] of [['duration_ms', 0], ['duration_ms', 90_000], ['quiet', 1], ['quiet', 0], ['duration_ms', null]] as const) await set(col, good)
  })
})
