// 0913_store_check_four_times on top of every earlier migration, on a database of its own. Ways it can fail:
//  1. it does more than move the seeded check: a schema change, another statement or another row;
//  2. the seeded check isn't moved (07:30 every day, 11:30, 14:00 and 18:00 on weekdays, a 2-hour catch-up), keeps its
//     name, or its `rev` moves (a restore treats rev 1 as the migration's own);
//  3. a check an admin changed (any time, other days, other later times, their days, a day of the month, its catch-up)
//     is moved anyway;
//  4. a team routine changes;
//  5. a late 11:30 run can still be decided beside the 14:00 one.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import type { RoutineRow } from '../routines/rows.ts'
import { slotsDue } from '../routines/slots.ts'
import { decideSlots } from '../routines/tick.ts'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const migrations = e.TEST_MIGRATIONS
const db = e.RESTORE_DB
const clean = (q: string) => q.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim()
const m0913 = migrations.find(m => m.name.startsWith('0913_'))
const statements = (m0913?.queries ?? []).map(clean).filter(q => q.length > 0)
const CHECK = 'routine-morning-check'
type Row = Record<string, unknown>
const schema = async () => (await db.prepare(
  "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' ORDER BY type, name",
).all()).results
const routineRows = async () => (await db.prepare('SELECT * FROM routines ORDER BY id').all<Row>()).results
let before: Row[]
let after: Row[]
let schemaBefore: unknown[]
let checkAfter: RoutineRow

beforeAll(async () => {
  await applyD1Migrations(db, migrations.filter(m => m.name < '0913_'))
  await db.batch([
    db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES ('m_0913', 'person', 'member', 'active', 'Invented Person', 0)"),
    db.prepare(`INSERT INTO routines (id, origin, kind, name, instruction, days_mask, hour, minute, more_times, more_days_mask, missed, catch_up_within_min, need, enabled, creator_id, checked_until_ms, created_at_ms, updated_at_ms, rev)
      VALUES ('rt_team', 'team', 'agent', 'Stock check', 'Check the stock.', 127, 6, 0, '13:00,18:00', 31, 'catch_up', 240, 1, 1, 'm_0913', 5, 1, 2, 3)`),
  ])
  before = await routineRows()
  schemaBefore = await schema()
  await applyD1Migrations(db, migrations.filter(m => m.name.startsWith('0913_')))
  after = await routineRows()
  checkAfter = (await db.prepare('SELECT * FROM routines WHERE id = ?').bind(CHECK).first<RoutineRow>())!
})

