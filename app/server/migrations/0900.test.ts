// 0900_store_check_times (Today build 2, PR 1) on top of every earlier migration, on a database of its own. Ways it can fail:
//  1. it does more than add the two nullable columns and move the seeded check: another table, statement or row;
//  2. the seeded check isn't moved (13:00 and 18:00 on weekdays, a 4-hour catch-up, "Store check"), or its `rev` moves
//     (a restore treats rev 1 as the migration's own row);
//  3. a check an admin changed (another time, other days, more times, a day of the month) is moved anyway;
//  4. a team routine changes, or its slots read differently (its `more_days_mask` must be NULL);
//  5. the column takes a mask the code never writes (0, 128), or an item's `first_slot_key` isn't NULL on old rows.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import type { RoutineRow } from '../routines/rows.ts'
import { slotsDue } from '../routines/slots.ts'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const migrations = e.TEST_MIGRATIONS
const db = e.RESTORE_DB
const clean = (q: string) => q.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim()
const m0900 = migrations.find(m => m.name.startsWith('0900_'))
const statements = (m0900?.queries ?? []).map(clean).filter(q => q.length > 0)
const CHECK = 'routine-morning-check'
type Row = Record<string, unknown>
const OLD = 'id, origin, kind, name, instruction, prompt_ref, days_mask, hour, minute, more_times, month_day, missed, catch_up_within_min, need, enabled, deleted_at_ms, creator_id, checked_until_ms, last_slot_key, created_at_ms, rev'
const schema = async () => (await db.prepare(
  "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' AND name NOT IN ('routines', 'today_items') ORDER BY type, name",
).all()).results
let before: Row[]
let after: Row[]
let schemaBefore: unknown[]
let checkAfter: RoutineRow
let itemAfter: Row

beforeAll(async () => {
  await applyD1Migrations(db, migrations.filter(m => m.name < '0900_'))
  await db.batch([
    db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES ('m_0900', 'person', 'member', 'active', 'Invented Person', 0)"),
    db.prepare(`INSERT INTO routines (id, origin, kind, name, instruction, days_mask, hour, minute, more_times, missed, catch_up_within_min, need, enabled, creator_id, checked_until_ms, created_at_ms, updated_at_ms, rev)
      VALUES ('rt_team', 'team', 'agent', 'Stock check', 'Check the stock.', 31, 9, 0, '15:00', 'skip', 360, 1, 1, 'm_0900', 5, 1, 2, 3)`),
    db.prepare(`INSERT INTO routine_slots (slot_key, routine_id, kind, local_date, local_time, tz, due_at_ms, deadline_ms, state, chat_id, client_key, prompt_text, submit_json, routine_rev, creator_id, claimed_at_ms)
      VALUES ('${CHECK}|2026-06-01|06:00', '${CHECK}', 'scheduled', '2026-06-01', '06:00', 'UTC', 1, 2, 'ended', 'rc_0900', 'rs_0900', 'p', '{}', 1, 'm_system', 1)`),
    db.prepare(`INSERT INTO today_items (id, key, local_date, slot_key, claimed_at_ms, run_id, item_json, created_at_ms) VALUES ('p_0900', 'low-stock-mc-low', '2026-06-01', '${CHECK}|2026-06-01|06:00', 1, 'r', '{}', 7)`),
  ])
  before = (await db.prepare(`SELECT ${OLD}, updated_at_ms FROM routines ORDER BY id`).all<Row>()).results
  schemaBefore = await schema()
  await applyD1Migrations(db, migrations.filter(m => m.name.startsWith('0900_')))
  after = (await db.prepare(`SELECT ${OLD}, updated_at_ms FROM routines ORDER BY id`).all<Row>()).results
  checkAfter = (await db.prepare('SELECT * FROM routines WHERE id = ?').bind(CHECK).first<RoutineRow>())!
  itemAfter = (await db.prepare('SELECT * FROM today_items').first<Row>())!
})

