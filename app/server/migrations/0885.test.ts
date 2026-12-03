// 0885_routine_schedules (Stage 2 S-44) on top of every earlier migration. Ways it can fail:
//  1. it does more than add the two nullable columns: another statement, a rewritten row, or a write elsewhere;
//  2. a routine made before it changes (any column), or its schedule reads differently afterwards: the rows read after the
//     migration go through the new slot math and through the pre-S-44 copy (slots-before-s44.ts) and must give the same slots;
//  3. a column keeps a value the code never writes (a day of the month of 0, 29 or -2, a time list that isn't `HH:MM` joined
//     by commas, more than 6 times), or an insert that leaves them out isn't NULL.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import type { RoutineRow } from '../routines/rows.ts'
import { oldSlotsDue } from '../routines/slots-before-s44.ts'
import { nextSlot, slotsDue } from '../routines/slots.ts'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const migrations = e.TEST_MIGRATIONS
/** A statement without its comment lines, on one line. */
const clean = (q: string) => q.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim()
const m0885 = migrations.find(m => m.name.startsWith('0885_'))
const statements = (m0885?.queries ?? []).map(clean).filter(q => q.length > 0)
const db = e.RESTORE_DB

const OLD_COLUMNS = 'id, origin, kind, name, instruction, prompt_ref, days_mask, hour, minute, missed, catch_up_within_min, need, enabled, deleted_at_ms, creator_id, source_chat_id, checked_until_ms, last_slot_key, created_at_ms, updated_at_ms, rev, req_id'
type Row = Record<string, unknown>
let before: Row[]
let after: Row[]
let wholeAfter: RoutineRow[]

const insert = (id: string, mask: number, hour: number, minute: number, extra: { deleted?: number; enabled?: number } = {}) =>
  db.prepare(`INSERT INTO routines (${OLD_COLUMNS}) VALUES (?, 'team', 'agent', ?, 'Check the stock.', NULL, ?, ?, ?, 'skip', 360, 1, ?, ?, 'm_0885', NULL, 5, NULL, 1, 2, 3, 'req#1')`)
    .bind(id, `Routine ${id}`, mask, hour, minute, extra.enabled ?? 1, extra.deleted ?? null)

beforeAll(async () => {
  // On a database of its own: every migration before 0885 (it holds the Morning check's system routine), routines as
  // they were made, then 0885 (nothing later).
  await applyD1Migrations(db, migrations.filter(m => m.name < '0885_'))
  await db.batch([
    db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES ('m_0885', 'person', 'member', 'active', 'Invented Person', 0)"),
    insert('rt_daily', 127, 6, 0),
    insert('rt_weekdays', 31, 23, 59),
    insert('rt_mon_thu', 1 | 8, 0, 0),
    insert('rt_sunday', 64, 12, 30, { enabled: 0 }),
    insert('rt_deleted', 31, 6, 15, { deleted: 9 }),
  ])
  before = (await db.prepare(`SELECT ${OLD_COLUMNS} FROM routines ORDER BY id`).all<Row>()).results
  await applyD1Migrations(db, migrations.filter(m => m.name.startsWith('0885_')))
  after = (await db.prepare(`SELECT ${OLD_COLUMNS} FROM routines ORDER BY id`).all<Row>()).results
  wholeAfter = (await db.prepare('SELECT * FROM routines ORDER BY id').all<RoutineRow>()).results
})

describe('0885_routine_schedules', () => {
  it('adds the two nullable columns, nothing else (failure 1)', () => {
    expect(m0885?.name).toBe('0885_routine_schedules.sql')
    expect(statements.map(q => q.replace(/;$/, ''))).toEqual([
      "ALTER TABLE routines ADD COLUMN more_times TEXT CHECK (more_times IS NULL OR (length(more_times) IN (5, 11, 17, 23, 29) AND more_times NOT GLOB '*[^0-9:,]*'))",
      'ALTER TABLE routines ADD COLUMN month_day INTEGER CHECK (month_day IS NULL OR month_day BETWEEN 1 AND 28 OR month_day = -1)',
    ])
  })

  it('keeps every routine made before it as it was, both new columns NULL (failure 2)', () => {
    expect(before).toHaveLength(6) // five above and the Morning check
    expect(after).toEqual(before)
    expect(wholeAfter.map(r => [r.id, r.more_times, r.month_day])).toEqual(before.map(r => [r.id, null, null]))
  })

  it('every routine made before reads as it did: the same slots through the new math and the pre-S-44 copy (failure 2)', () => {
    const zones = ['America/New_York', 'Asia/Kolkata', 'Pacific/Auckland']
    const windows: [string, string][] = [['2026-01-01T00:00:00Z', '2026-02-15T00:00:00Z'], ['2026-03-05T00:00:00Z', '2026-03-12T00:00:00Z'], ['2026-10-28T00:00:00Z', '2026-11-04T00:00:00Z']]
    let checked = 0
    for (const r of wholeAfter) {
      for (const zone of zones) {
        for (const [a, b] of windows) {
          const from = Date.parse(a)
          const to = Date.parse(b)
          const got = slotsDue(r, zone, from, to)
          expect(got, `${r.id} ${zone} ${a}`).toEqual(oldSlotsDue(r, zone, from, to))
          expect(got.length).toBeGreaterThan(0)
          expect(nextSlot(r, zone, from, 8 * 86_400_000), `${r.id} ${zone} next`).toEqual(got[0] ?? null)
          checked++
        }
      }
    }
    expect(checked).toBe(6 * 3 * 3)
  })

  it('an insert that leaves the columns out is NULL; the checks keep only what the code writes (failure 3)', async () => {
    await insert('rt_new', 127, 7, 0).run()
    expect(await db.prepare("SELECT more_times, month_day FROM routines WHERE id = 'rt_new'").first()).toEqual({ more_times: null, month_day: null })
    const set = (col: string, v: string | number | null) => db.prepare(`UPDATE routines SET ${col} = ? WHERE id = 'rt_new'`).bind(v).run()
    for (const ok of ['09:00', '09:00,13:30', '08:00,10:00,12:00,14:00,16:00', null]) await set('more_times', ok)
    for (const bad of ['', '9:00', '09:00,', '09:00;13:30', '09:00,13:30,', '8:00,10:00', 'ab:cd', '09:00 ', '09:00,10:00,11:00,12:00,13:00,14:00']) {
      await expect(set('more_times', bad), `more_times ${JSON.stringify(bad)}`).rejects.toThrow(/CHECK/)
    }
    for (const ok of [1, 5, 28, -1, null]) await set('month_day', ok)
    for (const bad of [0, 29, 31, -2, -28]) await expect(set('month_day', bad), `month_day ${bad}`).rejects.toThrow(/CHECK/)
    const columns = (await e.DB.prepare('SELECT name, "notnull", dflt_value FROM pragma_table_info(?) WHERE name IN (?, ?) ORDER BY name').bind('routines', 'more_times', 'month_day').all()).results
    expect(columns).toEqual([{ name: 'month_day', notnull: 0, dflt_value: null }, { name: 'more_times', notnull: 0, dflt_value: null }])
  })
})
