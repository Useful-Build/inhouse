// 0904_routines_instruction_by on top of every earlier migration, on a database of its own (the upgrade), and in the
// test config's own D1 with every migration applied (a fresh install). Ways it can fail:
//  1. it does more than add the one column and fill it: another table, column, index or stored value changes;
//  2. a routine another person last wrote the instruction of is read as its creator's own (its creator's personal
//     connections would then reach that person's words): the last instruction edit's actor must win, and an edit that
//     didn't touch the instruction must not count;
//  3. a routine nobody edited isn't its creator's (it would lose its creator's personal connections for no reason);
//  4. an audit line it can't read fails the migration instead of being skipped;
//  5. the column takes an id that isn't a member (it names who wrote, like `creator_id`).
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'

const e = env as Env & { DB: D1Database; RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const migrations = e.TEST_MIGRATIONS
const db = e.RESTORE_DB
const clean = (q: string) => q.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim()
const m0904 = migrations.find(m => m.name.startsWith('0904_'))
const statements = (m0904?.queries ?? []).map(clean).filter(q => q.length > 0)
type Row = Record<string, unknown>
const schema = async (d: D1Database) => (await d.prepare(
  "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' ORDER BY type, name",
).all<{ type: string; name: string; sql: string }>()).results
const OLD = 'id, origin, kind, name, instruction, prompt_ref, days_mask, hour, minute, more_times, month_day, more_days_mask, missed, catch_up_within_min, need, enabled, deleted_at_ms, creator_id, source_chat_id, checked_until_ms, last_slot_key, created_at_ms, updated_at_ms, rev, req_id'

const routine = (id: string, creator: string) => db.prepare(
  `INSERT INTO routines (id, origin, kind, name, instruction, days_mask, hour, minute, missed, need, enabled, creator_id, checked_until_ms, created_at_ms, updated_at_ms, rev)
   VALUES (?, 'team', 'agent', 'Invented routine', 'Check the invented stock.', 127, 9, 0, 'skip', 1, 1, ?, 1, 1, 1, 1)`,
).bind(id, creator)
const line = (routineId: string, actor: string, argsJson: string, action = 'routine.updated') => db.prepare(
  `INSERT INTO audit_log (at_ms, actor_id, action, target_kind, target_id, args_json, req_id) VALUES (1, ?, ?, 'routine', ?, ?, 'r_0904')`,
).bind(actor, action, routineId, argsJson)
const changed = (routineId: string, parts: string[]) => JSON.stringify({ routineId, changed: parts })

let rowsBefore: Row[]
let rowsAfter: Row[]
let schemaBefore: Awaited<ReturnType<typeof schema>>
let schemaAfter: Awaited<ReturnType<typeof schema>>
let auditBefore: Row[]
const writer = async (id: string) => (await db.prepare('SELECT instruction_by FROM routines WHERE id = ?').bind(id).first<{ instruction_by: string | null }>())!.instruction_by

beforeAll(async () => {
  await applyD1Migrations(db, migrations.filter(m => m.name < '0904_'))
  const person = (id: string, role: string) => db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES (?, 'person', ?, 'active', 'Invented Person', 0)").bind(id, role)
  await db.batch([
    person('m_a', 'admin'), person('m_b', 'admin'),
    // Nobody edited it.
    routine('rt_untouched', 'm_a'), line('rt_untouched', 'm_a', JSON.stringify({ routineId: 'rt_untouched' }), 'routine.created'),
    // Admin B rewrote A's instruction.
    routine('rt_b_wrote', 'm_a'), line('rt_b_wrote', 'm_b', changed('rt_b_wrote', ['instruction'])),
    // B rewrote it, then A wrote it again: A's words now.
    routine('rt_a_again', 'm_a'), line('rt_a_again', 'm_b', changed('rt_a_again', ['schedule', 'instruction'])), line('rt_a_again', 'm_a', changed('rt_a_again', ['instruction'])),
    // A wrote it, then B changed only the schedule and the missed-run rule: still A's words.
    routine('rt_b_schedule', 'm_a'), line('rt_b_schedule', 'm_a', changed('rt_b_schedule', ['instruction'])), line('rt_b_schedule', 'm_b', changed('rt_b_schedule', ['schedule', 'missed'])),
    // B's edit, then a later line that can't be read (skipped, never failing the migration).
    routine('rt_unreadable', 'm_a'), line('rt_unreadable', 'm_b', changed('rt_unreadable', ['instruction'])), line('rt_unreadable', 'm_a', '{not json'),
    // Another routine's line never counts.
    routine('rt_other', 'm_a'), line('rt_b_wrote', 'm_b', changed('rt_other', ['instruction'])),
  ])
  rowsBefore = (await db.prepare(`SELECT ${OLD} FROM routines ORDER BY id`).all<Row>()).results
  auditBefore = (await db.prepare('SELECT * FROM audit_log ORDER BY id').all<Row>()).results
  schemaBefore = await schema(db)
  expect(migrations.filter(m => m.name.startsWith('0904_')).map(m => m.name)).toEqual(['0904_routines_instruction_by.sql'])
  await applyD1Migrations(db, migrations.filter(m => m.name.startsWith('0904_')))
  rowsAfter = (await db.prepare(`SELECT ${OLD} FROM routines ORDER BY id`).all<Row>()).results
  schemaAfter = await schema(db)
})

describe('0904_routines_instruction_by', () => {
  it('adds one column to routines and fills it, nothing else (failure 1)', async () => {
    expect(statements).toHaveLength(2)
    expect(statements[0]).toBe('ALTER TABLE routines ADD COLUMN instruction_by TEXT REFERENCES members(id)')
    expect(statements[1]!.startsWith('UPDATE routines SET instruction_by = COALESCE(')).toBe(true)
    expect(schemaAfter.filter(s => s.name !== 'routines')).toEqual(schemaBefore.filter(s => s.name !== 'routines'))
    const sql = (s: typeof schemaAfter) => s.find(x => x.name === 'routines')!.sql
    // SQLite writes the new column after the last column, ahead of the table's CHECK.
    expect(sql(schemaAfter).split(' instruction_by TEXT REFERENCES members(id),')).toHaveLength(2)
    expect(sql(schemaAfter).replace(' instruction_by TEXT REFERENCES members(id),', '')).toBe(sql(schemaBefore))
    expect(rowsAfter).toEqual(rowsBefore)
    expect((await db.prepare('SELECT * FROM audit_log ORDER BY id').all<Row>()).results).toEqual(auditBefore)
  })

  it('each routine is its last instruction writer\'s: another Admin\'s rewrite counts, a schedule edit doesn\'t (failures 2, 3 and 4)', async () => {
    expect(await writer('rt_untouched')).toBe('m_a')
    expect(await writer('rt_b_wrote')).toBe('m_b')
    expect(await writer('rt_a_again')).toBe('m_a')
    expect(await writer('rt_b_schedule')).toBe('m_a')
    expect(await writer('rt_unreadable')).toBe('m_b')
    expect(await writer('rt_other')).toBe('m_a')
    // The seeded system routine is its own creator's (the routine principal), which never has a personal connection.
    const system = await db.prepare("SELECT creator_id, instruction_by FROM routines WHERE origin = 'system'").all<{ creator_id: string; instruction_by: string }>()
    expect(system.results.length).toBeGreaterThan(0)
    for (const r of system.results) expect(r.instruction_by).toBe(r.creator_id)
  })

  it('names members only (failure 5)', async () => {
    await expect(db.prepare("UPDATE routines SET instruction_by = 'm_nobody' WHERE id = 'rt_untouched'").run()).rejects.toThrow(/constraint/i)
    expect(await writer('rt_untouched')).toBe('m_a')
  })

  it('a fresh install has the column, empty until a routine is written', async () => {
    const cols = (await e.DB.prepare("SELECT name FROM pragma_table_info('routines')").all<{ name: string }>()).results.map(c => c.name)
    expect(cols).toContain('instruction_by')
    expect((await e.DB.prepare("SELECT sql FROM sqlite_master WHERE name = 'routines'").first<{ sql: string }>())!.sql).toBe(schemaAfter.find(s => s.name === 'routines')!.sql)
  })
})