describe('0913_store_check_four_times', () => {
  it('moves the seeded check and does nothing else (failure 1)', async () => {
    expect(m0913?.name).toBe('0913_store_check_four_times.sql')
    expect(statements.map(q => q.replace(/;$/, ''))).toEqual([
      "UPDATE routines SET hour = 7, minute = 30, more_times = '11:30,14:00,18:00', catch_up_within_min = 120, updated_at_ms = CAST(unixepoch('subsec') * 1000 AS INTEGER) WHERE id = 'routine-morning-check' AND hour = 6 AND minute = 0 AND days_mask = 127 AND more_times = '13:00,18:00' AND more_days_mask = 31 AND month_day IS NULL AND catch_up_within_min = 240",
    ])
    expect(await schema()).toEqual(schemaBefore)
  })

  it('moves the seeded check to four times on weekdays, keeps its name and rev (failure 2)', () => {
    const was = before.find(r => r.id === CHECK)!
    const is = after.find(r => r.id === CHECK)!
    expect(was).toMatchObject({ name: 'Store check', hour: 6, minute: 0, more_times: '13:00,18:00', more_days_mask: 31, catch_up_within_min: 240, rev: 1 })
    expect(is).toEqual({ ...was, hour: 7, minute: 30, more_times: '11:30,14:00,18:00', catch_up_within_min: 120, updated_at_ms: is.updated_at_ms })
    expect(is.updated_at_ms as number).toBeGreaterThan(was.updated_at_ms as number)
    // Friday 2026-06-05 and Saturday 2026-06-06 in New York: four runs, then one, at the zone's own clock.
    const due = slotsDue(checkAfter, 'America/New_York', Date.parse('2026-06-05T04:00:00Z'), Date.parse('2026-06-07T04:00:00Z')).map(s => s.key)
    expect(due).toEqual([
      `${CHECK}|2026-06-05|07:30`, `${CHECK}|2026-06-05|11:30`, `${CHECK}|2026-06-05|14:00`, `${CHECK}|2026-06-05|18:00`, `${CHECK}|2026-06-06|07:30`,
    ])
  })

  it('leaves a check an admin changed as it is (failure 3)', async () => {
    const move = statements[0]!
    const seeded = { hour: 6, minute: 0, days_mask: 127, more_times: '13:00,18:00', more_days_mask: 31, month_day: null, catch_up_within_min: 240 }
    const variants: [string, Row][] = [
      ['another first time', { ...seeded, hour: 7, minute: 30 }],
      ['06:15', { ...seeded, minute: 15 }],
      ['weekdays only', { ...seeded, days_mask: 31 }],
      ['other later times', { ...seeded, more_times: '12:00,18:00' }],
      ['no later times', { ...seeded, more_times: null, more_days_mask: null }],
      ['later times every day', { ...seeded, more_days_mask: 127 }],
      ['a day of the month', { ...seeded, month_day: 1 }],
      ['a longer catch-up', { ...seeded, catch_up_within_min: 360 }],
    ]
    const set = (v: Row) => db.prepare('UPDATE routines SET hour = ?, minute = ?, days_mask = ?, more_times = ?, more_days_mask = ?, month_day = ?, catch_up_within_min = ? WHERE id = ?')
      .bind(v.hour, v.minute, v.days_mask, v.more_times, v.more_days_mask, v.month_day, v.catch_up_within_min, CHECK).run()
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
    const moved = await db.prepare('SELECT hour, minute, more_times, catch_up_within_min, updated_at_ms FROM routines WHERE id = ?').bind(CHECK).first<Row>()
    expect(moved).toMatchObject({ hour: 7, minute: 30, more_times: '11:30,14:00,18:00', catch_up_within_min: 120 })
    expect(moved!.updated_at_ms as number).toBeGreaterThan(1_700_000_000_000)
  })

  it('keeps a team routine on the old store check schedule as it was (failure 4)', () => {
    expect(after.find(r => r.id === 'rt_team')).toEqual(before.find(r => r.id === 'rt_team'))
  })

  it('never decides a late 11:30 run beside the 14:00 one (failure 5)', () => {
    const due = slotsDue(checkAfter, 'UTC', Date.parse('2026-06-05T11:00:00Z'), Date.parse('2026-06-05T14:05:00Z'))
    expect(due.map(s => s.localTime)).toEqual(['11:30', '14:00'])
    // A pass at any instant from the 11:30 run's due time to 18:00 (the tick missed every earlier one): at most one run
    // is claimed, and a claimed run's deadline is before the next run's due time.
    const next: Record<string, number> = { '11:30': Date.parse('2026-06-05T14:00:00Z'), '14:00': Date.parse('2026-06-05T18:00:00Z'), '18:00': Infinity }
    for (let at = Date.parse('2026-06-05T11:30:00Z'); at <= Date.parse('2026-06-05T18:00:00Z'); at += 5 * 60_000) {
      const open = decideSlots(checkAfter, slotsDue(checkAfter, 'UTC', Date.parse('2026-06-05T07:40:00Z'), at), at).filter(d => d.state === 'claimed')
      expect(open.length, new Date(at).toISOString()).toBeLessThanOrEqual(1)
      for (const d of open) expect(d.deadline, new Date(at).toISOString()).toBeLessThan(next[d.slot.localTime]!)
    }
    // The old 4-hour catch-up, at 14:05 with the 11:30 run never decided: the late 11:30 run and the 14:00 one, side by side.
    const claimedAt1405 = (catchUp: number) => decideSlots({ ...checkAfter, catch_up_within_min: catchUp }, due, Date.parse('2026-06-05T14:05:00Z'))
      .filter(d => d.state === 'claimed').map(d => d.slot.localTime)
    expect(claimedAt1405(240)).toEqual(['11:30', '14:00'])
    expect(claimedAt1405(120)).toEqual(['14:00'])
  })
})