describe('0900_store_check_times', () => {
  it('adds the two columns and moves the seeded check, nothing else (failure 1)', async () => {
    expect(m0900?.name).toBe('0900_store_check_times.sql')
    expect(statements.map(q => q.replace(/;$/, ''))).toEqual([
      'ALTER TABLE routines ADD COLUMN more_days_mask INTEGER CHECK (more_days_mask IS NULL OR more_days_mask BETWEEN 1 AND 127)',
      "UPDATE routines SET more_times = '13:00,18:00', more_days_mask = 31, catch_up_within_min = 240, name = 'Store check', updated_at_ms = CAST(unixepoch('subsec') * 1000 AS INTEGER) WHERE id = 'routine-morning-check' AND more_times IS NULL AND month_day IS NULL AND hour = 6 AND minute = 0 AND days_mask = 127",
      'ALTER TABLE today_items ADD COLUMN first_slot_key TEXT',
    ])
    expect(await schema()).toEqual(schemaBefore)
  })

  it('moves the seeded check to three times on weekdays, keeps its rev (failure 2)', () => {
    const was = before.find(r => r.id === CHECK)!
    const is = after.find(r => r.id === CHECK)!
    expect(was).toMatchObject({ name: 'Morning check', more_times: null, catch_up_within_min: 360, rev: 1 })
    expect(is).toEqual({ ...was, name: 'Store check', more_times: '13:00,18:00', catch_up_within_min: 240, updated_at_ms: is.updated_at_ms })
    expect(is.updated_at_ms as number).toBeGreaterThan(was.updated_at_ms as number)
    expect(checkAfter.more_days_mask).toBe(31)
    // Friday 2026-06-05 and Saturday 2026-06-06 in UTC: three runs, then one.
    const due = slotsDue(checkAfter, 'UTC', Date.parse('2026-06-05T00:00:00Z'), Date.parse('2026-06-07T00:00:00Z')).map(s => s.key)
    expect(due).toEqual([`${CHECK}|2026-06-05|06:00`, `${CHECK}|2026-06-05|13:00`, `${CHECK}|2026-06-05|18:00`, `${CHECK}|2026-06-06|06:00`])
  })

  it('leaves a check an admin changed as it is (failure 3)', async () => {
    const move = statements[1]
    const seeded = { hour: 6, minute: 0, days_mask: 127, more_times: null, month_day: null }
    const variants: [string, Row][] = [
      ['more times already', { ...seeded, more_times: '20:00' }],
      ['a day of the month', { ...seeded, month_day: 1 }],
      ['an afternoon time', { ...seeded, hour: 12 }],
      ['moved to 07:30', { ...seeded, hour: 7, minute: 30 }],
      ['06:15', { ...seeded, minute: 15 }],
      ['weekdays only', { ...seeded, days_mask: 31 }],
    ]
    const set = (v: Row) => db.prepare('UPDATE routines SET hour = ?, minute = ?, days_mask = ?, more_times = ?, month_day = ?, more_days_mask = NULL, name = ?, catch_up_within_min = 360 WHERE id = ?')
      .bind(v.hour, v.minute, v.days_mask, v.more_times, v.month_day, 'Morning check', CHECK).run()
    for (const [name, v] of variants) {
      await set(v)
      const was = await db.prepare('SELECT * FROM routines WHERE id = ?').bind(CHECK).first<Row>()
      await db.prepare(move).run()
      expect(await db.prepare('SELECT * FROM routines WHERE id = ?').bind(CHECK).first<Row>(), name).toEqual(was)
    }
    // The seeded schedule itself still moves, and its change time moves with it.
    await set(seeded)
    await db.prepare('UPDATE routines SET updated_at_ms = 1 WHERE id = ?').bind(CHECK).run()
    await db.prepare(move).run()
    const moved = await db.prepare('SELECT more_times, more_days_mask, updated_at_ms FROM routines WHERE id = ?').bind(CHECK).first<Row>()
    expect(moved).toMatchObject({ more_times: '13:00,18:00', more_days_mask: 31 })
    expect(moved!.updated_at_ms as number).toBeGreaterThan(1_700_000_000_000)
  })

  it('keeps a team routine as it was, its later times on every day (failure 4)', async () => {
    expect(after.find(r => r.id === 'rt_team')).toEqual(before.find(r => r.id === 'rt_team'))
    const team = (await db.prepare("SELECT * FROM routines WHERE id = 'rt_team'").first<RoutineRow>())!
    expect(team.more_days_mask).toBeNull()
    const due = slotsDue(team, 'UTC', Date.parse('2026-06-05T00:00:00Z'), Date.parse('2026-06-06T00:00:00Z')).map(s => s.localTime)
    expect(due).toEqual(['09:00', '15:00'])
  })

  it('refuses a mask the code never writes; an old item has no first slot (failure 5)', async () => {
    for (const bad of [0, 128, -1]) {
      await expect(db.prepare("UPDATE routines SET more_days_mask = ? WHERE id = 'rt_team'").bind(bad).run(), String(bad)).rejects.toThrow(/CHECK/)
    }
    for (const good of [1, 31, 127]) await db.prepare("UPDATE routines SET more_days_mask = ? WHERE id = 'rt_team'").bind(good).run()
    expect(itemAfter).toMatchObject({ id: 'p_0900', key: 'low-stock-mc-low', first_slot_key: null })
  })
})
