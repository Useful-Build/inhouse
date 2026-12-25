// 0920_today_fixes on top of every earlier migration, on a database of its own. Ways it can fail:
//  1. it does more than create the one table and its index and add the one column: another table, index or trigger
//     changes, or an old item reads as found again;
//  2. a kind takes two open fixes, or a closed one stops the next;
//  3. a fix closes with no outcome or has one while open, names nobody on the team, or shares its task with another.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const db = e.RESTORE_DB
const mine = e.TEST_MIGRATIONS.filter(m => m.name.startsWith('0920_'))
type Schema = { type: string; name: string; sql: string }[]
const schema = async (): Promise<Schema> => (await db.prepare(
  "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' ORDER BY type, name",
).all<{ type: string; name: string; sql: string }>()).results
let before: Schema
let after: Schema

let n = 0
const fix = (over: Record<string, unknown> = {}) => {
  const r = { id: `fx_${++n}`, kind: 'late-orders', item_id: 'p_1', chat_id: `c_${n}`, started_by: 'm_0920', started_at_ms: 1, closed_at_ms: null, outcome: null, ...over }
  return db.prepare('INSERT INTO today_fixes (id, kind, item_id, chat_id, started_by, started_at_ms, closed_at_ms, outcome) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(r.id, r.kind, r.item_id, r.chat_id, r.started_by, r.started_at_ms, r.closed_at_ms, r.outcome).run()
}

beforeAll(async () => {
  await applyD1Migrations(db, e.TEST_MIGRATIONS.filter(m => m.name < '0920_'))
  await db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES ('m_0920', 'person', 'member', 'active', 'Invented Person', 0)").run()
  await db.prepare(`INSERT INTO routine_slots (slot_key, routine_id, kind, local_date, tz, due_at_ms, deadline_ms, state, chat_id, client_key, prompt_text, submit_json, routine_rev, creator_id, claimed_at_ms)
    VALUES ('s_0920', 'routine-morning-check', 'manual', '2026-06-01', 'UTC', 1, 1, 'ended', 'rc_0920', 'k_0920', 'p', '{}', 1, 'm_0920', 1)`).run()
  await db.prepare("INSERT INTO today_items (id, key, local_date, slot_key, claimed_at_ms, run_id, item_json, created_at_ms) VALUES ('p_0920', 'late-orders', '2026-06-01', 's_0920', 1, 'r', '{}', 1)").run()
  before = await schema()
  await applyD1Migrations(db, mine)
  after = await schema()
})

describe('0920_today_fixes', () => {
  it('creates the one table and its index, adds the one column and changes nothing else (failure 1)', async () => {
    expect(mine.map(m => m.name)).toEqual(['0920_today_fixes.sql'])
    expect(after.filter(a => !before.some(b => b.name === a.name)).map(a => [a.type, a.name])).toEqual([['index', 'today_fixes_open'], ['table', 'today_fixes']])
    const old = after.filter(a => before.some(b => b.name === a.name))
    expect(old.map(a => (a.name === 'today_items' ? { ...a, sql: a.sql.replace(', found_claimed_at_ms INTEGER', '') } : a))).toEqual(before)
    expect(await db.prepare("SELECT found_claimed_at_ms FROM today_items WHERE id = 'p_0920'").first()).toEqual({ found_claimed_at_ms: null })
  })

  it('holds one open fix a kind, and any number of closed ones (failure 2)', async () => {
    await fix()
    await expect(fix()).rejects.toThrow(/UNIQUE/)
    await fix({ kind: 'oversold' })
    await fix({ closed_at_ms: 2, outcome: 'set_aside' })
    await db.prepare("UPDATE today_fixes SET closed_at_ms = 3, outcome = 'replaced' WHERE closed_at_ms IS NULL").run()
    await fix()
  })

  it('refuses a fix that both answered and stopped (failure 3)', async () => {
    await fix({ kind: 'k_ended' })
    await db.prepare("UPDATE today_fixes SET answered_at_ms = 5 WHERE kind = 'k_ended'").run()
    await expect(db.prepare("UPDATE today_fixes SET stopped_at_ms = 5 WHERE kind = 'k_ended'").run()).rejects.toThrow(/CHECK/)
  })

  it('refuses a half-closed fix, an unknown member and a shared task (failure 3)', async () => {
    await expect(fix({ kind: 'k1', closed_at_ms: 2 })).rejects.toThrow(/CHECK/)
    await expect(fix({ kind: 'k2', outcome: 'set_aside' })).rejects.toThrow(/CHECK/)
    await expect(fix({ kind: 'k3', started_by: 'm_nobody' })).rejects.toThrow(/FOREIGN KEY/)
    await fix({ kind: 'k4', chat_id: 'c_shared' })
    await expect(fix({ kind: 'k5', chat_id: 'c_shared' })).rejects.toThrow(/UNIQUE/)
  })
})
